const express = require('express');
const router = express.Router();
const mongoose = require('mongoose');
const path = require('path');
const fs = require('fs');
const multer = require('multer');
const auth = require('../middleware/auth');
const AppraisalEligibility = require('../models/AppraisalEligibility');
const Employee = require('../models/Employee');
const Team = require('../models/Team');
const {
  normalizeFinancialYear,
  getFinancialYearVariants,
  getNextFinancialYear,
  findEligibilityRecord,
  sanitizeEligibilityForEmployee,
} = require('../services/appraisalEligibilityService');

const ALLOWED_STATUSES = ['Eligible', 'Not Eligible', 'Reference Pending'];
const ALLOWED_REASONS = [
  'Newly Joined',
  'Insufficient Service Period',
  'Previous Appraisal Not Available',
  'Other',
];

const uploadRoot = path.join(__dirname, '..', 'uploads', 'appraisal-eligibility');
if (!fs.existsSync(uploadRoot)) {
  fs.mkdirSync(uploadRoot, { recursive: true });
}

const allowedExtensions = ['.pdf', '.doc', '.docx', '.jpg', '.jpeg', '.png', '.xlsx', '.xls'];
const storage = multer.diskStorage({
  destination: (req, file, cb) => {
    fs.mkdirSync(uploadRoot, { recursive: true });
    cb(null, uploadRoot);
  },
  filename: (req, file, cb) => {
    const ext = path.extname(file.originalname || '').toLowerCase();
    const safeBase = path
      .basename(file.originalname || 'document', ext)
      .replace(/[^a-zA-Z0-9-_]/g, '_')
      .slice(0, 60);
    cb(null, `${Date.now()}-${Math.round(Math.random() * 1e9)}-${safeBase}${ext}`);
  },
});

const upload = multer({
  storage,
  limits: { fileSize: 10 * 1024 * 1024, files: 5 },
  fileFilter: (req, file, cb) => {
    const ext = path.extname(file.originalname || '').toLowerCase();
    if (!allowedExtensions.includes(ext)) {
      return cb(new Error(`Unsupported file type: ${ext}. Allowed: ${allowedExtensions.join(', ')}`));
    }
    cb(null, true);
  },
});

const handleUpload = (req, res, next) => {
  upload.array('supportingDocuments', 5)(req, res, (err) => {
    if (err) {
      return res.status(400).json({ success: false, message: err.message || 'File upload failed' });
    }
    next();
  });
};

