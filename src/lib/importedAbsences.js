import { ABSENCE_TYPES } from './leaves.js'

export const parseAbsenceDate = value => value ? new Date(`${String(value).slice(0, 10)}T12:00:00`) : null
export const canEditImportedAbsence = (report, profile) => Boolean(profile && (
  report.subjectId === profile.id || report.subject_id === profile.id ||
  (profile.role === 'supervisor' && report.user?.role !== 'supervisor') ||
  (profile.role === 'admin' && report.user?.role === 'member')
))
export const importedAbsenceToReport = row => ({
  key: `imported:${row.id}`, id: row.id, imported: true, original: row,
  subjectId: row.subject_id, user: row.users, labId: row.lab_id,
  description: row.description, fromDate: parseAbsenceDate(row.date_from), toDate: parseAbsenceDate(row.date_to),
  dates: Object.keys(row.day_allocations || {}).map(parseAbsenceDate),
  totalDays: row.total_days == null ? null : Number(row.total_days),
  reviewStatus: row.review_status, reviewIssues: row.review_issues || [],
  sourceSheet: row.source_sheet, sourceRow: row.source_row,
  version: row.version, updatedByName: row.updated_by_name, updatedAt: row.updated_at
})

export async function fetchImportedAbsences(client, { labIds = null, subjectId = null } = {}) {
  if (Array.isArray(labIds) && !labIds.length) return []
  let query = client.from('imported_absence_reports').select('*, users(id,name,email,employee_id,role)')
    .order('date_from', { ascending: false, nullsFirst: false }).order('id')
  if (labIds) query = query.in('lab_id', labIds)
  if (subjectId) query = query.eq('subject_id', subjectId)
  const rows = []
  while (true) {
    const { data, error } = await query.range(rows.length, rows.length + 499)
    if (error) {
      if (['42P01', 'PGRST205'].includes(error.code)) return []
      throw error
    }
    rows.push(...(data || []))
    if (!data || data.length < 500) break
  }
  return rows
}

export function getImportedDateLabel(report, options = { year: 'numeric', month: 'short', day: 'numeric' }) {
  const from = report.fromDate?.toLocaleDateString('en-US', options) || 'Start date missing'
  const to = report.toDate?.toLocaleDateString('en-US', options) || 'End date missing'
  return from === to ? from : `${from} - ${to}`
}

export function allocationDates(from, to) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(from || '') || !/^\d{4}-\d{2}-\d{2}$/.test(to || '')) return []
  const start = new Date(`${from}T12:00:00Z`), end = new Date(`${to}T12:00:00Z`)
  if (!Number.isFinite(start.getTime()) || !Number.isFinite(end.getTime()) || end < start || (end - start) / 86400000 > 366) return []
  const dates = []
  for (let date = new Date(start); date <= end; date.setUTCDate(date.getUTCDate() + 1)) dates.push(date.toISOString().slice(0, 10))
  return dates
}

export async function saveImportedAbsence(client, report, fields) {
  const amount = fields.total_days === '' ? null : Number(fields.total_days)
  if (amount != null && (!Number.isFinite(amount) || amount <= 0 || amount % 0.5)) throw new Error('Enter a positive day total in half-day increments.')
  if (!Object.hasOwn(ABSENCE_TYPES, fields.absence_type)) throw new Error('Choose an absence type.')
  const { data, error } = await client.rpc('edit_imported_absence', {
    p_id: report.id, p_expected_version: report.version,
    p_changes: {
      absence_type: fields.absence_type, subtype: fields.subtype || null,
      date_from: fields.date_from || null, date_to: fields.date_to || null,
      total_days: amount, day_basis: fields.day_basis,
      day_allocations: Object.fromEntries(allocationDates(fields.date_from, fields.date_to)
        .filter(date => Object.hasOwn(fields.day_allocations || {}, date)).map(date => [date, fields.day_allocations[date]])),
      reason: fields.reason.trim() || null, applied_in_ultimatix: fields.applied_in_ultimatix || null,
      review_status: fields.review_status, verification_note: fields.verification_note.trim() || null
    }
  })
  if (error) throw error
  return data
}
