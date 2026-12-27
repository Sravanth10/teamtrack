import React, { useState } from 'react'
import { X, Loader, AlertTriangle } from 'lucide-react'
import { supabase } from '../lib/supabaseClient'
import { ABSENCE_TYPES } from '../lib/leaves'
import { allocationDates, saveImportedAbsence } from '../lib/importedAbsences'

export default function EditImportedAbsenceModal({ report, onClose, onSaved }) {
  const row = report.original
  const [fields, setFields] = useState(() => ({
    absence_type: row.absence_type, subtype: row.subtype || '',
    date_from: row.date_from || '', date_to: row.date_to || '', total_days: row.total_days ?? '',
    day_basis: row.day_basis, day_allocations: row.day_allocations || {},
    reason: row.reason || '', applied_in_ultimatix: row.applied_in_ultimatix || '',
    review_status: row.review_status, verification_note: row.verification_note || ''
  }))
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState(null)
  const update = (key, value) => setFields(previous => ({ ...previous, [key]: value }))
  const dates = allocationDates(fields.date_from, fields.date_to)
  const input = 'mt-1 w-full rounded-lg border border-dark-700 bg-dark-950 px-3 py-2 text-sm text-white'
  const submit = async event => {
    event.preventDefault(); setSaving(true); setError(null)
    try {
      await saveImportedAbsence(supabase, report, fields)
      await onSaved?.()
      onClose()
    } catch (err) { setError(err.message) } finally { setSaving(false) }
  }
  return <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4">
    <section role="dialog" aria-modal="true" aria-labelledby="edit-imported-absence-title" className="max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-2xl border border-dark-700 bg-dark-900 p-6 text-slate-200 shadow-2xl">
      <div className="flex items-start justify-between gap-4">
        <div><h2 id="edit-imported-absence-title" className="text-lg font-bold text-white">Edit imported leave / WFO report</h2>
          <p className="mt-1 text-sm">{report.user?.name} {report.user?.employee_id && `(${report.user.employee_id})`}</p>
          <p className="mt-1 text-xs text-slate-500">Imported from {row.source_sheet}, row {row.source_row}. Original spreadsheet values are retained.</p></div>
        <button type="button" aria-label="Close edit report" disabled={saving} onClick={onClose}><X className="h-5 w-5" /></button>
      </div>
      {report.reviewIssues.length > 0 && <div className="mt-4 rounded-xl border border-rose-500/40 bg-review-surface p-3 text-sm text-review-text">
        <p className="mb-1 flex items-center gap-2 font-semibold"><AlertTriangle className="h-4 w-4" />Needs verification</p>
        <ul className="list-disc space-y-1 pl-5">{report.reviewIssues.map(issue => <li key={issue}>{issue}</li>)}</ul>
      </div>}
      {row.source_values?.headers && <details className="mt-4 rounded-xl border border-dark-700 p-3 text-xs text-slate-400">
        <summary className="cursor-pointer font-semibold">Original spreadsheet values</summary>
        <dl className="mt-3 space-y-2">{row.source_values.headers.map((header, index) => <div key={`${header}-${index}`}><dt className="font-semibold text-slate-300">{header}</dt><dd className="mt-0.5 whitespace-pre-wrap break-words">{String(row.source_values.cells?.[index] ?? 'Not supplied')}</dd></div>)}</dl>
      </details>}
      <form onSubmit={submit} className="mt-5 space-y-4">
        {error && <p role="alert" className="rounded-lg bg-rose-500/10 p-3 text-sm text-rose-300">{error}</p>}
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <label className="text-sm">Absence type<select className={input} value={fields.absence_type} onChange={event => setFields(previous => ({ ...previous, absence_type: event.target.value, subtype: '' }))}>{Object.entries(ABSENCE_TYPES).map(([key, item]) => <option key={key} value={key}>{item.label}</option>)}</select></label>
          <label className="text-sm">Category<select className={input} value={fields.subtype} onChange={event => update('subtype', event.target.value)}><option value="">Not specified (historical)</option>{ABSENCE_TYPES[fields.absence_type].subtypes.map(item => <option key={item}>{item}</option>)}</select></label>
          <label className="text-sm">From date<input className={input} type="date" value={fields.date_from} onChange={event => update('date_from', event.target.value)} /></label>
          <label className="text-sm">To date<input className={input} type="date" value={fields.date_to} onChange={event => update('date_to', event.target.value)} /></label>
          <label className="text-sm">Number of days<input className={input} type="number" min="0.5" step="0.5" value={fields.total_days} onChange={event => update('total_days', event.target.value)} /></label>
          <label className="text-sm">Day-count basis<select className={input} value={fields.day_basis} onChange={event => update('day_basis', event.target.value)}><option value="working">Working days (Mon-Fri)</option><option value="calendar">Calendar days (including weekends)</option><option value="custom">Custom daily allocation</option></select></label>
        </div>
        {fields.day_basis === 'custom' && <div className="rounded-xl border border-dark-700 p-3">
          <p className="mb-3 text-xs text-slate-400">Use 0 for holidays/excluded days, 0.5 for a half day, and 1 for a full day. The sum must match the total.</p>
          <div className="mb-3 flex flex-wrap gap-2">{[['Working days', 'working'], ['All days', 'calendar'], ['Clear', 'clear']].map(([label, basis]) => <button key={basis} type="button" className="rounded bg-dark-800 px-2 py-1 text-xs" onClick={() => update('day_allocations', Object.fromEntries(dates.map(date => [date, basis === 'clear' ? 0 : basis === 'calendar' || ![0, 6].includes(new Date(`${date}T12:00:00Z`).getUTCDay()) ? 1 : 0])))}>{label}</button>)}</div>
          {dates.length ? <div className="grid max-h-52 grid-cols-2 gap-2 overflow-y-auto sm:grid-cols-3">{dates.map(date => <label key={date} className="text-xs">{date}<select aria-label={`Allocation ${date}`} className={input} value={fields.day_allocations[date] ?? 0} onChange={event => setFields(previous => ({ ...previous, day_allocations: { ...previous.day_allocations, [date]: Number(event.target.value) } }))}><option value={0}>0 - excluded</option><option value={0.5}>0.5 - half day</option><option value={1}>1 - full day</option></select></label>)}</div> : <p className="text-sm text-amber-400">Enter valid dates spanning no more than 367 days.</p>}
          <p className="mt-3 text-sm">Allocated total: {dates.reduce((sum, date) => sum + Number(fields.day_allocations[date] || 0), 0)} days</p>
        </div>}
        <label className="block text-sm">Applied in Ultimatix?<select className={input} value={fields.applied_in_ultimatix} onChange={event => update('applied_in_ultimatix', event.target.value)}><option value="">Unknown / not supplied</option><option value="yes">Yes</option><option value="no">No</option></select></label>
        <label className="block text-sm">Reason / Description<textarea className={input} rows={3} value={fields.reason} onChange={event => update('reason', event.target.value)} /></label>
        <label className="block text-sm">Verification status<select className={input} value={fields.review_status} onChange={event => update('review_status', event.target.value)}><option value="needs_verification">Needs verification</option><option value="recorded">Recorded</option><option value="verified">Verified</option><option value="cancelled">Cancelled / duplicate - excluded from calendar</option></select></label>
        <label className="block text-sm">Verification note<textarea className={input} rows={2} required={['verified', 'cancelled'].includes(fields.review_status)} placeholder="Explain the correction, exclusions, or duplicate decision" value={fields.verification_note} onChange={event => update('verification_note', event.target.value)} /></label>
        <p className="text-xs text-slate-500">Reports marked Needs verification remain highlighted and do not create assumed calendar days. Dates and daily totals must agree before a report is recorded or verified.</p>
        <div className="flex justify-end gap-3"><button type="button" disabled={saving} onClick={onClose} className="rounded-lg bg-dark-800 px-4 py-2 text-sm">Cancel</button><button type="submit" disabled={saving} className="flex items-center gap-2 rounded-lg bg-brand-500 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50">{saving && <Loader className="h-4 w-4 animate-spin" />}Save changes</button></div>
      </form>
    </section>
  </div>
}