const escapeRegex = (val) => String(val || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const getAccessScope = async (reqUser) => {
  const role = String(reqUser?.role || '').toLowerCase();
  const permissions = Array.isArray(reqUser?.permissions) ? reqUser.permissions : [];

  const isHR = role === 'hr';
  const isAdmin = role === 'admin';
  const isDirector = role === 'director' || (role === 'manager' && permissions.includes('director_approval'));
  const canManage = isHR || isAdmin;
  const canViewAll = isHR || isAdmin || isDirector;

  if (canViewAll) {
    return {
      canManage,
      canViewAll: true,
      canViewRemarks: true,
      canViewAssignedOnly: false,
      assignedEmployeeIds: null,
    };
  }

  // Reporting Manager / Reviewer / Team Lead / Manager (non-director)
  const isManagerOrReviewer =
    role === 'projectmanager' ||
    role === 'project_manager' ||
    role === 'manager' ||
    role === 'teamlead' ||
    permissions.includes('team_appraisal') ||
    permissions.includes('reviewer_approval') ||
    permissions.includes('appraisal_eligibility');

  const userName = String(reqUser?.name || '').trim();
  const userEmpId = String(reqUser?.employeeId || '').trim();

  const empMatchConditions = [];
  if (userName) {
    const nameRegex = new RegExp(`^${escapeRegex(userName)}$`, 'i');
    empMatchConditions.push({ appraiser: nameRegex }, { reviewer: nameRegex }, { director: nameRegex });
  }

  if (userEmpId) {
    const teams = await Team.find({ leaderEmployeeId: userEmpId }).select('members').lean();
    const teamMemberIds = teams.flatMap((t) => (Array.isArray(t.members) ? t.members : [])).filter(Boolean);
    if (teamMemberIds.length > 0) {
      empMatchConditions.push({ employeeId: { $in: teamMemberIds } });
    }
  }

  let assignedEmployeeIds = [];
  if (empMatchConditions.length > 0) {
    const assignedEmps = await Employee.find({ $or: empMatchConditions }).select('employeeId').lean();
    assignedEmployeeIds = assignedEmps.map((e) => e.employeeId).filter(Boolean);
  }

  if (!isManagerOrReviewer && assignedEmployeeIds.length === 0) {
    return {
      canManage: false,
      canViewAll: false,
      canViewRemarks: false,
      canViewAssignedOnly: false,
      assignedEmployeeIds: [],
      denied: true,
    };
  }

  return {
    canManage: false,
    canViewAll: false,
    canViewRemarks: role !== 'employees',
    canViewAssignedOnly: true,
    assignedEmployeeIds,
    denied: false,
  };
};

const formatRecordForResponse = (doc, includeRemarks = true) => {
  const obj = typeof doc.toObject === 'function' ? doc.toObject() : { ...doc };
  const emp = obj.employeeRef && typeof obj.employeeRef === 'object' ? obj.employeeRef : null;

  const formatted = {
    ...obj,
    employeeRef: emp ? emp._id : obj.employeeRef,
    employeeId: emp?.employeeId || obj.employeeId,
    employeeName: emp?.name || emp?.employeename || obj.employeeName,
    department: emp?.department || emp?.division || obj.department || obj.division || '',
    division: emp?.division || obj.division || '',
    designation: emp?.designation || emp?.position || obj.designation || '',
    dateOfJoining: emp?.dateOfJoining || obj.dateOfJoining || null,
    reportingManager: emp?.appraiser || obj.reportingManager || '',
    employeeStatus: emp?.status || 'Active',
  };

  if (!includeRemarks) {
    delete formatted.hrReferenceRemarks;
    delete formatted.supportingDocuments;
    delete formatted.auditTrail;
  }

  return formatted;
};

/**
 * @route   GET /api/performance/appraisal-eligibility/my-status
 * @desc    Employee checks their own eligibility status for a financial year (NO HR remarks)
 * @access  Private (Authenticated user)
 */
router.get('/my-status', auth, async (req, res) => {
  try {
    const financialYear = normalizeFinancialYear(req.query.financialYear);
    if (!financialYear) {
      return res.status(400).json({ success: false, message: 'financialYear is required' });
    }

    const employee = await Employee.findOne({ employeeId: req.user.employeeId }).select('_id employeeId name').lean();
    if (!employee) {
      return res.status(404).json({ success: false, message: 'Employee profile not found' });
    }

    const record = await findEligibilityRecord({
      employeeRef: employee._id,
      employeeId: employee.employeeId,
      financialYear,
    });

    if (!record) {
      return res.json({
        success: true,
        hasRecord: false,
        eligibility: {
          employeeId: employee.employeeId,
          employeeName: employee.name,
          financialYear,
          eligibilityStatus: 'Not Assessed',
          reasonForNotEligible: '',
          previousAppraisalAvailable: 'Yes',
          nextEligibleFinancialYear: '',
        },
      });
    }

    return res.json({
      success: true,
      hasRecord: true,
      eligibility: sanitizeEligibilityForEmployee(record),
    });
  } catch (error) {
    console.error('Error fetching own appraisal eligibility:', error);
    return res.status(500).json({ success: false, message: 'Failed to fetch eligibility status' });
  }
});

/**
 * @route   GET /api/performance/appraisal-eligibility/employees
 * @desc    Fetch employees from Employee Master for dropdown/auto-fill
 * @access  Private (HR, Admin, Director, Reporting Manager, Reviewer)
 */
router.get('/employees', auth, async (req, res) => {
  try {
    const scope = await getAccessScope(req.user);
    if (scope.denied) {
      return res.status(403).json({ success: false, message: 'Access denied' });
    }

    const filter = { status: 'Active' };
    if (scope.canViewAssignedOnly) {
      filter.employeeId = { $in: scope.assignedEmployeeIds };
    }

    const employees = await Employee.find(filter)
      .select('employeeId name employeename department division designation position dateOfJoining appraiser reviewer director status')
      .sort({ employeeId: 1 })
      .lean();

    const mapped = employees.map((emp) => ({
      _id: emp._id,
      employeeId: emp.employeeId,
      employeeName: emp.name || emp.employeename || '',
      department: emp.department || emp.division || '',
      division: emp.division || emp.department || '',
      designation: emp.designation || emp.position || '',
      dateOfJoining: emp.dateOfJoining || null,
      reportingManager: emp.appraiser || '',
      reviewer: emp.reviewer || '',
      director: emp.director || '',
      status: emp.status || 'Active',
    }));

    return res.json({ success: true, employees: mapped });
  } catch (error) {
    console.error('Error fetching employee master for eligibility:', error);
    return res.status(500).json({ success: false, message: 'Failed to load employees' });
  }
});

/**
 * @route   GET /api/performance/appraisal-eligibility/summary
 * @desc    Dashboard summary counts based on selected financial year
 * @access  Private (HR, Admin, Director, Reporting Manager, Reviewer)
 */
router.get('/summary', auth, async (req, res) => {
  try {
    const scope = await getAccessScope(req.user);
    if (scope.denied) {
      return res.status(403).json({ success: false, message: 'Access denied' });
    }

    const financialYear = normalizeFinancialYear(req.query.financialYear);
    const department = String(req.query.department || '').trim();

    const empFilter = { status: 'Active' };
    if (scope.canViewAssignedOnly) {
      empFilter.employeeId = { $in: scope.assignedEmployeeIds };
    }
    if (department && department !== 'all') {
      const deptRegex = new RegExp(`^${escapeRegex(department)}$`, 'i');
      empFilter.$or = [{ department: deptRegex }, { division: deptRegex }];
    }

    const totalEmployees = await Employee.countDocuments(empFilter);

    const recordFilter = {};
    if (financialYear && financialYear !== 'all') {
      recordFilter.financialYear = { $in: getFinancialYearVariants(financialYear) };
    }
    if (scope.canViewAssignedOnly) {
      recordFilter.employeeId = { $in: scope.assignedEmployeeIds };
    }
    if (department && department !== 'all') {
      const deptRegex = new RegExp(`^${escapeRegex(department)}$`, 'i');
      recordFilter.$or = [{ department: deptRegex }, { division: deptRegex }];
    }

    const grouped = await AppraisalEligibility.aggregate([
      { $match: recordFilter },
      { $group: { _id: '$eligibilityStatus', count: { $sum: 1 } } },
    ]);

    const counts = {
      Eligible: 0,
      'Not Eligible': 0,
      'Reference Pending': 0,
    };
    grouped.forEach((g) => {
      if (g._id && counts[g._id] !== undefined) {
        counts[g._id] = g.count;
      }
    });

    const assessedEmployees = counts.Eligible + counts['Not Eligible'] + counts['Reference Pending'];

    return res.json({
      success: true,
      summary: {
        financialYear: financialYear || 'all',
        totalEmployees,
        eligibleEmployees: counts.Eligible,
        notEligibleEmployees: counts['Not Eligible'],
        referencePending: counts['Reference Pending'],
        assessedEmployees,
        unassessedEmployees: Math.max(totalEmployees - assessedEmployees, 0),
      },
    });
  } catch (error) {
    console.error('Error fetching appraisal eligibility summary:', error);
    return res.status(500).json({ success: false, message: 'Failed to load summary counts' });
  }
});

/**
 * @route   GET /api/performance/appraisal-eligibility
 * @desc    List eligibility records with filtering, search, and pagination
 * @access  Private (HR, Admin, Director, Reporting Manager, Reviewer)
 */
router.get('/', auth, async (req, res) => {
  try {
    const scope = await getAccessScope(req.user);
    if (scope.denied) {
      return res.status(403).json({ success: false, message: 'Access denied' });
    }

    const {
      financialYear,
      department,
      eligibilityStatus,
      search,
      page = 1,
      limit = 10,
      all = 'false',
    } = req.query;

    const filter = {};

    if (scope.canViewAssignedOnly) {
      filter.employeeId = { $in: scope.assignedEmployeeIds };
    }

    if (financialYear && financialYear !== 'all') {
      filter.financialYear = { $in: getFinancialYearVariants(financialYear) };
    }

    if (department && department !== 'all') {
      const deptRegex = new RegExp(`^${escapeRegex(department)}$`, 'i');
      filter.$and = filter.$and || [];
      filter.$and.push({ $or: [{ department: deptRegex }, { division: deptRegex }] });
    }

    if (eligibilityStatus && eligibilityStatus !== 'all') {
      filter.eligibilityStatus = eligibilityStatus;
    }

    if (search && String(search).trim()) {
      const searchRegex = new RegExp(escapeRegex(String(search).trim()), 'i');
      filter.$and = filter.$and || [];
      filter.$and.push({
        $or: [{ employeeId: searchRegex }, { employeeName: searchRegex }],
      });
    }

    const query = AppraisalEligibility.find(filter)
      .populate(
        'employeeRef',
        'employeeId name employeename department division designation position dateOfJoining appraiser reviewer director status'
      )
      .sort({ updatedAt: -1, createdAt: -1 });

    const total = await AppraisalEligibility.countDocuments(filter);

    if (String(all).toLowerCase() === 'true') {
      const docs = await query.lean();
      return res.json({
        success: true,
        records: docs.map((d) => formatRecordForResponse(d, scope.canViewRemarks)),
        pagination: {
          total,
          page: 1,
          limit: total || 1,
          totalPages: 1,
        },
        permissions: {
          canManage: scope.canManage,
          canViewRemarks: scope.canViewRemarks,
        },
      });
    }

    const parsedPage = Math.max(parseInt(page, 10) || 1, 1);
    const parsedLimit = Math.min(Math.max(parseInt(limit, 10) || 10, 1), 100);
    const skip = (parsedPage - 1) * parsedLimit;

    const docs = await query.skip(skip).limit(parsedLimit).lean();

    return res.json({
      success: true,
      records: docs.map((d) => formatRecordForResponse(d, scope.canViewRemarks)),
      pagination: {
        total,
        page: parsedPage,
        limit: parsedLimit,
        totalPages: Math.max(Math.ceil(total / parsedLimit), 1),
      },
      permissions: {
        canManage: scope.canManage,
        canViewRemarks: scope.canViewRemarks,
      },
    });
  } catch (error) {
    console.error('Error listing appraisal eligibility records:', error);
    return res.status(500).json({ success: false, message: 'Failed to load eligibility records' });
  }
});

/**
 * @route   GET /api/performance/appraisal-eligibility/:id
 * @desc    Get single eligibility record by ID
 * @access  Private (HR, Admin, Director, Reporting Manager, Reviewer)
 */
router.get('/:id', auth, async (req, res) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
      return res.status(400).json({ success: false, message: 'Invalid eligibility record ID' });
    }

    const scope = await getAccessScope(req.user);
    if (scope.denied) {
      return res.status(403).json({ success: false, message: 'Access denied' });
    }

    const doc = await AppraisalEligibility.findById(req.params.id)
      .populate(
        'employeeRef',
        'employeeId name employeename department division designation position dateOfJoining appraiser reviewer director status'
      )
      .lean();

    if (!doc) {
      return res.status(404).json({ success: false, message: 'Eligibility record not found' });
    }

    if (
      scope.canViewAssignedOnly &&
      !scope.assignedEmployeeIds.some(
        (id) => String(id).toLowerCase() === String(doc.employeeId).toLowerCase()
      )
    ) {
      return res.status(403).json({ success: false, message: 'Access denied for this employee record' });
    }

    return res.json({
      success: true,
      record: formatRecordForResponse(doc, scope.canViewRemarks),
    });
  } catch (error) {
    console.error('Error fetching eligibility record:', error);
    return res.status(500).json({ success: false, message: 'Failed to fetch eligibility record' });
  }
});

