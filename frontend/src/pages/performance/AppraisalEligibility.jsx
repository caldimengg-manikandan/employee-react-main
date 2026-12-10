import React, { useState, useEffect, useMemo, useCallback } from 'react';
import {
  UserCheck,
  UserX,
  Clock,
  Users,
  Plus,
  Search,
  Download,
  Eye,
  Edit2,
  Trash2,
  X,
  AlertTriangle,
  ChevronLeft,
  ChevronRight,
  Calendar,
  Building2,
  Briefcase,
  User,
  ShieldCheck,
  Paperclip,
  RefreshCcw,
} from 'lucide-react';
import * as XLSX from 'xlsx';
import { performanceAPI, BASE_URL } from '../../services/api';
import useNotification from '../../hooks/useNotification';
import Notification from '../../components/Notifications/Notification';
import Modal from '../../components/Modals/Modal';

const getCurrentFinancialYearLabel = () => {
  const now = new Date();
  const startYear = now.getMonth() >= 3 ? now.getFullYear() : now.getFullYear() - 1;
  return `${startYear}-${String(startYear + 1).slice(-2)}`;
};

const getFinancialYearOptions = () => {
  const now = new Date();
  const currentStart = now.getMonth() >= 3 ? now.getFullYear() : now.getFullYear() - 1;
  const years = [];
  for (let y = currentStart - 2; y <= currentStart + 2; y += 1) {
    years.push(`${y}-${String(y + 1).slice(-2)}`);
  }
  return years;
};

const getNextFinancialYearLabel = (fy) => {
  const parts = String(fy || '').split('-');
  const start = parseInt(parts[0], 10);
  if (Number.isNaN(start)) return '';
  const nextStart = start + 1;
  return `${nextStart}-${String(nextStart + 1).slice(-2)}`;
};

const formatDate = (dateVal) => {
  if (!dateVal) return '—';
  const d = new Date(dateVal);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleDateString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  });
};

const formatDateInput = (dateVal) => {
  if (!dateVal) return '';
  const d = new Date(dateVal);
  if (Number.isNaN(d.getTime())) return '';
  return d.toISOString().split('T')[0];
};

const REASON_OPTIONS = [
  'Newly Joined',
  'Insufficient Service Period',
  'Previous Appraisal Not Available',
  'Other',
];

const STATUS_OPTIONS = ['Eligible', 'Not Eligible', 'Reference Pending'];

const getStatusBadgeClasses = (status) => {
  switch (status) {
    case 'Eligible':
      return 'bg-emerald-50 text-emerald-700 border-emerald-200';
    case 'Not Eligible':
      return 'bg-rose-50 text-rose-700 border-rose-200';
    case 'Reference Pending':
      return 'bg-amber-50 text-amber-700 border-amber-200';
    default:
      return 'bg-slate-50 text-slate-700 border-slate-200';
  }
};

