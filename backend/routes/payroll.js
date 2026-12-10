const express = require("express");
const router = express.Router();
const Payroll = require("../models/Payroll");
const Compensation = require("../models/Compensation");
const Employee = require("../models/Employee");
const auth = require("../middleware/auth");
const authorizeRoles = require("../middleware/roleAuth");
const { validatePayrollCreate } = require("../middleware/validation");
const { isExcludedFromPayroll, getPayrollExclusionMongoFilter } = require("../config/payrollLeaveExclusions");

// Helper: Pick positive number or fallback
const pickPositive = (...vals) => {
  for (const v of vals) {
    const n = Number(v);
    if (!Number.isNaN(n) && n > 0) return n;
  }
  return 0;
};

// Helper: Merge Payroll record with latest active Compensation Master & Employee fallback
// Matches MonthlyPayroll priority: Compensation Master -> Payroll -> Employee
const enrichPayrollWithCompensation = (payrollRec, activeComp, emp) => {
  const basicDA = pickPositive(activeComp?.basicDA, payrollRec?.basicDA, emp?.basicDA);
  const hra = pickPositive(activeComp?.hra, payrollRec?.hra, emp?.hra);
  const specialAllowance = pickPositive(activeComp?.specialAllowance, payrollRec?.specialAllowance, emp?.specialAllowance);
  const employeePfContribution = pickPositive(
    activeComp?.employeePfContribution,
    payrollRec?.employeePfContribution,
    emp?.employeePfContribution
  );
  const employerPfContribution = pickPositive(
    activeComp?.employerPfContribution,
    payrollRec?.employerPfContribution,
    emp?.employerPfContribution
  );
  const esi = pickPositive(activeComp?.esi, payrollRec?.esi, emp?.esi);
  const tax = pickPositive(activeComp?.tax, payrollRec?.tax, emp?.tax);
  const professionalTax =
    payrollRec?.professionalTax !== undefined && payrollRec?.professionalTax !== null
      ? Number(payrollRec.professionalTax) || 0
      : activeComp?.professionalTax !== undefined && activeComp?.professionalTax !== null
        ? Number(activeComp.professionalTax) || 0
        : Number(emp?.professionalTax || 0);
  const volunteerPF = pickPositive(activeComp?.volunteerPF, payrollRec?.volunteerPF, emp?.volunteerPF);
  const gratuity = pickPositive(activeComp?.gratuity, payrollRec?.gratuity, emp?.gratuity);
  const loanDeduction = Number(payrollRec?.loanDeduction || 0);
  const lop = Number(payrollRec?.lop || 0);

  const compSum = basicDA + hra + specialAllowance + employeePfContribution + employerPfContribution + esi;
  const totalEarnings = compSum > 0
    ? Math.round(compSum)
    : pickPositive(payrollRec?.totalEarnings, activeComp?.gross, emp?.totalEarnings);
  const totalDeductions = Math.round(
    employeePfContribution + employerPfContribution + esi + tax + professionalTax + loanDeduction + lop + volunteerPF
  );
  const netSalary = Math.max(0, totalEarnings - totalDeductions);
  const ctc = Math.round(totalEarnings + gratuity);

  return {
    ...payrollRec,
    employeeName: payrollRec?.employeeName || emp?.name || emp?.employeename || activeComp?.name || "",
    designation: emp?.designation || activeComp?.designation || payrollRec?.designation || "",
    department: emp?.department || emp?.division || activeComp?.department || payrollRec?.department || "",
    location: activeComp?.location || emp?.location || payrollRec?.location || "",
    basicDA,
    hra,
    specialAllowance,
    employeePfContribution,
    employerPfContribution,
    pf: employeePfContribution + employerPfContribution,
    esi,
    tax,
    professionalTax,
    volunteerPF,
    gratuity,
    loanDeduction,
    lop,
    totalEarnings,
    totalDeductions,
    netSalary,
    ctc,
  };
};

// Apply JWT authentication to all payroll routes
router.use(auth);

// ➕ CREATE payroll (Admin, HR, Finance, Director, Manager only)
router.post("/", authorizeRoles("admin", "hr", "finance", "director", "manager"), validatePayrollCreate, async (req, res) => {
  try {
    const { employeeId } = req.body;
    if (employeeId) {
      if (isExcludedFromPayroll(employeeId)) {
        return res.status(400).json({ message: "This employee is excluded from Payroll Management." });
      }
      const Employee = require("../models/Employee");
      const employee = await Employee.findOne({ employeeId });
      if (employee && employee.status !== "Active") {
        return res.status(400).json({ message: "Employee is not active. Cannot create payroll for inactive or exited employees." });
      }
    }
    const payroll = new Payroll(req.body);
    await payroll.save();
    res.status(201).json(payroll);
  } catch (error) {
    res.status(400).json({ message: error.message });
  }
});