/**
 * @route   POST /api/performance/appraisal-eligibility
 * @desc    Create a new eligibility record (HR / Admin only)
 * @access  Private (HR, Admin)
 */
router.post('/', auth, auth.authorizeRoles('admin', 'hr'), handleUpload, async (req, res) => {
  try {
    const {
      employeeId,
      financialYear,
      eligibilityStatus,
      reasonForNotEligible = '',
      hrReferenceRemarks = '',
      previousAppraisalAvailable = 'Yes',
      nextEligibleFinancialYear = '',
    } = req.body;

    if (!employeeId || !String(employeeId).trim()) {
      return res.status(400).json({ success: false, message: 'Employee is required' });
    }

    const normalizedFY = normalizeFinancialYear(financialYear);
    if (!normalizedFY) {
      return res.status(400).json({ success: false, message: 'Financial Year is required' });
    }

    if (!ALLOWED_STATUSES.includes(eligibilityStatus)) {
      return res.status(400).json({
        success: false,
        message: `Eligibility Status must be one of: ${ALLOWED_STATUSES.join(', ')}`,
      });
    }

    const cleanReason = String(reasonForNotEligible || '').trim();
    if (eligibilityStatus === 'Not Eligible') {
      if (!cleanReason || !ALLOWED_REASONS.includes(cleanReason)) {
        return res.status(400).json({
          success: false,
          message: `Reason for Not Eligible is required and must be one of: ${ALLOWED_REASONS.join(', ')}`,
        });
      }
    } else if (cleanReason && !ALLOWED_REASONS.includes(cleanReason)) {
      return res.status(400).json({
        success: false,
        message: `Invalid reason value. Allowed: ${ALLOWED_REASONS.join(', ')}`,
      });
    }

    const prevAppraisal = previousAppraisalAvailable === 'No' ? 'No' : 'Yes';

    // Fetch authoritative employee record from Employee Master
    const employee = await Employee.findOne({
      employeeId: new RegExp(`^${escapeRegex(String(employeeId).trim())}$`, 'i'),
    }).lean();

    if (!employee) {
      return res.status(404).json({ success: false, message: 'Employee not found in Employee Master' });
    }

    // Prevent duplicate entry for same employee and financial year
    const existing = await AppraisalEligibility.findOne({
      employeeId: employee.employeeId,
      financialYear: { $in: getFinancialYearVariants(normalizedFY) },
    }).lean();

    if (existing) {
      return res.status(409).json({
        success: false,
        message: `An eligibility record already exists for ${employee.name} (${employee.employeeId}) in FY ${normalizedFY}.`,
      });
    }

    const uploadedDocs = Array.isArray(req.files)
      ? req.files.map((file) => ({
          fileName: file.filename,
          originalName: file.originalname,
          fileUrl: `/uploads/appraisal-eligibility/${file.filename}`,
          mimeType: file.mimetype || '',
          size: file.size || 0,
          uploadedAt: new Date(),
        }))
      : [];

    const resolvedNextFY =
      eligibilityStatus === 'Not Eligible'
        ? normalizeFinancialYear(nextEligibleFinancialYear) || getNextFinancialYear(normalizedFY)
        : normalizeFinancialYear(nextEligibleFinancialYear);

    const verifiedBy = req.user.name || 'HR';
    const verifiedById = req.user.employeeId || '';
    const now = new Date();

    const record = await AppraisalEligibility.create({
      employeeRef: employee._id,
      employeeId: employee.employeeId,
      employeeName: employee.name || employee.employeename || '',
      department: employee.department || employee.division || '',
      division: employee.division || employee.department || '',
      designation: employee.designation || employee.position || '',
      dateOfJoining: employee.dateOfJoining || null,
      reportingManager: employee.appraiser || '',
      financialYear: normalizedFY,
      eligibilityStatus,
      reasonForNotEligible: eligibilityStatus === 'Eligible' ? '' : cleanReason,
      hrReferenceRemarks: String(hrReferenceRemarks || '').trim(),
      previousAppraisalAvailable: prevAppraisal,
      nextEligibleFinancialYear: resolvedNextFY,
      supportingDocuments: uploadedDocs,
      hrVerifiedBy: verifiedBy,
      hrVerifiedById: verifiedById,
      verifiedDate: now,
      createdBy: verifiedBy,
      createdById: verifiedById,
      updatedBy: verifiedBy,
      updatedById: verifiedById,
      auditTrail: [
        {
          action: 'CREATED',
          previousStatus: '',
          newStatus: eligibilityStatus,
          performedBy: verifiedBy,
          performedById: verifiedById,
          performedAt: now,
          remarks: String(hrReferenceRemarks || '').trim(),
        },
      ],
    });

    const populated = await AppraisalEligibility.findById(record._id)
      .populate(
        'employeeRef',
        'employeeId name employeename department division designation position dateOfJoining appraiser reviewer director status'
      )
      .lean();

    return res.status(201).json({
      success: true,
      message: 'Appraisal eligibility record created successfully',
      record: formatRecordForResponse(populated, true),
    });
  } catch (error) {
    if (error && error.code === 11000) {
      return res.status(409).json({
        success: false,
        message: 'Duplicate eligibility entry for this employee and financial year is not allowed.',
      });
    }
    console.error('Error creating appraisal eligibility record:', error);
    return res.status(500).json({ success: false, message: error.message || 'Failed to create eligibility record' });
  }
});

