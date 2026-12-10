const AppraisalEligibility = require('../models/AppraisalEligibility');
const Employee = require('../models/Employee');

/**
 * Normalize financial year strings into canonical short format (e.g. "2025-26").
 * Accepts "2025-26", "2025-2026", "2025/26", "2025/2026".
 */
function normalizeFinancialYear(fy) {
  const raw = String(fy || '').trim();
  if (!raw) return '';
  const match = raw.match(/^(\d{4})[-/](\d{2,4})$/);
  if (!match) return raw;
  const startYear = parseInt(match[1], 10);
  const endPart = match[2];
  const endTwoDigits = endPart.length === 4 ? endPart.slice(2) : endPart.padStart(2, '0');
  return `${startYear}-${endTwoDigits}`;
}

/**
 * Return both short and full FY variants for resilient DB queries.
 */
function getFinancialYearVariants(fy) {
  const canonical = normalizeFinancialYear(fy);
  if (!canonical) return [];
  const match = canonical.match(/^(\d{4})-(\d{2})$/);
  if (!match) return [canonical];
  const startYear = parseInt(match[1], 10);
  const fullEnd = `20${match[2]}`;
  return Array.from(new Set([canonical, `${startYear}-${fullEnd}`, String(fy || '').trim()].filter(Boolean)));
}

/**
 * Derive next financial year in short format ("2025-26" -> "2026-27").
 */
function getNextFinancialYear(fy) {
  const canonical = normalizeFinancialYear(fy);
  const match = canonical.match(/^(\d{4})-(\d{2})$/);
  if (!match) return '';
  const nextStart = parseInt(match[1], 10) + 1;
  const nextEnd = String(nextStart + 1).slice(-2);
  return `${nextStart}-${nextEnd}`;
}

/**
 * Find an eligibility record for an employee (by Employee ObjectId or string employeeId)
 * and financial year (matching short/full FY variants).
 */
async function findEligibilityRecord({ employeeRef, employeeId, financialYear }) {
  const variants = getFinancialYearVariants(financialYear);
  if (variants.length === 0) return null;

  const orConditions = [];
  if (employeeRef) {
    orConditions.push({ employeeRef });
  }
  if (employeeId) {
    orConditions.push({ employeeId: new RegExp(`^${String(employeeId).trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i') });
  }
  if (orConditions.length === 0) return null;

  return AppraisalEligibility.findOne({
    financialYear: { $in: variants },
    $or: orConditions,
  }).lean();
}

/**
 * Check whether an employee is allowed to proceed with the appraisal workflow
 * for the given financial year.
 *
 * Rules:
 * - If an eligibility record exists:
 *   - "Eligible": allowed = true
 *   - "Not Eligible": allowed = false
 *   - "Reference Pending": allowed = false
 * - If no eligibility record exists: allowed = true (preserves legacy/unconfigured workflows)
 */
async function checkAppraisalEligibility({ employeeRef, employeeId, financialYear }) {
  let resolvedEmployeeId = employeeId;
  let resolvedEmployeeRef = employeeRef;

  if ((!resolvedEmployeeId || !resolvedEmployeeRef) && (employeeRef || employeeId)) {
    const emp = employeeRef
      ? await Employee.findById(employeeRef).select('_id employeeId name').lean()
      : await Employee.findOne({ employeeId: resolvedEmployeeId }).select('_id employeeId name').lean();
    if (emp) {
      resolvedEmployeeRef = emp._id;
      resolvedEmployeeId = emp.employeeId;
    }
  }

  const record = await findEligibilityRecord({
    employeeRef: resolvedEmployeeRef,
    employeeId: resolvedEmployeeId,
    financialYear,
  });

  if (!record) {
    return {
      hasRecord: false,
      allowed: true,
      eligibilityStatus: 'Not Assessed',
      record: null,
      message: '',
    };
  }

  const canonicalFy = normalizeFinancialYear(financialYear) || record.financialYear;

  if (record.eligibilityStatus === 'Not Eligible') {
    const reasonSuffix = record.reasonForNotEligible ? ` (Reason: ${record.reasonForNotEligible})` : '';
    const nextFySuffix = record.nextEligibleFinancialYear
      ? ` Next eligible cycle: FY ${record.nextEligibleFinancialYear}.`
      : '';
    return {
      hasRecord: true,
      allowed: false,
      eligibilityStatus: record.eligibilityStatus,
      record,
      message: `Employee is marked Not Eligible for FY ${canonicalFy} appraisal cycle${reasonSuffix}.${nextFySuffix}`,
    };
  }

  if (record.eligibilityStatus === 'Reference Pending') {
    return {
      hasRecord: true,
      allowed: false,
      eligibilityStatus: record.eligibilityStatus,
      record,
      message: `Appraisal eligibility for FY ${canonicalFy} is Reference Pending HR verification. Employee cannot proceed until HR verifies eligibility.`,
    };
  }

  return {
    hasRecord: true,
    allowed: true,
    eligibilityStatus: record.eligibilityStatus,
    record,
    message: '',
  };
}

/**
 * Strip HR-only fields when returning eligibility info to an employee.
 */
function sanitizeEligibilityForEmployee(record) {
  if (!record) return null;
  return {
    _id: record._id,
    employeeId: record.employeeId,
    employeeName: record.employeeName,
    financialYear: record.financialYear,
    eligibilityStatus: record.eligibilityStatus,
    reasonForNotEligible: record.reasonForNotEligible || '',
    previousAppraisalAvailable: record.previousAppraisalAvailable || 'Yes',
    nextEligibleFinancialYear: record.nextEligibleFinancialYear || '',
    verifiedDate: record.verifiedDate || null,
  };
}

module.exports = {
  normalizeFinancialYear,
  getFinancialYearVariants,
  getNextFinancialYear,
  findEligibilityRecord,
  checkAppraisalEligibility,
  sanitizeEligibilityForEmployee,
};