// 📥 GET all payroll records (Filtered: privileged roles see all, employees see only their own)
router.get("/", async (req, res) => {
  try {
    const privilegedRoles = ["admin", "hr", "finance", "director", "manager", "projectmanager"];
    const userRole = String(req.user?.role || "").toLowerCase();

    let filter = {};
    if (!privilegedRoles.includes(userRole)) {
      if (!req.user?.employeeId || isExcludedFromPayroll(req.user.employeeId)) {
        return res.json([]);
      }
      filter = { employeeId: { $regex: new RegExp(`^${req.user.employeeId}$`, "i") } };
    } else {
      Object.assign(filter, getPayrollExclusionMongoFilter('employeeId'));
    }

    const payrolls = await Payroll.find(filter).sort({ updatedAt: -1, createdAt: -1 }).lean();

    // Deduplicate by employeeId (keep newest Payroll record if duplicates exist)
    const dedupedPayrolls = [];
    const seenIds = new Set();
    for (const p of payrolls) {
      const key = String(p.employeeId || "").trim().toLowerCase();
      if (key && seenIds.has(key)) continue;
      if (key) seenIds.add(key);
      dedupedPayrolls.push(p);
    }

    const empIdList = dedupedPayrolls.map((p) => p.employeeId).filter(Boolean);
    const now = new Date();
    const monthEndDate = new Date(now.getFullYear(), now.getMonth() + 1, 0, 23, 59, 59, 999);

    const [compensations, employees] = await Promise.all([
      Compensation.find({ employeeId: { $in: empIdList } }).sort({ effectiveDate: -1, createdAt: -1 }).lean(),
      Employee.find({ employeeId: { $in: empIdList } })
        .select("employeeId name employeename designation department division location basicDA hra specialAllowance employeePfContribution employerPfContribution esi tax professionalTax gratuity volunteerPF totalEarnings netSalary ctc")
        .lean(),
    ]);

    const compMap = new Map();
    for (const c of compensations) {
      const key = String(c.employeeId || "").trim().toLowerCase();
      if (!key || compMap.has(key)) continue;
      const effDate = c.effectiveDate ? new Date(c.effectiveDate) : null;
      if (effDate && !Number.isNaN(effDate.getTime()) && effDate > monthEndDate) continue;
      compMap.set(key, c);
    }

    const empMap = new Map();
    for (const e of employees) {
      const key = String(e.employeeId || "").trim().toLowerCase();
      if (key && !empMap.has(key)) empMap.set(key, e);
    }

    const enrichedPayrolls = dedupedPayrolls.map((p) => {
      const key = String(p.employeeId || "").trim().toLowerCase();
      return enrichPayrollWithCompensation(p, compMap.get(key) || null, empMap.get(key) || null);
    });

    res.json(enrichedPayrolls);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});


// 👁️ GET single payroll by ID (Privileged roles or owner only)
router.get("/:id", async (req, res) => {
  try {
    const payroll = await Payroll.findById(req.params.id);
    if (!payroll) return res.status(404).json({ message: "Not found" });

    const privilegedRoles = ["admin", "hr", "finance", "director", "manager", "projectmanager"];
    const userRole = String(req.user?.role || "").toLowerCase();

    if (!privilegedRoles.includes(userRole)) {
      if (!req.user?.employeeId || String(payroll.employeeId || "").toLowerCase() !== String(req.user.employeeId).toLowerCase()) {
        return res.status(403).json({ message: "Access denied: Cannot view payroll records of other employees." });
      }
    }

    res.json(payroll);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});


// ✏️ UPDATE payroll (Admin, HR, Finance, Director, Manager only)
router.put("/:id", authorizeRoles("admin", "hr", "finance", "director", "manager"), async (req, res) => {
  try {
    // Check employee status before update
    if (req.body.employeeId) {
      if (isExcludedFromPayroll(req.body.employeeId)) {
        return res.status(400).json({ success: false, message: "This employee is excluded from Payroll Management." });
      }
      const Employee = require("../models/Employee");
      const employee = await Employee.findOne({ employeeId: req.body.employeeId });
      if (employee && employee.status !== "Active") {
        return res.status(400).json({ success: false, message: "Employee is not active. Cannot update payroll for inactive or exited employees." });
      }
    } else {
      // Check existing payroll's employee status
      const existing = await Payroll.findById(req.params.id);
      if (existing) {
        const Employee = require("../models/Employee");
        const employee = await Employee.findOne({ employeeId: existing.employeeId });
        if (employee && employee.status !== "Active") {
          return res.status(400).json({ success: false, message: "Employee is not active. Cannot update payroll for inactive or exited employees." });
        }
      }
    }

    const updated = await Payroll.findByIdAndUpdate(
      req.params.id,
      req.body,
      { new: true }
    );

    // Keep latest Compensation Master record in sync when Payroll Details is edited directly
    if (updated && updated.employeeId) {
      const latestComp = await Compensation.findOne({
        employeeId: { $regex: new RegExp(`^${String(updated.employeeId).trim()}$`, "i") },
      }).sort({ effectiveDate: -1, createdAt: -1 });

      if (latestComp) {
        await Compensation.findByIdAndUpdate(latestComp._id, {
          $set: {
            basicDA: Number(updated.basicDA) || 0,
            hra: Number(updated.hra) || 0,
            specialAllowance: Number(updated.specialAllowance) || 0,
            employeePfContribution: Number(updated.employeePfContribution) || 0,
            employerPfContribution: Number(updated.employerPfContribution) || 0,
            esi: Number(updated.esi) || 0,
            tax: Number(updated.tax) || 0,
            professionalTax: Number(updated.professionalTax) || 0,
            gratuity: Number(updated.gratuity) || 0,
            volunteerPF: Number(updated.volunteerPF) || 0,
            gross: Number(updated.totalEarnings) || 0,
            netSalary: Number(updated.netSalary) || 0,
            ctc: Number(updated.ctc) || 0,
          },
        });
      }
    }

    res.json(updated);
  } catch (error) {
    res.status(400).json({ message: error.message });
  }
});


// ❌ DELETE payroll (Admin, HR, Finance, Director, Manager only)
router.delete("/:id", authorizeRoles("admin", "hr", "finance", "director", "manager"), async (req, res) => {
  try {
    await Payroll.findByIdAndDelete(req.params.id);
    res.json({ message: "Payroll deleted successfully" });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

module.exports = router;

