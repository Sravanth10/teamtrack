import React, { useEffect, useState } from 'react'
import { Calendar, Loader, Search, X } from 'lucide-react'
import { supabase } from '../lib/supabaseClient'
import { ABSENCE_TYPES, getLeaveContacts } from '../lib/leaves'
import { toDateKey } from '../lib/utils'
import {
  loadAbsenceReportingLabs, searchAbsenceReportingPeople, submitDashboardAbsence
} from '../lib/absenceReporting'

const nextWorkingDay = () => {
  const date = new Date()
  while ([0, 6].includes(date.getDay())) date.setDate(date.getDate() + 1)
  return toDateKey(date)
}

const ReportAbsenceModal = ({ profile, initialLabId, onClose, onSaved }) => {
  const [labs, setLabs] = useState([])
  const [labsLoading, setLabsLoading] = useState(true)
  const [labId, setLabId] = useState('')
  const [reportFor, setReportFor] = useState('self')
  const [search, setSearch] = useState('')
  const [people, setPeople] = useState([])
  const [peopleLoading, setPeopleLoading] = useState(false)
  const [selectedPerson, setSelectedPerson] = useState(null)
  const [type, setType] = useState('leave')
  const [subtype, setSubtype] = useState('')
  const [leaveId, setLeaveId] = useState('')
  const [appliedInUltimatix, setAppliedInUltimatix] = useState('')
  const [discussedWith, setDiscussedWith] = useState('')
  const [approvedBy, setApprovedBy] = useState('')
  const [dateFrom, setDateFrom] = useState(nextWorkingDay)
  const [dateTo, setDateTo] = useState(nextWorkingDay)
  const [reason, setReason] = useState('')
  const [error, setError] = useState(null)
  const [submitting, setSubmitting] = useState(false)
  const lab = labs.find(item => item.id === labId)
  const contacts = getLeaveContacts(lab?.name)
  const requiresApprovalContacts = profile.role !== 'supervisor'
  const subject = reportFor === 'self' ? profile : selectedPerson
  const inputClass = 'w-full rounded-lg border border-dark-700 bg-dark-950 px-3 py-2.5 text-sm text-white focus:outline-none focus:border-brand-500'
  const labelClass = 'block text-xs font-bold text-slate-400 mb-1.5'

  useEffect(() => {
    let active = true
    loadAbsenceReportingLabs(supabase).then(data => {
      if (!active) return
      setLabs(data)
      setLabId(data.find(item => item.id === initialLabId)?.id || data[0]?.id || '')
    }).catch(err => { if (active) setError(err.message) })
      .finally(() => { if (active) setLabsLoading(false) })
    return () => { active = false }
  }, [initialLabId])

  useEffect(() => {
    let active = true
    setPeople([])
    if (reportFor !== 'behalf' || !labId || !search.trim() || selectedPerson) {
      setPeopleLoading(false)
      return () => { active = false }
    }
    setPeopleLoading(true)
    const timer = setTimeout(() => {
      searchAbsenceReportingPeople(supabase, labId, search).then(data => {
        if (active) setPeople(data)
      }).catch(err => { if (active) setError(err.message) })
        .finally(() => { if (active) setPeopleLoading(false) })
    }, 250)
    return () => { active = false; clearTimeout(timer) }
  }, [reportFor, labId, search, selectedPerson])

  const handleSubmit = async event => {
    event.preventDefault()
    if (submitting) return
    setSubmitting(true)
    setError(null)
    try {
      const reportId = await submitDashboardAbsence(supabase, {
        subjectId: subject?.id, labId, buildTeamName: lab?.name,
        type, subtype, leaveId, appliedInUltimatix, discussedWith, approvedBy, reason, dateFrom, dateTo
      }, { reporterRole: profile.role })
      onClose()
      await onSaved?.({ reportId, labId, subjectId: subject.id })
    } catch (err) {
      setError(err.message)
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <div className="fixed inset-0 bg-dark-950/80 backdrop-blur-sm" onClick={() => !submitting && onClose()} />
      <div role="dialog" aria-modal="true" aria-labelledby="dashboard-absence-title" className="relative z-10 w-full max-w-xl max-h-[90vh] overflow-y-auto rounded-2xl border border-dark-800 bg-dark-900 p-6 shadow-2xl">
        <div className="flex items-center justify-between border-b border-dark-800 pb-3 mb-4">
          <h2 id="dashboard-absence-title" className="flex items-center gap-2 text-lg font-bold text-white"><Calendar className="h-5 w-5 text-brand-400" />Report Leave / WFO</h2>
          <button type="button" aria-label="Close reporting form" disabled={submitting} onClick={onClose} className="p-1 text-slate-400 hover:text-white disabled:opacity-40"><X className="h-5 w-5" /></button>
        </div>
        <form onSubmit={handleSubmit} onChange={() => setError(null)} className="space-y-4">
          {error && <div role="alert" className="rounded-lg border border-rose-500/20 bg-rose-500/10 p-3 text-sm text-rose-400">{error}</div>}
          {labsLoading ? <div className="flex justify-center py-8"><Loader className="h-6 w-6 animate-spin text-brand-400" /></div> : (
            <>
              <div>
                <label htmlFor="dashboard-absence-lab" className={labelClass}>Build Team *</label>
                <select id="dashboard-absence-lab" value={labId} required className={inputClass} onChange={event => {
                  setLabId(event.target.value); setSelectedPerson(null); setSearch(''); setDiscussedWith(''); setApprovedBy('')
                }}>
                  <option value="">Select Build Team</option>
                  {labs.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
                </select>
                {labs.length === 0 && <p className="mt-1.5 text-xs text-amber-400">No Build Teams are available for your account.</p>}
              </div>
              <div>
                <label htmlFor="dashboard-absence-for" className={labelClass}>Report for *</label>
                <select id="dashboard-absence-for" value={reportFor} className={inputClass} onChange={event => {
                  setReportFor(event.target.value); setSelectedPerson(null); setSearch('')
                }}>
                  <option value="self">Myself — {profile.name || profile.email}</option>
                  <option value="behalf">Someone else</option>
                </select>
              </div>
              {reportFor === 'behalf' && (
                <div className="space-y-2">
                  <label htmlFor="dashboard-absence-person" className={labelClass}>Person *</label>
                  {selectedPerson ? (
                    <div className="flex items-center justify-between gap-3 rounded-lg border border-brand-500/20 bg-brand-500/5 p-3 text-sm text-white">
                      <span>{selectedPerson.name || 'Unnamed person'}{selectedPerson.employee_id ? ` (${selectedPerson.employee_id})` : ''}</span>
                      <button type="button" onClick={() => { setSelectedPerson(null); setSearch('') }} className="text-xs font-bold text-brand-400">Change</button>
                    </div>
                  ) : (
                    <>
                      <div className="relative">
                        <Search className="absolute left-3 top-3 h-4 w-4 text-slate-500" />
                        <input id="dashboard-absence-person" type="search" value={search} disabled={!labId} placeholder="Search name or employee ID" className={`${inputClass} pl-9`} onChange={event => setSearch(event.target.value)} autoComplete="off" />
                      </div>
                      {peopleLoading ? <p className="text-xs text-slate-500">Searching…</p> : people.length > 0 ? (
                        <div className="max-h-44 overflow-y-auto rounded-lg border border-dark-700 bg-dark-950">
                          {people.map(person => <button type="button" key={person.id} onClick={() => setSelectedPerson(person)} className="block w-full px-3 py-2 text-left text-sm text-slate-200 hover:bg-dark-800">
                            {person.name || 'Unnamed person'}{person.employee_id ? ` (${person.employee_id})` : ''}
                            <span className="ml-2 text-[10px] text-slate-500">{person.role === 'admin' ? 'Lead Admin' : 'Member'}</span>
                          </button>)}
                        </div>
                      ) : search.trim() && <p className="text-xs text-slate-500">No eligible people found.</p>}
                    </>
                  )}
                  <p className="text-xs text-slate-500">{profile.role === 'supervisor' ? 'You can report for lead admins and members in this Build Team.' : 'You can report for members in your assigned Build Teams.'}</p>
                  <p className="text-xs text-brand-400">Reported by: {profile.name || profile.email}{profile.employee_id ? ` (${profile.employee_id})` : ''}</p>
                </div>
              )}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label htmlFor="dashboard-absence-type" className={labelClass}>Absence Type *</label>
                  <select id="dashboard-absence-type" value={type} className={inputClass} onChange={event => {
                    setType(event.target.value); setSubtype(''); setLeaveId(''); setAppliedInUltimatix('')
                  }}>
                    <option value="leave">Leave</option><option value="wfo exception">WFO Exception</option>
                  </select>
                </div>
                <div>
                  <label htmlFor="dashboard-absence-subtype" className={labelClass}>{ABSENCE_TYPES[type].subtypeLabel} *</label>
                  <select id="dashboard-absence-subtype" required value={subtype} onChange={event => setSubtype(event.target.value)} className={inputClass}>
                    <option value="">Select type</option>{ABSENCE_TYPES[type].subtypes.map(value => <option key={value} value={value}>{value}</option>)}
                  </select>
                </div>
              </div>
              {type === 'leave' && <div>
                <label htmlFor="dashboard-absence-id" className={labelClass}>Leave ID *</label>
                <input id="dashboard-absence-id" required value={leaveId} onChange={event => setLeaveId(event.target.value)} className={inputClass} />
              </div>}
              {type === 'wfo exception' && <div>
                <label htmlFor="dashboard-absence-ultimatix" className={labelClass}>Applied in Ultimatix? *</label>
                <select id="dashboard-absence-ultimatix" required value={appliedInUltimatix} onChange={event => setAppliedInUltimatix(event.target.value)} className={inputClass}>
                  <option value="">Select Yes or No</option><option value="yes">Yes</option><option value="no">No</option>
                </select>
              </div>}
              {requiresApprovalContacts && <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                {[['discussed', 'Discussed With', discussedWith, setDiscussedWith], ['approved', 'Approved By', approvedBy, setApprovedBy]].map(([key, label, value, setter]) => <div key={key}>
                  <label htmlFor={`dashboard-absence-${key}`} className={labelClass}>{label} *</label>
                  <select id={`dashboard-absence-${key}`} required value={value} onChange={event => setter(event.target.value)} className={inputClass}>
                    <option value="">Select a name</option>{contacts.map(person => <option key={person.id} value={person.id}>{person.name} ({person.id})</option>)}
                  </select>
                </div>)}
              </div>}
              {requiresApprovalContacts && labId && contacts.length === 0 && <p className="text-xs text-amber-400">Approval contacts are not configured for this Build Team.</p>}
              <div className="grid grid-cols-2 gap-4">
                <div><label htmlFor="dashboard-absence-from" className={labelClass}>From Date *</label><input id="dashboard-absence-from" type="date" required value={dateFrom} onChange={event => setDateFrom(event.target.value)} className={inputClass} /></div>
                <div><label htmlFor="dashboard-absence-to" className={labelClass}>To Date *</label><input id="dashboard-absence-to" type="date" required min={dateFrom} value={dateTo} onChange={event => setDateTo(event.target.value)} className={inputClass} /></div>
              </div>
              <p className="text-xs text-slate-500">Choose working days for the start and end dates. Weekends within the range are skipped.</p>
              <div><label htmlFor="dashboard-absence-reason" className={labelClass}>Reason / Description *</label><textarea id="dashboard-absence-reason" required value={reason} onChange={event => setReason(event.target.value)} rows={3} className={inputClass} /></div>
            </>
          )}
          <div className="flex justify-end gap-3 pt-2">
            <button type="button" disabled={submitting} onClick={onClose} className="rounded-lg bg-dark-800 px-4 py-2 text-sm font-semibold text-slate-300 disabled:opacity-40">Cancel</button>
            <button type="submit" disabled={submitting || labsLoading || !subject || !labId || (requiresApprovalContacts && contacts.length === 0)} className="flex items-center gap-2 rounded-lg bg-brand-500 px-5 py-2 text-sm font-semibold text-white hover:bg-brand-600 disabled:opacity-40 disabled:cursor-not-allowed">
              {submitting && <Loader className="h-4 w-4 animate-spin" />}{submitting ? 'Submitting…' : 'Submit Report'}
            </button>
          </div>
        </form>
      </div>
    </div>
  )
}

export default ReportAbsenceModal