/**
 * @route   PUT /api/performance/appraisal-eligibility/:id
 * @desc    Update an eligibility record (HR / Admin only)
 * @access  Private (HR, Admin)
 */
router.put('/:id', auth, auth.authorizeRoles('admin', 'hr'), handleUpload, async (req, res) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
      return res.status(400).json({ success: false, message: 'Invalid eligibility record ID' });
    }

    const existingRecord = await AppraisalEligibility.findById(req.params.id);
    if (!existingRecord) {
      return res.status(404).json({ success: false, message: 'Eligibility record not found' });
    }

    const {
      financialYear,
      eligibilityStatus,
      reasonForNotEligible,
      hrReferenceRemarks,
      previousAppraisalAvailable,
      nextEligibleFinancialYear,
      existingDocuments,
    } = req.body;

    const normalizedFY = financialYear
      ? normalizeFinancialYear(financialYear)
      : existingRecord.financialYear;

    const nextStatus = eligibilityStatus || existingRecord.eligibilityStatus;
    if (!ALLOWED_STATUSES.includes(nextStatus)) {
      return res.status(400).json({
        success: false,
        message: `Eligibility Status must be one of: ${ALLOWED_STATUSES.join(', ')}`,
      });
    }

    const cleanReason =
      reasonForNotEligible !== undefined
        ? String(reasonForNotEligible || '').trim()
        : existingRecord.reasonForNotEligible;

    if (nextStatus === 'Not Eligible') {
      if (!cleanReason || !ALLOWED_REASONS.includes(cleanReason)) {
        return res.status(400).json({
          success: false,
          message: `Reason for Not Eligible is required and must be one of: ${ALLOWED_REASONS.join(', ')}`,
        });
      }
    } else if (cleanReason && !ALLOWED_REASONS.includes(cleanReason)) {
      return res.status(400).json({
        success: false,
        message: `Invalid reason value. Allowed: ${ALLOWED_REASONS.join(', ')}`,
      });
    }

    // Check duplicate if FY changed
    if (normalizedFY !== existingRecord.financialYear) {
      const duplicate = await AppraisalEligibility.findOne({
        _id: { $ne: existingRecord._id },
        employeeId: existingRecord.employeeId,
        financialYear: { $in: getFinancialYearVariants(normalizedFY) },
      }).lean();

      if (duplicate) {
        return res.status(409).json({
          success: false,
          message: `An eligibility record already exists for ${existingRecord.employeeName} (${existingRecord.employeeId}) in FY ${normalizedFY}.`,
        });
      }
    }

    // Refresh employee snapshot from Employee Master
    const employee = await Employee.findOne({ employeeId: existingRecord.employeeId }).lean();
    if (employee) {
      existingRecord.employeeRef = employee._id;
      existingRecord.employeeName = employee.name || employee.employeename || existingRecord.employeeName;
      existingRecord.department = employee.department || employee.division || '';
      existingRecord.division = employee.division || employee.department || '';
      existingRecord.designation = employee.designation || employee.position || '';
      existingRecord.dateOfJoining = employee.dateOfJoining || null;
      existingRecord.reportingManager = employee.appraiser || '';
    }

    // Manage supporting documents (preserve kept existing docs + append newly uploaded files)
    let keptDocuments = existingRecord.supportingDocuments || [];
    if (existingDocuments !== undefined) {
      try {
        const parsed = typeof existingDocuments === 'string' ? JSON.parse(existingDocuments) : existingDocuments;
        if (Array.isArray(parsed)) {
          keptDocuments = parsed;
        }
      } catch (e) {
        // Keep existing documents if JSON parsing fails
      }
    }

    const newlyUploadedDocs = Array.isArray(req.files)
      ? req.files.map((file) => ({
          fileName: file.filename,
          originalName: file.originalname,
          fileUrl: `/uploads/appraisal-eligibility/${file.filename}`,
          mimeType: file.mimetype || '',
          size: file.size || 0,
          uploadedAt: new Date(),
        }))
      : [];

    const previousStatus = existingRecord.eligibilityStatus;
    const verifiedBy = req.user.name || 'HR';
    const verifiedById = req.user.employeeId || '';
    const now = new Date();

    existingRecord.financialYear = normalizedFY;
    existingRecord.eligibilityStatus = nextStatus;
    existingRecord.reasonForNotEligible = nextStatus === 'Eligible' ? '' : cleanReason;
    if (hrReferenceRemarks !== undefined) {
      existingRecord.hrReferenceRemarks = String(hrReferenceRemarks || '').trim();
    }
    if (previousAppraisalAvailable !== undefined) {
      existingRecord.previousAppraisalAvailable = previousAppraisalAvailable === 'No' ? 'No' : 'Yes';
    }
    if (nextEligibleFinancialYear !== undefined) {
      existingRecord.nextEligibleFinancialYear = normalizeFinancialYear(nextEligibleFinancialYear);
    } else if (nextStatus === 'Not Eligible' && !existingRecord.nextEligibleFinancialYear) {
      existingRecord.nextEligibleFinancialYear = getNextFinancialYear(normalizedFY);
    }
    existingRecord.supportingDocuments = [...keptDocuments, ...newlyUploadedDocs];
    existingRecord.hrVerifiedBy = verifiedBy;
    existingRecord.hrVerifiedById = verifiedById;
    existingRecord.verifiedDate = now;
    existingRecord.updatedBy = verifiedBy;
    existingRecord.updatedById = verifiedById;
    existingRecord.auditTrail.push({
      action: previousStatus !== nextStatus ? 'STATUS_UPDATED' : 'UPDATED',
      previousStatus,
      newStatus: nextStatus,
      performedBy: verifiedBy,
      performedById: verifiedById,
      performedAt: now,
      remarks: existingRecord.hrReferenceRemarks || '',
    });

    await existingRecord.save();

    const populated = await AppraisalEligibility.findById(existingRecord._id)
      .populate(
        'employeeRef',
        'employeeId name employeename department division designation position dateOfJoining appraiser reviewer director status'
      )
      .lean();

    return res.json({
      success: true,
      message: 'Appraisal eligibility record updated successfully',
      record: formatRecordForResponse(populated, true),
    });
  } catch (error) {
    if (error && error.code === 11000) {
      return res.status(409).json({
        success: false,
        message: 'Duplicate eligibility entry for this employee and financial year is not allowed.',
      });
    }
    console.error('Error updating appraisal eligibility record:', error);
    return res.status(500).json({ success: false, message: error.message || 'Failed to update eligibility record' });
  }
});