const AppraisalEligibility = () => {
  const loggedInUser = useMemo(() => {
    try {
      return JSON.parse(sessionStorage.getItem('user') || '{}');
    } catch {
      return {};
    }
  }, []);

  const userRole = String(loggedInUser?.role || '').toLowerCase();
  const canManageByRole = userRole === 'admin' || userRole === 'hr';

  const financialYearOptions = useMemo(() => getFinancialYearOptions(), []);
  const defaultFY = useMemo(() => getCurrentFinancialYearLabel(), []);

  const [records, setRecords] = useState([]);
  const [employees, setEmployees] = useState([]);
  const [summary, setSummary] = useState({
    totalEmployees: 0,
    eligibleEmployees: 0,
    notEligibleEmployees: 0,
    referencePending: 0,
    assessedEmployees: 0,
    unassessedEmployees: 0,
  });

  const [loading, setLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [exporting, setExporting] = useState(false);

  const [canManage, setCanManage] = useState(canManageByRole);
  const [canViewRemarks, setCanViewRemarks] = useState(userRole !== 'employees');

  // Filters & Pagination
  const [filters, setFilters] = useState({
    search: '',
    financialYear: defaultFY,
    department: 'all',
    eligibilityStatus: 'all',
  });
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [page, setPage] = useState(1);
  const [limit, setLimit] = useState(10);
  const [pagination, setPagination] = useState({
    total: 0,
    page: 1,
    limit: 10,
    totalPages: 1,
  });

  // Modals
  const [isFormModalOpen, setIsFormModalOpen] = useState(false);
  const [editingRecord, setEditingRecord] = useState(null);
  const [viewingRecord, setViewingRecord] = useState(null);
  const [deleteTarget, setDeleteTarget] = useState(null);

  const initialFormState = useMemo(
    () => ({
      financialYear: filters.financialYear === 'all' ? defaultFY : filters.financialYear,
      employeeId: '',
      employeeName: '',
      department: '',
      designation: '',
      dateOfJoining: '',
      reportingManager: '',
      eligibilityStatus: 'Eligible',
      reasonForNotEligible: '',
      hrReferenceRemarks: '',
      previousAppraisalAvailable: 'Yes',
      nextEligibleFinancialYear: '',
      hrVerifiedBy: loggedInUser?.name || 'HR',
      verifiedDate: formatDate(new Date()),
    }),
    [defaultFY, filters.financialYear, loggedInUser?.name]
  );

  const [form, setForm] = useState(initialFormState);
  const [employeeSearch, setEmployeeSearch] = useState('');

  const { notification, showSuccess, showError, hideNotification } = useNotification();

  // Debounce search input
  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedSearch(filters.search.trim());
      setPage(1);
    }, 300);
    return () => clearTimeout(timer);
  }, [filters.search]);

  // Load Employee Master list
  const fetchEmployees = useCallback(async () => {
    try {
      const res = await performanceAPI.getAppraisalEligibilityEmployees();
      if (res.data?.success) {
        const list = Array.isArray(res.data.employees) ? res.data.employees : [];
        list.sort((a, b) =>
          String(a.employeeId || '').localeCompare(String(b.employeeId || ''), undefined, {
            numeric: true,
            sensitivity: 'base',
          })
        );
        setEmployees(list);
      }
    } catch (error) {
      console.error('Error loading Employee Master:', error);
    }
  }, []);

  // Load Dashboard Summary
  const fetchSummary = useCallback(async () => {
    try {
      const res = await performanceAPI.getAppraisalEligibilitySummary({
        financialYear: filters.financialYear,
        department: filters.department,
      });
      if (res.data?.success && res.data.summary) {
        setSummary(res.data.summary);
      }
    } catch (error) {
      console.error('Error loading summary counts:', error);
    }
  }, [filters.financialYear, filters.department]);

  // Load Table Records
  const fetchRecords = useCallback(async () => {
    setLoading(true);
    try {
      const res = await performanceAPI.getAppraisalEligibilityList({
        financialYear: filters.financialYear,
        department: filters.department,
        eligibilityStatus: filters.eligibilityStatus,
        search: debouncedSearch,
        page,
        limit,
      });
      if (res.data?.success) {
        setRecords(res.data.records || []);
        if (res.data.pagination) {
          setPagination(res.data.pagination);
        }
        if (res.data.permissions) {
          setCanManage(Boolean(res.data.permissions.canManage));
          setCanViewRemarks(Boolean(res.data.permissions.canViewRemarks));
        }
      }
    } catch (error) {
      console.error('Error loading eligibility records:', error);
      showError(error.response?.data?.message || 'Failed to load appraisal eligibility records');
    } finally {
      setLoading(false);
    }
  }, [
    filters.financialYear,
    filters.department,
    filters.eligibilityStatus,
    debouncedSearch,
    page,
    limit,
    showError,
  ]);

  useEffect(() => {
    fetchEmployees();
  }, [fetchEmployees]);

  useEffect(() => {
    fetchSummary();
  }, [fetchSummary]);

  useEffect(() => {
    fetchRecords();
  }, [fetchRecords]);

  // Dynamic department list from employees + records
  const departmentOptions = useMemo(() => {
    const set = new Set();
    employees.forEach((e) => {
      if (e.department) set.add(e.department);
      if (e.division) set.add(e.division);
    });
    records.forEach((r) => {
      if (r.department) set.add(r.department);
    });
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [employees, records]);

  // Filtered employee options inside Add modal
  const filteredEmployeeOptions = useMemo(() => {
    if (!employeeSearch.trim()) return employees;
    const q = employeeSearch.toLowerCase();
    return employees.filter(
      (e) =>
        String(e.employeeName || '').toLowerCase().includes(q) ||
        String(e.employeeId || '').toLowerCase().includes(q) ||
        String(e.department || '').toLowerCase().includes(q)
    );
  }, [employees, employeeSearch]);

  const fileBaseUrl = useMemo(() => BASE_URL.replace(/\/api\/?$/, ''), []);

  const openAddModal = () => {
    setEditingRecord(null);
    setEmployeeSearch('');
    setForm({
      ...initialFormState,
      financialYear: filters.financialYear === 'all' ? defaultFY : filters.financialYear,
      verifiedDate: formatDate(new Date()),
    });
    setIsFormModalOpen(true);
  };

  const openEditModal = async (record) => {
    setEditingRecord(record);
    setEmployeeSearch('');
    setForm({
      financialYear: record.financialYear || defaultFY,
      employeeId: record.employeeId || '',
      employeeName: record.employeeName || '',
      department: record.department || record.division || '',
      designation: record.designation || '',
      dateOfJoining: formatDateInput(record.dateOfJoining),
      reportingManager: record.reportingManager || '',
      eligibilityStatus: record.eligibilityStatus || 'Eligible',
      reasonForNotEligible: record.reasonForNotEligible || '',
      hrReferenceRemarks: record.hrReferenceRemarks || '',
      previousAppraisalAvailable: record.previousAppraisalAvailable || 'Yes',
      nextEligibleFinancialYear: record.nextEligibleFinancialYear || '',
      hrVerifiedBy: record.hrVerifiedBy || loggedInUser?.name || 'HR',
      verifiedDate: record.verifiedDate ? formatDate(record.verifiedDate) : formatDate(new Date()),
    });
    setIsFormModalOpen(true);
  };

  const handleEmployeeSelect = (selectedEmpId) => {
    const emp = employees.find((e) => e.employeeId === selectedEmpId);
    if (!emp) {
      setForm((prev) => ({
        ...prev,
        employeeId: '',
        employeeName: '',
        department: '',
        designation: '',
        dateOfJoining: '',
        reportingManager: '',
      }));
      return;
    }
    setForm((prev) => ({
      ...prev,
      employeeId: emp.employeeId,
      employeeName: emp.employeeName,
      department: emp.department || emp.division || '',
      designation: emp.designation || '',
      dateOfJoining: formatDateInput(emp.dateOfJoining),
      reportingManager: emp.reportingManager || '',
    }));
  };

  const handleStatusChange = (nextStatus) => {
    setForm((prev) => {
      const next = { ...prev, eligibilityStatus: nextStatus };
      if (nextStatus === 'Eligible') {
        next.reasonForNotEligible = '';
        next.nextEligibleFinancialYear = '';
      } else if (nextStatus === 'Not Eligible') {
        if (!prev.nextEligibleFinancialYear) {
          next.nextEligibleFinancialYear = getNextFinancialYearLabel(prev.financialYear);
        }
      }
      return next;
    });
  };

  const handleSubmit = async (e) => {
    e.preventDefault();

    if (!form.financialYear) {
      showError('Please select a Financial Year.');
      return;
    }
    if (!form.employeeId) {
      showError('Please select an Employee from Employee Master.');
      return;
    }
    if (form.eligibilityStatus === 'Not Eligible' && !form.reasonForNotEligible) {
      showError('Please select a Reason for Not Eligible.');
      return;
    }

    setSubmitting(true);
    try {
      const payload = {
        employeeId: form.employeeId,
        financialYear: form.financialYear,
        eligibilityStatus: form.eligibilityStatus,
        reasonForNotEligible: form.eligibilityStatus === 'Eligible' ? '' : form.reasonForNotEligible,
        hrReferenceRemarks: form.hrReferenceRemarks || '',
        previousAppraisalAvailable: form.previousAppraisalAvailable || 'Yes',
        nextEligibleFinancialYear: form.nextEligibleFinancialYear || '',
      };

      if (editingRecord) {
        const res = await performanceAPI.updateAppraisalEligibility(editingRecord._id, payload);
        if (res.data?.success) {
          showSuccess('Appraisal eligibility record updated successfully.');
        }
      } else {
        const res = await performanceAPI.createAppraisalEligibility(payload);
        if (res.data?.success) {
          showSuccess('Appraisal eligibility record created successfully.');
        }
      }

      setIsFormModalOpen(false);
      setEditingRecord(null);
      await Promise.all([fetchRecords(), fetchSummary()]);
    } catch (error) {
      console.error('Error saving appraisal eligibility:', error);
      showError(error.response?.data?.message || 'Failed to save appraisal eligibility record');
    } finally {
      setSubmitting(false);
    }
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget) return;
    try {
      const res = await performanceAPI.deleteAppraisalEligibility(deleteTarget._id);
      if (res.data?.success) {
        showSuccess('Appraisal eligibility record deleted successfully.');
        setDeleteTarget(null);
        await Promise.all([fetchRecords(), fetchSummary()]);
      }
    } catch (error) {
      console.error('Error deleting eligibility record:', error);
      showError(error.response?.data?.message || 'Failed to delete eligibility record');
    }
  };

  const handleExportExcel = async () => {
    setExporting(true);
    try {
      const res = await performanceAPI.getAppraisalEligibilityList({
        financialYear: filters.financialYear,
        department: filters.department,
        eligibilityStatus: filters.eligibilityStatus,
        search: debouncedSearch,
        all: 'true',
      });
      const exportList = res.data?.records || [];
      if (exportList.length === 0) {
        showError('No records available to export for the selected filters.');
        return;
      }

      const rows = exportList.map((rec, index) => {
        const row = {
          'S.No': index + 1,
          'Employee ID': rec.employeeId || '',
          'Employee Name': rec.employeeName || '',
          Department: rec.department || rec.division || '',
          Designation: rec.designation || '',
          'Date of Joining': formatDate(rec.dateOfJoining),
          'Reporting Manager': rec.reportingManager || '',
          'Financial Year': rec.financialYear || '',
          'Eligibility Status': rec.eligibilityStatus || '',
          Reason: rec.reasonForNotEligible || '-',
          'Previous Appraisal Available': rec.previousAppraisalAvailable || 'Yes',
          'Next Eligible Year': rec.nextEligibleFinancialYear || '-',
          'HR Verified By': rec.hrVerifiedBy || '-',
          'Verified Date': formatDate(rec.verifiedDate),
        };
        if (canViewRemarks) {
          row['HR Reference Remarks'] = rec.hrReferenceRemarks || '';
        }
        return row;
      });

      const ws = XLSX.utils.json_to_sheet(rows);
      const wb = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(wb, ws, 'Appraisal Eligibility');
      const fyTag = filters.financialYear === 'all' ? 'All_FY' : filters.financialYear;
      XLSX.writeFile(wb, `Appraisal_Eligibility_${fyTag}.xlsx`);
      showSuccess('Appraisal eligibility report exported to Excel.');
    } catch (error) {
      console.error('Excel export failed:', error);
      showError('Failed to export eligibility records');
    } finally {
      setExporting(false);
    }
  };

  const startEntry = pagination.total === 0 ? 0 : (pagination.page - 1) * pagination.limit + 1;
  const endEntry = Math.min(pagination.page * pagination.limit, pagination.total);

  return (
    <div className="p-4 sm:p-6 space-y-6 bg-slate-50 min-h-screen">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 bg-white p-5 rounded-2xl border border-slate-200/80 shadow-sm">
        <div className="flex items-center gap-3.5">
          <div className="p-3 rounded-xl bg-gradient-to-br from-[#262760] to-indigo-700 text-white shadow-md">
            <UserCheck className="h-6 w-6" />
          </div>
          <div>
            <h1 className="text-xl sm:text-2xl font-bold text-slate-900">Appraisal Eligibility</h1>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            onClick={handleExportExcel}
            disabled={exporting}
            className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl border border-emerald-200 bg-emerald-50 text-emerald-700 hover:bg-emerald-100 transition-colors text-sm font-semibold disabled:opacity-60"
          >
            <Download className="h-4 w-4" />
            {exporting ? 'Exporting...' : 'Export Excel'}
          </button>

          {canManage && (
            <button
              type="button"
              onClick={openAddModal}
              className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-gradient-to-r from-[#262760] to-indigo-800 text-white hover:from-[#1e1f4d] hover:to-indigo-900 transition-all shadow-md text-sm font-semibold"
            >
              <Plus className="h-4 w-4" />
              Add Eligibility Record
            </button>
          )}
        </div>
      </div>

      {/* Summary Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white rounded-2xl p-5 border border-slate-200/80 shadow-sm flex items-center justify-between">
          <div>
            <p className="text-xs font-semibold uppercase tracking-wider text-slate-500">Total Employees</p>
            <p className="text-3xl font-bold text-slate-900 mt-1">{summary.totalEmployees}</p>
            <p className="text-xs text-slate-400 mt-1">
              {summary.assessedEmployees} assessed · {summary.unassessedEmployees} unassessed
            </p>
          </div>
          <div className="p-3.5 rounded-xl bg-indigo-50 text-indigo-600">
            <Users className="h-6 w-6" />
          </div>
        </div>

        <div className="bg-white rounded-2xl p-5 border border-emerald-100 shadow-sm flex items-center justify-between">
          <div>
            <p className="text-xs font-semibold uppercase tracking-wider text-emerald-700">Eligible Employees</p>
            <p className="text-3xl font-bold text-emerald-700 mt-1">{summary.eligibleEmployees}</p>
            <p className="text-xs text-emerald-600/80 mt-1">FY {filters.financialYear === 'all' ? 'All' : filters.financialYear}</p>
          </div>
          <div className="p-3.5 rounded-xl bg-emerald-50 text-emerald-600">
            <UserCheck className="h-6 w-6" />
          </div>
        </div>

        <div className="bg-white rounded-2xl p-5 border border-rose-100 shadow-sm flex items-center justify-between">
          <div>
            <p className="text-xs font-semibold uppercase tracking-wider text-rose-700">Not Eligible Employees</p>
            <p className="text-3xl font-bold text-rose-700 mt-1">{summary.notEligibleEmployees}</p>
            <p className="text-xs text-rose-600/80 mt-1">Excluded from current cycle</p>
          </div>
          <div className="p-3.5 rounded-xl bg-rose-50 text-rose-600">
            <UserX className="h-6 w-6" />
          </div>
        </div>

        <div className="bg-white rounded-2xl p-5 border border-amber-100 shadow-sm flex items-center justify-between">
          <div>
            <p className="text-xs font-semibold uppercase tracking-wider text-amber-700">Reference Pending</p>
            <p className="text-3xl font-bold text-amber-700 mt-1">{summary.referencePending}</p>
            <p className="text-xs text-amber-600/80 mt-1">Awaiting HR verification</p>
          </div>
          <div className="p-3.5 rounded-xl bg-amber-50 text-amber-600">
            <Clock className="h-6 w-6" />
          </div>
        </div>
      </div>

      {/* Filters */}
      <div className="bg-white p-5 rounded-2xl border border-slate-200/80 shadow-sm">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-4 items-end">
          <div className="lg:col-span-2">
            <label className="block text-xs font-semibold text-slate-600 uppercase tracking-wider mb-1.5">
              Search Employee
            </label>
            <div className="relative">
              <Search className="h-4 w-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={filters.search}
                onChange={(e) => setFilters((prev) => ({ ...prev, search: e.target.value }))}
                placeholder="Search by Employee Name or ID..."
                className="w-full pl-9 pr-3 py-2 text-sm border border-slate-200 bg-slate-50/50 rounded-xl focus:outline-none focus:ring-2 focus:ring-indigo-500 focus:bg-white transition-all"
              />
            </div>
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-600 uppercase tracking-wider mb-1.5">
              Financial Year
            </label>
            <select
              value={filters.financialYear}
              onChange={(e) => {
                setFilters((prev) => ({ ...prev, financialYear: e.target.value }));
                setPage(1);
              }}
              className="w-full px-3 py-2 text-sm border border-slate-200 bg-slate-50/50 rounded-xl font-medium text-slate-800 focus:outline-none focus:ring-2 focus:ring-indigo-500 focus:bg-white"
            >
              <option value="all">All Financial Years</option>
              {financialYearOptions.map((fy) => (
                <option key={fy} value={fy}>
                  FY {fy}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-600 uppercase tracking-wider mb-1.5">
              Department
            </label>
            <select
              value={filters.department}
              onChange={(e) => {
                setFilters((prev) => ({ ...prev, department: e.target.value }));
                setPage(1);
              }}
              className="w-full px-3 py-2 text-sm border border-slate-200 bg-slate-50/50 rounded-xl font-medium text-slate-800 focus:outline-none focus:ring-2 focus:ring-indigo-500 focus:bg-white"
            >
              <option value="all">All Departments</option>
              {departmentOptions.map((dept) => (
                <option key={dept} value={dept}>
                  {dept}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-600 uppercase tracking-wider mb-1.5">
              Eligibility Status
            </label>
            <div className="flex gap-2">
              <select
                value={filters.eligibilityStatus}
                onChange={(e) => {
                  setFilters((prev) => ({ ...prev, eligibilityStatus: e.target.value }));
                  setPage(1);
                }}
                className="w-full px-3 py-2 text-sm border border-slate-200 bg-slate-50/50 rounded-xl font-medium text-slate-800 focus:outline-none focus:ring-2 focus:ring-indigo-500 focus:bg-white"
              >
                <option value="all">All Statuses</option>
                {STATUS_OPTIONS.map((st) => (
                  <option key={st} value={st}>
                    {st}
                  </option>
                ))}
              </select>
              <button
                type="button"
                onClick={() => {
                  setFilters({
                    search: '',
                    financialYear: defaultFY,
                    department: 'all',
                    eligibilityStatus: 'all',
                  });
                  setPage(1);
                }}
                title="Reset filters"
                className="p-2 rounded-xl border border-slate-200 text-slate-500 hover:bg-slate-100 hover:text-slate-700 transition-colors"
              >
                <RefreshCcw className="h-4 w-4" />
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* Data Table */}
      <div className="bg-white rounded-2xl border border-slate-200/80 shadow-sm overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full min-w-[1100px] divide-y divide-slate-100">
            <thead className="bg-[#262760] text-white">
              <tr>
                <th className="px-4 py-3.5 text-left text-xs font-semibold uppercase tracking-wider">Employee ID</th>
                <th className="px-4 py-3.5 text-left text-xs font-semibold uppercase tracking-wider">Employee Name</th>
                <th className="px-4 py-3.5 text-left text-xs font-semibold uppercase tracking-wider">Department</th>
                <th className="px-4 py-3.5 text-left text-xs font-semibold uppercase tracking-wider">Date of Joining</th>
                <th className="px-4 py-3.5 text-center text-xs font-semibold uppercase tracking-wider">Financial Year</th>
                <th className="px-4 py-3.5 text-center text-xs font-semibold uppercase tracking-wider">Eligibility Status</th>
                <th className="px-4 py-3.5 text-left text-xs font-semibold uppercase tracking-wider">Reason</th>
                <th className="px-4 py-3.5 text-center text-xs font-semibold uppercase tracking-wider">Next Eligible Year</th>
                <th className="px-4 py-3.5 text-center text-xs font-semibold uppercase tracking-wider">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 bg-white">
              {loading ? (
                <tr>
                  <td colSpan="9" className="py-12 text-center text-slate-500">
                    <div className="flex justify-center items-center gap-2.5">
                      <div className="animate-spin rounded-full h-6 w-6 border-b-2 border-[#262760]" />
                      <span className="font-medium text-sm">Loading eligibility records...</span>
                    </div>
                  </td>
                </tr>
              ) : records.length === 0 ? (
                <tr>
                  <td colSpan="9" className="py-14 text-center text-slate-500">
                    <div className="flex flex-col items-center">
                      <UserCheck className="h-12 w-12 text-slate-300 mb-3" />
                      <p className="text-base font-semibold text-slate-700">No eligibility records found</p>
                      <p className="text-sm text-slate-400 mt-1">
                        Try adjusting your filters{canManage ? ' or click "Add Eligibility Record" to create one.' : '.'}
                      </p>
                    </div>
                  </td>
                </tr>
              ) : (
                records.map((rec) => (
                  <tr key={rec._id} className="hover:bg-slate-50/80 transition-colors">
                    <td className="px-4 py-3.5 whitespace-nowrap">
                      <span className="inline-flex items-center px-2.5 py-1 rounded-md text-xs font-semibold bg-indigo-50 text-indigo-700 border border-indigo-100 font-mono">
                        {rec.employeeId}
                      </span>
                    </td>
                    <td className="px-4 py-3.5 whitespace-nowrap">
                      <div className="font-semibold text-slate-900 text-sm">{rec.employeeName}</div>
                      {rec.designation && (
                        <div className="text-xs text-slate-400">{rec.designation}</div>
                      )}
                    </td>
                    <td className="px-4 py-3.5 whitespace-nowrap text-sm text-slate-700 font-medium">
                      {rec.department || rec.division || '—'}
                    </td>
                    <td className="px-4 py-3.5 whitespace-nowrap text-sm text-slate-600">
                      {formatDate(rec.dateOfJoining)}
                    </td>
                    <td className="px-4 py-3.5 whitespace-nowrap text-center">
                      <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-semibold bg-slate-100 text-slate-700">
                        FY {rec.financialYear}
                      </span>
                    </td>
                    <td className="px-4 py-3.5 whitespace-nowrap text-center">
                      <span
                        className={`inline-flex items-center px-3 py-1 rounded-full text-xs font-bold border ${getStatusBadgeClasses(
                          rec.eligibilityStatus
                        )}`}
                      >
                        {rec.eligibilityStatus}
                      </span>
                    </td>
                    <td className="px-4 py-3.5 text-sm text-slate-600 max-w-[200px]">
                      <div className="truncate" title={rec.reasonForNotEligible || ''}>
                        {rec.reasonForNotEligible || '—'}
                      </div>
                    </td>
                    <td className="px-4 py-3.5 whitespace-nowrap text-center text-sm font-medium text-slate-700">
                      {rec.nextEligibleFinancialYear ? `FY ${rec.nextEligibleFinancialYear}` : '—'}
                    </td>
                    <td className="px-4 py-3.5 whitespace-nowrap text-center">
                      <div className="flex items-center justify-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => setViewingRecord(rec)}
                          className="p-2 rounded-lg bg-indigo-50 text-indigo-600 hover:bg-indigo-600 hover:text-white transition-all"
                          title="View Details"
                        >
                          <Eye className="h-4 w-4" />
                        </button>
                        {canManage && (
                          <>
                            <button
                              type="button"
                              onClick={() => openEditModal(rec)}
                              className="p-2 rounded-lg bg-blue-50 text-blue-600 hover:bg-blue-600 hover:text-white transition-all"
                              title="Edit Record"
                            >
                              <Edit2 className="h-4 w-4" />
                            </button>
                            <button
                              type="button"
                              onClick={() => setDeleteTarget(rec)}
                              className="p-2 rounded-lg bg-rose-50 text-rose-600 hover:bg-rose-600 hover:text-white transition-all"
                              title="Delete Record"
                            >
                              <Trash2 className="h-4 w-4" />
                            </button>
                          </>
                        )}
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>

        {/* Pagination Footer */}
        <div className="px-5 py-3.5 border-t border-slate-100 bg-slate-50/70 flex flex-col sm:flex-row items-center justify-between gap-3">
          <div className="flex items-center gap-3 text-xs sm:text-sm text-slate-600">
            <span>
              Showing <span className="font-semibold text-slate-800">{startEntry}</span> to{' '}
              <span className="font-semibold text-slate-800">{endEntry}</span> of{' '}
              <span className="font-semibold text-slate-800">{pagination.total}</span> entries
            </span>
            <select
              value={limit}
              onChange={(e) => {
                setLimit(Number(e.target.value));
                setPage(1);
              }}
              className="border border-slate-200 rounded-lg px-2 py-1 text-xs bg-white text-slate-700"
            >
              {[10, 25, 50, 100].map((sz) => (
                <option key={sz} value={sz}>
                  {sz} / page
                </option>
              ))}
            </select>
          </div>

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              disabled={pagination.page <= 1}
              onClick={() => setPage((p) => Math.max(p - 1, 1))}
              className="p-1.5 rounded-lg border border-slate-200 bg-white text-slate-600 hover:bg-slate-100 disabled:opacity-40 disabled:cursor-not-allowed"
            >
              <ChevronLeft className="h-4 w-4" />
            </button>
            <span className="px-3 py-1 text-xs font-semibold text-slate-700">
              Page {pagination.page} of {pagination.totalPages}
            </span>
            <button
              type="button"
              disabled={pagination.page >= pagination.totalPages}
              onClick={() => setPage((p) => Math.min(p + 1, pagination.totalPages))}
              className="p-1.5 rounded-lg border border-slate-200 bg-white text-slate-600 hover:bg-slate-100 disabled:opacity-40 disabled:cursor-not-allowed"
            >
              <ChevronRight className="h-4 w-4" />
            </button>
          </div>
        </div>
      </div>

      {/* Add / Edit Modal */}
      {isFormModalOpen && (
        <div className="fixed inset-0 z-50 bg-black/50 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl shadow-2xl w-full max-w-3xl max-h-[92vh] overflow-hidden flex flex-col">
            <div className="bg-gradient-to-r from-[#262760] to-indigo-800 px-6 py-4 flex items-center justify-between text-white">
              <div className="flex items-center gap-3">
                <UserCheck className="h-5 w-5" />
                <h2 className="text-lg font-bold">
                  {editingRecord ? 'Edit Appraisal Eligibility' : 'Add Appraisal Eligibility'}
                </h2>
              </div>
              <button
                type="button"
                onClick={() => {
                  setIsFormModalOpen(false);
                  setEditingRecord(null);
                }}
                className="p-1 rounded-lg hover:bg-white/15 transition-colors"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <form onSubmit={handleSubmit} className="p-6 overflow-y-auto space-y-5">
              {/* Financial Year & Employee Master Selection */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-semibold text-slate-600 uppercase tracking-wider mb-1">
                    Financial Year <span className="text-rose-500">*</span>
                  </label>
                  <select
                    value={form.financialYear}
                    onChange={(e) => {
                      const nextFy = e.target.value;
                      setForm((prev) => ({
                        ...prev,
                        financialYear: nextFy,
                        nextEligibleFinancialYear:
                          prev.eligibilityStatus === 'Not Eligible'
                            ? getNextFinancialYearLabel(nextFy)
                            : prev.nextEligibleFinancialYear,
                      }));
                    }}
                    className="w-full border border-slate-200 rounded-xl px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-[#262760]"
                    required
                  >
                    {financialYearOptions.map((fy) => (
                      <option key={fy} value={fy}>
                        FY {fy}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-600 uppercase tracking-wider mb-1">
                    Employee Name (Employee Master) <span className="text-rose-500">*</span>
                  </label>
                  {editingRecord ? (
                    <input
                      type="text"
                      value={`${form.employeeName} (${form.employeeId})`}
                      readOnly
                      className="w-full border border-slate-200 bg-slate-100 rounded-xl px-3 py-2 text-sm text-slate-700 cursor-not-allowed"
                    />
                  ) : (
                    <div className="space-y-1.5">
                      <input
                        type="text"
                        value={employeeSearch}
                        onChange={(e) => setEmployeeSearch(e.target.value)}
                        placeholder="Filter employee list by name or ID..."
                        className="w-full border border-slate-200 rounded-xl px-3 py-1.5 text-xs focus:outline-none focus:ring-2 focus:ring-indigo-400"
                      />
                      <select
                        value={form.employeeId}
                        onChange={(e) => handleEmployeeSelect(e.target.value)}
                        className="w-full border border-slate-200 rounded-xl px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-[#262760]"
                        required
                      >
                        <option value="">Select Employee</option>
                        {filteredEmployeeOptions.map((emp) => (
                          <option key={emp._id || emp.employeeId} value={emp.employeeId}>
                            {emp.employeeName} ({emp.employeeId})
                          </option>
                        ))}
                      </select>
                    </div>
                  )}
                </div>
              </div>

              {/* Auto-fetched Employee Master Info */}
              <div className="bg-slate-50 border border-slate-200 rounded-xl p-4 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                <div>
                  <span className="block text-[11px] font-semibold uppercase text-slate-400">Employee ID</span>
                  <span className="text-sm font-bold text-slate-800 font-mono">{form.employeeId || '—'}</span>
                </div>
                <div>
                  <span className="block text-[11px] font-semibold uppercase text-slate-400">Department</span>
                  <span className="text-sm font-semibold text-slate-700">{form.department || '—'}</span>
                </div>
                <div>
                  <span className="block text-[11px] font-semibold uppercase text-slate-400">Designation</span>
                  <span className="text-sm font-semibold text-slate-700">{form.designation || '—'}</span>
                </div>
                <div>
                  <span className="block text-[11px] font-semibold uppercase text-slate-400">Date of Joining</span>
                  <span className="text-sm font-semibold text-slate-700">
                    {form.dateOfJoining ? formatDate(form.dateOfJoining) : '—'}
                  </span>
                </div>
                <div className="sm:col-span-2 lg:col-span-4 pt-1 border-t border-slate-200/80">
                  <span className="text-[11px] font-semibold uppercase text-slate-400 mr-2">Reporting Manager:</span>
                  <span className="text-sm font-semibold text-slate-700">{form.reportingManager || '—'}</span>
                </div>
              </div>

              {/* Eligibility Fields */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-semibold text-slate-600 uppercase tracking-wider mb-1">
                    Eligibility Status <span className="text-rose-500">*</span>
                  </label>
                  <select
                    value={form.eligibilityStatus}
                    onChange={(e) => handleStatusChange(e.target.value)}
                    className="w-full border border-slate-200 rounded-xl px-3 py-2 text-sm font-semibold focus:outline-none focus:ring-2 focus:ring-[#262760]"
                    required
                  >
                    {STATUS_OPTIONS.map((st) => (
                      <option key={st} value={st}>
                        {st}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-600 uppercase tracking-wider mb-1">
                    Reason for Not Eligible {form.eligibilityStatus === 'Not Eligible' && <span className="text-rose-500">*</span>}
                  </label>
                  <select
                    value={form.reasonForNotEligible}
                    onChange={(e) => setForm((prev) => ({ ...prev, reasonForNotEligible: e.target.value }))}
                    disabled={form.eligibilityStatus === 'Eligible'}
                    required={form.eligibilityStatus === 'Not Eligible'}
                    className="w-full border border-slate-200 rounded-xl px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-[#262760] disabled:bg-slate-100 disabled:text-slate-400"
                  >
                    <option value="">
                      {form.eligibilityStatus === 'Eligible' ? 'Not Applicable' : 'Select Reason'}
                    </option>
                    {REASON_OPTIONS.map((reason) => (
                      <option key={reason} value={reason}>
                        {reason}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-600 uppercase tracking-wider mb-1">
                    Previous Appraisal Available
                  </label>
                  <select
                    value={form.previousAppraisalAvailable}
                    onChange={(e) => setForm((prev) => ({ ...prev, previousAppraisalAvailable: e.target.value }))}
                    className="w-full border border-slate-200 rounded-xl px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-[#262760]"
                  >
                    <option value="Yes">Yes</option>
                    <option value="No">No</option>
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-600 uppercase tracking-wider mb-1">
                    Next Eligible Financial Year
                  </label>
                  <select
                    value={form.nextEligibleFinancialYear}
                    onChange={(e) => setForm((prev) => ({ ...prev, nextEligibleFinancialYear: e.target.value }))}
                    className="w-full border border-slate-200 rounded-xl px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-[#262760]"
                  >
                    <option value="">Select Next Eligible Year (Optional)</option>
                    {financialYearOptions.map((fy) => (
                      <option key={fy} value={fy}>
                        FY {fy}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {/* HR Reference Remarks */}
              <div>
                <label className="block text-xs font-semibold text-slate-600 uppercase tracking-wider mb-1">
                  HR Reference Remarks
                </label>
                <textarea
                  rows={3}
                  value={form.hrReferenceRemarks}
                  onChange={(e) => setForm((prev) => ({ ...prev, hrReferenceRemarks: e.target.value }))}
                  placeholder="Add HR reference remarks for current/future appraisal cycle tracking..."
                  className="w-full border border-slate-200 rounded-xl px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-[#262760] resize-none"
                />
              </div>

              {/* HR Verification Metadata */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-2 border-t border-slate-100">
                <div>
                  <label className="block text-xs font-semibold text-slate-500 uppercase tracking-wider mb-1">
                    HR Verified By
                  </label>
                  <input
                    type="text"
                    value={form.hrVerifiedBy}
                    readOnly
                    className="w-full border border-slate-200 bg-slate-100 rounded-xl px-3 py-2 text-sm text-slate-700 cursor-not-allowed"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-500 uppercase tracking-wider mb-1">
                    Verified Date
                  </label>
                  <input
                    type="text"
                    value={form.verifiedDate}
                    readOnly
                    className="w-full border border-slate-200 bg-slate-100 rounded-xl px-3 py-2 text-sm text-slate-700 cursor-not-allowed"
                  />
                </div>
              </div>

              <div className="flex justify-end gap-3 pt-4 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => {
                    setIsFormModalOpen(false);
                    setEditingRecord(null);
                  }}
                  className="px-4 py-2 rounded-xl border border-slate-200 text-slate-700 hover:bg-slate-50 text-sm font-medium"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  className="px-5 py-2 rounded-xl bg-[#262760] text-white hover:bg-[#1e1f4d] text-sm font-semibold disabled:opacity-60"
                >
                  {submitting ? 'Saving...' : editingRecord ? 'Update Record' : 'Save Eligibility'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* View Modal */}
      {viewingRecord && (
        <div className="fixed inset-0 z-50 bg-black/50 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl shadow-2xl w-full max-w-3xl max-h-[90vh] overflow-hidden flex flex-col">
            <div className="bg-gradient-to-r from-[#262760] to-indigo-800 px-6 py-4 flex items-center justify-between text-white">
              <div>
                <h2 className="text-lg font-bold">Appraisal Eligibility Details</h2>
                <p className="text-xs text-indigo-100 mt-0.5">
                  FY {viewingRecord.financialYear} · {viewingRecord.employeeName} ({viewingRecord.employeeId})
                </p>
              </div>
              <button
                type="button"
                onClick={() => setViewingRecord(null)}
                className="p-1 rounded-lg hover:bg-white/15 transition-colors"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="p-6 overflow-y-auto space-y-5">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="bg-indigo-50/60 border border-indigo-100 rounded-xl p-4 space-y-2.5">
                  <h3 className="text-sm font-bold text-[#262760] flex items-center gap-2">
                    <User className="h-4 w-4" /> Employee Information
                  </h3>
                  <div className="text-sm space-y-1.5">
                    <div className="flex justify-between">
                      <span className="text-slate-500">Employee ID:</span>
                      <span className="font-semibold text-slate-900 font-mono">{viewingRecord.employeeId}</span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-slate-500">Name:</span>
                      <span className="font-semibold text-slate-900">{viewingRecord.employeeName}</span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-slate-500 flex items-center gap-1"><Building2 className="h-3.5 w-3.5" /> Department:</span>
                      <span className="font-semibold text-slate-800">{viewingRecord.department || viewingRecord.division || '—'}</span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-slate-500 flex items-center gap-1"><Briefcase className="h-3.5 w-3.5" /> Designation:</span>
                      <span className="font-semibold text-slate-800">{viewingRecord.designation || '—'}</span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-slate-500 flex items-center gap-1"><Calendar className="h-3.5 w-3.5" /> Date of Joining:</span>
                      <span className="font-semibold text-slate-800">{formatDate(viewingRecord.dateOfJoining)}</span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-slate-500">Reporting Manager:</span>
                      <span className="font-semibold text-slate-800">{viewingRecord.reportingManager || '—'}</span>
                    </div>
                  </div>
                </div>

                <div className="bg-emerald-50/50 border border-emerald-100 rounded-xl p-4 space-y-2.5">
                  <h3 className="text-sm font-bold text-emerald-900 flex items-center gap-2">
                    <ShieldCheck className="h-4 w-4" /> Eligibility Assessment
                  </h3>
                  <div className="text-sm space-y-1.5">
                    <div className="flex justify-between items-center">
                      <span className="text-slate-500">Financial Year:</span>
                      <span className="font-semibold text-slate-900">FY {viewingRecord.financialYear}</span>
                    </div>
                    <div className="flex justify-between items-center">
                      <span className="text-slate-500">Status:</span>
                      <span
                        className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-bold border ${getStatusBadgeClasses(
                          viewingRecord.eligibilityStatus
                        )}`}
                      >
                        {viewingRecord.eligibilityStatus}
                      </span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-slate-500">Reason:</span>
                      <span className="font-semibold text-slate-800">{viewingRecord.reasonForNotEligible || '—'}</span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-slate-500">Previous Appraisal:</span>
                      <span className="font-semibold text-slate-800">{viewingRecord.previousAppraisalAvailable || 'Yes'}</span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-slate-500">Next Eligible Year:</span>
                      <span className="font-semibold text-slate-800">
                        {viewingRecord.nextEligibleFinancialYear ? `FY ${viewingRecord.nextEligibleFinancialYear}` : '—'}
                      </span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-slate-500">HR Verified By:</span>
                      <span className="font-semibold text-slate-800">
                        {viewingRecord.hrVerifiedBy || '—'} ({formatDate(viewingRecord.verifiedDate)})
                      </span>
                    </div>
                  </div>
                </div>
              </div>

              {canViewRemarks && (
                <div className="bg-slate-50 border border-slate-200 rounded-xl p-4">
                  <h4 className="text-xs font-bold uppercase tracking-wider text-slate-500 mb-1.5">
                    HR Reference Remarks
                  </h4>
                  <p className="text-sm text-slate-700 whitespace-pre-wrap">
                    {viewingRecord.hrReferenceRemarks || 'No HR reference remarks recorded.'}
                  </p>
                </div>
              )}

              {canViewRemarks && Array.isArray(viewingRecord.supportingDocuments) && viewingRecord.supportingDocuments.length > 0 && (
                <div className="bg-white border border-slate-200 rounded-xl p-4">
                  <h4 className="text-xs font-bold uppercase tracking-wider text-slate-500 mb-2">
                    Supporting Documents
                  </h4>
                  <div className="space-y-1.5">
                    {viewingRecord.supportingDocuments.map((doc) => (
                      <a
                        key={doc._id || doc.fileName}
                        href={`${fileBaseUrl}${doc.fileUrl}`}
                        target="_blank"
                        rel="noreferrer"
                        className="flex items-center gap-2 text-sm text-indigo-600 hover:underline"
                      >
                        <Paperclip className="h-4 w-4 shrink-0" />
                        <span>{doc.originalName || doc.fileName}</span>
                      </a>
                    ))}
                  </div>
                </div>
              )}
            </div>

            <div className="px-6 py-3.5 border-t border-slate-100 flex justify-end">
              <button
                type="button"
                onClick={() => setViewingRecord(null)}
                className="px-5 py-2 rounded-xl bg-[#262760] text-white hover:bg-[#1e1f4d] text-sm font-semibold"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Delete Confirmation Modal */}
      <Modal
        isOpen={Boolean(deleteTarget)}
        onClose={() => setDeleteTarget(null)}
        title="Confirm Deletion"
        size="sm"
      >
        <div className="space-y-4">
          <div className="flex items-start gap-3 text-rose-600">
            <AlertTriangle className="w-8 h-8 shrink-0" />
            <p className="text-sm text-slate-700">
              Are you sure you want to delete the eligibility record for{' '}
              <span className="font-bold text-slate-900">
                {deleteTarget?.employeeName} ({deleteTarget?.employeeId})
              </span>{' '}
              for <span className="font-semibold">FY {deleteTarget?.financialYear}</span>?
            </p>
          </div>
          <div className="flex justify-end gap-3 pt-2">
            <button
              type="button"
              onClick={() => setDeleteTarget(null)}
              className="px-4 py-2 border border-slate-300 text-slate-700 rounded-xl hover:bg-slate-50 text-sm font-medium"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={handleConfirmDelete}
              className="px-4 py-2 bg-rose-600 text-white rounded-xl hover:bg-rose-700 text-sm font-semibold"
            >
              Delete
            </button>
          </div>
        </div>
      </Modal>

      <Notification
        message={notification.message}
        type={notification.type}
        isVisible={notification.isVisible}
        onClose={hideNotification}
      />
    </div>
  );
};

export default AppraisalEligibility;
