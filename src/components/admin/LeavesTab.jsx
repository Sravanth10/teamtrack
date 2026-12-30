import React, { useMemo, useState } from 'react'
import { Calendar, Download, Filter, Loader, RotateCcw, Search, Pencil, AlertTriangle, Trash2 } from 'lucide-react'
import { supabase } from '../../lib/supabaseClient'
import { canDeleteLeaveReport, deleteLeaveReport } from '../../lib/absenceReporting'
import EditImportedAbsenceModal from '../EditImportedAbsenceModal'
import { canEditImportedAbsence, getImportedDateLabel } from '../../lib/importedAbsences'
import {
  ABSENCE_TYPES,
  filterLeaveReports,
  getLeaveReportData,
  getLeaveReporterLabel,
  getFinancialYearStart,
  getLeaveFinancialYears,
  parseLeaveDescription
} from '../../lib/leaves'
import { toDateKey } from '../../lib/utils'
import { downloadExcelReport } from '../../lib/reports'

const FINANCIAL_MONTHS = [
  'April', 'May', 'June', 'July', 'August', 'September',
  'October', 'November', 'December', 'January', 'February', 'March'
]

const createDefaultFilters = () => {
  const now = new Date()
  return {
    view: 'all',
    financialYear: String(getFinancialYearStart(now)),
    quarter: String(Math.floor(((now.getMonth() + 9) % 12) / 3) + 1),
    month: String(now.getMonth()),
    category: 'all',
    subtype: 'all',
    personQuery: '',
    reviewStatus: 'all'
  }
}

