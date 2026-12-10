const mongoose = require('mongoose');

const SupportingDocumentSchema = new mongoose.Schema(
  {
    fileName: { type: String, required: true },
    originalName: { type: String, required: true },
    fileUrl: { type: String, required: true },
    mimeType: { type: String, default: '' },
    size: { type: Number, default: 0 },
    uploadedAt: { type: Date, default: Date.now },
  },
  { _id: true }
);

const AuditEntrySchema = new mongoose.Schema(
  {
    action: { type: String, required: true },
    previousStatus: { type: String, default: '' },
    newStatus: { type: String, default: '' },
    performedBy: { type: String, required: true },
    performedById: { type: String, default: '' },
    performedAt: { type: Date, default: Date.now },
    remarks: { type: String, default: '' },
  },
  { _id: false }
);

const AppraisalEligibilitySchema = new mongoose.Schema(
  {
    employeeRef: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Employee',
      required: true,
      index: true,
    },
    employeeId: {
      type: String,
      required: true,
      trim: true,
      index: true,
    },
    employeeName: {
      type: String,
      required: true,
      trim: true,
    },
    department: {
      type: String,
      trim: true,
      default: '',
    },
    division: {
      type: String,
      trim: true,
      default: '',
    },
    designation: {
      type: String,
      trim: true,
      default: '',
    },
    dateOfJoining: {
      type: Date,
      default: null,
    },
    reportingManager: {
      type: String,
      trim: true,
      default: '',
    },
    financialYear: {
      type: String,
      required: true,
      trim: true,
      index: true,
    },
    eligibilityStatus: {
      type: String,
      enum: ['Eligible', 'Not Eligible', 'Reference Pending'],
      required: true,
      default: 'Eligible',
      index: true,
    },
    reasonForNotEligible: {
      type: String,
      enum: [
        '',
        'Newly Joined',
        'Insufficient Service Period',
        'Previous Appraisal Not Available',
        'Other',
      ],
      default: '',
    },
    hrReferenceRemarks: {
      type: String,
      trim: true,
      default: '',
    },
    previousAppraisalAvailable: {
      type: String,
      enum: ['Yes', 'No'],
      default: 'Yes',
    },
    nextEligibleFinancialYear: {
      type: String,
      trim: true,
      default: '',
    },
    supportingDocuments: {
      type: [SupportingDocumentSchema],
      default: [],
    },
    hrVerifiedBy: {
      type: String,
      trim: true,
      default: '',
    },
    hrVerifiedById: {
      type: String,
      trim: true,
      default: '',
    },
    verifiedDate: {
      type: Date,
      default: Date.now,
    },
    createdBy: {
      type: String,
      trim: true,
      default: '',
    },
    createdById: {
      type: String,
      trim: true,
      default: '',
    },
    updatedBy: {
      type: String,
      trim: true,
      default: '',
    },
    updatedById: {
      type: String,
      trim: true,
      default: '',
    },
    auditTrail: {
      type: [AuditEntrySchema],
      default: [],
    },
  },
  {
    timestamps: true,
  }
);

// Prevent duplicate eligibility entries for the same employee and financial year
AppraisalEligibilitySchema.index(
  { employeeId: 1, financialYear: 1 },
  { unique: true }
);
AppraisalEligibilitySchema.index({ financialYear: 1, eligibilityStatus: 1 });
AppraisalEligibilitySchema.index({ financialYear: 1, department: 1 });

module.exports = mongoose.model('AppraisalEligibility', AppraisalEligibilitySchema);