/**
 * @route   DELETE /api/performance/appraisal-eligibility/:id
 * @desc    Delete an eligibility record (HR / Admin only)
 * @access  Private (HR, Admin)
 */
router.delete('/:id', auth, auth.authorizeRoles('admin', 'hr'), async (req, res) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
      return res.status(400).json({ success: false, message: 'Invalid eligibility record ID' });
    }

    const doc = await AppraisalEligibility.findByIdAndDelete(req.params.id);
    if (!doc) {
      return res.status(404).json({ success: false, message: 'Eligibility record not found' });
    }

    // Best-effort cleanup of uploaded files
    if (Array.isArray(doc.supportingDocuments)) {
      doc.supportingDocuments.forEach((file) => {
        if (file?.fileName) {
          const fullPath = path.join(uploadRoot, file.fileName);
          if (fs.existsSync(fullPath)) {
            try {
              fs.unlinkSync(fullPath);
            } catch (e) {
              // Ignore cleanup errors
            }
          }
        }
      });
    }

    return res.json({ success: true, message: 'Appraisal eligibility record deleted successfully' });
  } catch (error) {
    console.error('Error deleting appraisal eligibility record:', error);
    return res.status(500).json({ success: false, message: 'Failed to delete eligibility record' });
  }
});

module.exports = router;