export const LeavesTab = ({ groupedLeaves, leavesLoading, profile, onSaved }) => {
  const [filters, setFilters] = useState(createDefaultFilters)
  const [exportError, setExportError] = useState(null)
  const [exporting, setExporting] = useState(false)
  const [editingReport, setEditingReport] = useState(null)
  const [deletingReport, setDeletingReport] = useState(null)
  const [deleteError, setDeleteError] = useState(null)
  const financialYears = useMemo(() => (
    [...new Set([...getLeaveFinancialYears(groupedLeaves), Number(filters.financialYear)])].sort((a, b) => b - a)
  ), [groupedLeaves, filters.financialYear])
  const filteredLeaves = useMemo(() => filterLeaveReports(groupedLeaves, filters), [groupedLeaves, filters])
  const hasFilters = filters.view !== 'all' || filters.category !== 'all' || filters.personQuery.trim() !== '' || filters.reviewStatus !== 'all'
  const updateFilter = (name, value) => setFilters(previous => ({ ...previous, [name]: value }))
  const selectClass = 'w-full rounded-xl border border-dark-700 bg-dark-950 px-3 py-2.5 text-sm text-slate-200 focus:outline-none focus:border-brand-500'
  const labelClass = 'block text-xs font-semibold text-slate-400 mb-1.5'

  const handleExportLeaves = async () => {
    if (leavesLoading || exporting || filteredLeaves.length === 0) return
    setExportError(null)
    setExporting(true)
    try {
      await downloadExcelReport({
        ...getLeaveReportData(filteredLeaves),
        sheetName: 'Leave Report',
        filename: `teamtrack_leave_report_${toDateKey(new Date())}.xlsx`
      })
    } catch (err) {
      setExportError(`Unable to export leave report: ${err.message}`)
    } finally {
      setExporting(false)
    }
  }

  const handleDeleteLeave = async leave => {
    if (deletingReport || !canDeleteLeaveReport(leave, profile)) return
    const report = groupedLeaves.find(row => row.key === leave.key) || leave
    const person = report.user?.name || report.user?.email || 'this person'
    if (!window.confirm(`Delete this absence report for ${person} (${getImportedDateLabel(report)})? The entire report and all its days will be removed.`)) return
    setDeletingReport(report.key); setDeleteError(null)
    try {
      await deleteLeaveReport(supabase, report)
      await onSaved?.()
    } catch (err) { setDeleteError(`Unable to delete report: ${err.message}`) }
    finally { setDeletingReport(null) }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-dark-800 pb-4">
        <div>
          <h2 className="text-xl font-bold text-white flex items-center gap-2">
            <Calendar className="h-5 w-5 text-brand-400" />
            Reported Leaves
          </h2>
          <p className="text-xs text-slate-500 mt-1">
            Leave, WFO exception, and holiday reports for supervisors, lead admins, and members in your Build Teams.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <div className="text-xs text-slate-450 bg-dark-900 border border-dark-800 px-3 py-1.5 rounded-xl font-bold shrink-0">
            Showing {filteredLeaves.length} of {groupedLeaves.length} reports
          </div>
          <button
            type="button"
            onClick={handleExportLeaves}
            disabled={leavesLoading || exporting || filteredLeaves.length === 0}
            title="Download the matching leave reports as Excel with column filters"
            className="flex items-center justify-center gap-2 rounded-xl bg-dark-900 border border-dark-700 hover:bg-dark-800 text-slate-350 hover:text-white font-semibold text-sm px-4 py-2.5 transition disabled:opacity-40 disabled:cursor-not-allowed"
          >
            <Download className="h-4 w-4 text-brand-400" />
            {exporting ? 'Exporting...' : 'Export Leave Report'}
          </button>
        </div>
      </div>

      {exportError && (
        <div role="alert" className="rounded-xl bg-rose-500/10 border border-rose-500/20 p-3 text-sm text-rose-400">
          {exportError}
        </div>
      )}
      {deleteError && <div role="alert" className="rounded-xl border border-rose-500/20 bg-review-surface p-3 text-sm text-review-text">{deleteError}</div>}

      <div className="rounded-2xl border border-dark-800 bg-dark-900 p-4 space-y-4">
        <div className="flex items-center justify-between gap-3">
          <h3 className="flex items-center gap-2 text-sm font-bold text-slate-200">
            <Filter className="h-4 w-4 text-brand-400" />
            Filter reports
          </h3>
          <button
            type="button"
            onClick={() => setFilters(createDefaultFilters())}
            disabled={!hasFilters}
            className="flex items-center gap-1.5 text-xs font-semibold text-brand-400 hover:text-brand-300 disabled:opacity-40 disabled:cursor-default"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            Clear filters
          </button>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-4">
          <div>
            <label htmlFor="leaves-verification" className={labelClass}>Verification status</label>
            <select id="leaves-verification" className={selectClass} value={filters.reviewStatus} onChange={event => updateFilter('reviewStatus', event.target.value)}>
              <option value="all">All reports</option><option value="needs_verification">Needs verification</option><option value="recorded">Recorded</option><option value="verified">Verified</option><option value="cancelled">Cancelled / duplicate</option>
            </select>
          </div>
          <div>
            <label htmlFor="leaves-view" className={labelClass}>View</label>
            <select id="leaves-view" value={filters.view} onChange={event => updateFilter('view', event.target.value)} className={selectClass}>
              <option value="all">All dates</option>
              <option value="quarterly">Quarterly (financial year)</option>
              <option value="monthly">Monthly</option>
            </select>
          </div>

          {filters.view !== 'all' && (
            <div>
              <label htmlFor="leaves-financial-year" className={labelClass}>Financial year (April–March)</label>
              <select id="leaves-financial-year" value={filters.financialYear} onChange={event => updateFilter('financialYear', event.target.value)} className={selectClass}>
                {financialYears.map(year => <option key={year} value={year}>FY {year}–{String(year + 1).slice(-2)}</option>)}
              </select>
            </div>
          )}

          {filters.view === 'quarterly' && (
            <div>
              <label htmlFor="leaves-quarter" className={labelClass}>Quarter</label>
              <select id="leaves-quarter" value={filters.quarter} onChange={event => updateFilter('quarter', event.target.value)} className={selectClass}>
                <option value="1">Q1: April–June</option>
                <option value="2">Q2: July–September</option>
                <option value="3">Q3: October–December</option>
                <option value="4">Q4: January–March</option>
              </select>
            </div>
          )}

          {filters.view === 'monthly' && (
            <div>
              <label htmlFor="leaves-month" className={labelClass}>Month</label>
              <select id="leaves-month" value={filters.month} onChange={event => updateFilter('month', event.target.value)} className={selectClass}>
                {FINANCIAL_MONTHS.map((name, index) => {
                  const month = (index + 3) % 12
                  const year = Number(filters.financialYear) + (month < 3 ? 1 : 0)
                  return <option key={month} value={month}>{name} {year}</option>
                })}
              </select>
            </div>
          )}

          <div>
            <label htmlFor="leaves-category" className={labelClass}>Absence category</label>
            <select
              id="leaves-category"
              value={filters.category}
              onChange={event => setFilters(previous => ({ ...previous, category: event.target.value, subtype: 'all' }))}
              className={selectClass}
            >
              <option value="all">All categories</option>
              {Object.entries(ABSENCE_TYPES).map(([value, config]) => <option key={value} value={value}>{config.label}</option>)}
            </select>
          </div>

          {filters.category !== 'all' && (
            <div>
              <label htmlFor="leaves-subtype" className={labelClass}>{ABSENCE_TYPES[filters.category].subtypeLabel}</label>
              <select id="leaves-subtype" value={filters.subtype} onChange={event => updateFilter('subtype', event.target.value)} className={selectClass}>
                <option value="all">All types</option>
                {ABSENCE_TYPES[filters.category].subtypes.map(subtype => <option key={subtype} value={subtype}>{subtype}</option>)}
                <option value="unspecified">Not specified (older reports)</option>
              </select>
            </div>
          )}

          <div>
            <label htmlFor="leaves-person" className={labelClass}>Person</label>
            <div className="relative">
              <Search className="absolute left-3 top-3 h-4 w-4 text-slate-500 pointer-events-none" />
              <input
                id="leaves-person"
                type="search"
                value={filters.personQuery}
                onChange={event => updateFilter('personQuery', event.target.value)}
                placeholder="Search name or employee ID"
                className={`${selectClass} pl-9`}
              />
            </div>
          </div>
        </div>
        {filters.view !== 'all' && (
          <p className="text-xs text-slate-500">Dates shown are the reported leave days within the selected period. Imported reports retain their full source range and total when the range overlaps this period.</p>
        )}
      </div>

      {leavesLoading ? (
        <div className="flex justify-center py-12">
          <Loader className="h-8 w-8 text-brand-500 animate-spin" />
        </div>
      ) : groupedLeaves.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-dark-800 p-12 text-center max-w-md mx-auto mt-8 bg-dark-900/30">
          <Calendar className="h-12 w-12 text-slate-600 mx-auto mb-4" />
          <h3 className="text-base font-bold text-white mb-1">No Leaves Reported</h3>
          <p className="text-sm text-slate-550">
            Reported leaves, WFO exceptions, and holidays will appear here.
          </p>
        </div>
      ) : filteredLeaves.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-dark-800 p-10 text-center bg-dark-900/30">
          <Search className="h-8 w-8 text-slate-600 mx-auto mb-3" />
          <h3 className="text-base font-bold text-white mb-1">No matching reports</h3>
          <p className="text-sm text-slate-500">Try another period, category, or person, or clear the filters.</p>
        </div>
      ) : (
        <div className="grid gap-4 grid-cols-1 lg:grid-cols-2">
          {filteredLeaves.map((leave) => {
            const { type, subtype, leaveId, discussedWith, approvedBy, reason, appliedInUltimatix } = parseLeaveDescription(leave.description)
            const reportedBy = getLeaveReporterLabel(leave)
            const dateDisplay = getImportedDateLabel(leave)
            const typeStyles = {
              'LEAVE': 'bg-rose-500/10 text-rose-400 border-rose-500/20',
              'WFO EXCEPTION': 'bg-amber-500/10 text-amber-400 border-amber-500/20',
              'HOLIDAY': 'bg-brand-500/10 text-brand-400 border-brand-500/20'
            }
            const typeStyle = typeStyles[type.toUpperCase()] || 'bg-slate-500/10 text-slate-400 border-slate-500/20'

            return (
              <div
                key={leave.key}
                className={`rounded-2xl border p-5 flex flex-col gap-3 transition-colors shadow-glass ${leave.reviewStatus === 'needs_verification' ? 'border-rose-500/60 bg-review-surface' : 'border-dark-800 bg-dark-900'}`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <h4 className="font-sans font-bold text-white text-sm truncate">
                      {leave.user?.name || leave.user?.email || 'Unknown Member'}
                    </h4>
                    <span className="text-[10px] text-slate-505 font-mono select-all">{leave.user?.email}</span>
                    {leave.user?.employee_id && (
                      <p className="text-[10px] text-slate-500 font-mono select-all">Emp ID: {leave.user.employee_id}</p>
                    )}
                  </div>
                  <div className="flex shrink-0 items-center gap-2"><span className={`px-2 py-0.5 text-[9px] uppercase font-bold tracking-wide rounded border shrink-0 ${typeStyle}`}>
                    {type}
                  </span>
                  {canDeleteLeaveReport(leave, profile) && <button type="button" aria-label={`Delete absence report for ${leave.user?.name || leave.user?.email || 'this person'}`} title="Delete entire report" disabled={Boolean(deletingReport)} onClick={() => handleDeleteLeave(leave)} className="rounded-lg border border-rose-500/20 p-1.5 text-rose-400 hover:bg-rose-500/10 disabled:opacity-40">{deletingReport === leave.key ? <Loader className="h-3.5 w-3.5 animate-spin" /> : <Trash2 className="h-3.5 w-3.5" />}</button>}
                  </div>
                </div>

                {leave.imported && <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className={`inline-flex items-center gap-1.5 rounded-lg border px-2 py-1 text-xs font-semibold ${leave.reviewStatus === 'needs_verification' ? 'border-rose-500/40 text-review-text' : leave.reviewStatus === 'verified' ? 'border-emerald-500/30 text-emerald-400' : 'border-dark-700 text-slate-400'}`}>
                    {leave.reviewStatus === 'needs_verification' && <AlertTriangle className="h-3.5 w-3.5" />}{leave.reviewStatus === 'needs_verification' ? 'Needs verification' : leave.reviewStatus === 'verified' ? 'Verified' : leave.reviewStatus === 'cancelled' ? 'Cancelled / duplicate' : 'Imported'}
                  </span>
                  {canEditImportedAbsence(leave, profile) && <button type="button" onClick={() => setEditingReport(leave)} className="flex items-center gap-1.5 rounded-lg border border-dark-700 px-3 py-1.5 text-xs font-semibold text-brand-300 hover:bg-dark-800"><Pencil className="h-3.5 w-3.5" />Edit report</button>}
                </div>}
                {leave.reviewStatus === 'needs_verification' && <ul className="list-disc space-y-1 pl-4 text-xs text-review-text">{leave.reviewIssues.map(issue => <li key={issue}>{issue}</li>)}</ul>}

                {subtype && <p className="text-xs font-semibold text-brand-400">{subtype}</p>}
                {type.toLowerCase() === 'wfo exception' && appliedInUltimatix && <p className="text-xs text-slate-400">Applied in Ultimatix? <span className="text-slate-200">{appliedInUltimatix}</span></p>}
                {reportedBy && <p className="text-xs text-slate-400">Reported by: <span className="text-slate-200">{reportedBy}</span></p>}

                <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs text-slate-400">
                  <span className="flex items-center gap-1.5">
                    <Calendar className="h-3.5 w-3.5 text-brand-400" />
                    {dateDisplay}
                  </span>
                  {leave.imported && <span>{leave.totalDays ?? 'Unknown'} days (reported total)</span>}
                  {leaveId && (
                    <span className="text-slate-500 font-mono text-[11px]">ID: {leaveId}</span>
                  )}
                </div>

                {(discussedWith || approvedBy) && (
                  <dl className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                    {discussedWith && (
                      <div>
                        <dt className="text-[10px] font-bold uppercase tracking-wider text-slate-500">Discussed With</dt>
                        <dd className="text-slate-300 mt-0.5">{discussedWith}</dd>
                      </div>
                    )}
                    {approvedBy && (
                      <div>
                        <dt className="text-[10px] font-bold uppercase tracking-wider text-slate-500">Approved By</dt>
                        <dd className="text-slate-300 mt-0.5">{approvedBy}</dd>
                      </div>
                    )}
                  </dl>
                )}

                <p className="text-xs text-slate-400 leading-relaxed whitespace-pre-wrap bg-dark-950/40 border border-dark-850/40 p-2.5 rounded-lg">
                  {reason || 'No reason provided.'}
                </p>
                {leave.imported && <p className="text-[10px] text-slate-500">Source: {leave.sourceSheet}, row {leave.sourceRow}{leave.updatedByName ? ` · Last edited by ${leave.updatedByName}` : ''}</p>}
              </div>
            )
          })}
        </div>
      )}
      {editingReport && <EditImportedAbsenceModal report={editingReport} onClose={() => setEditingReport(null)} onSaved={onSaved} />}
    </div>
  )
}

export default LeavesTab
