import { createHash, randomUUID } from 'node:crypto'

const day = value => value instanceof Date ? value.toISOString().slice(0, 10)
  : typeof value === 'string' && /^\d{4}-\d{2}-\d{2}(?:T|$)/.test(value) && Number.isFinite(new Date(value).getTime()) ? value.slice(0, 10) : null
const blank = value => value == null || String(value).trim() === ''

export function insertAbsenceReportsSql(reports) {
  const payload = Buffer.from(JSON.stringify(reports)).toString('base64')
  return `BEGIN;
    INSERT INTO public.imported_absence_reports(id,subject_id,lab_id,absence_type,subtype,date_from,date_to,total_days,day_basis,reason,applied_in_ultimatix,review_status,review_issues,source_file,source_sheet,source_row,source_digest,source_values,import_key)
    SELECT id,subject_id,lab_id,absence_type,subtype,date_from,date_to,total_days,day_basis,reason,applied_in_ultimatix,review_status,review_issues,source_file,source_sheet,source_row,source_digest,source_values,import_key
    FROM jsonb_to_recordset(convert_from(decode('${payload}','base64'),'utf8')::jsonb)
    AS r(id uuid,subject_id uuid,lab_id uuid,absence_type text,subtype text,date_from date,date_to date,total_days numeric,day_basis text,reason text,applied_in_ultimatix text,review_status text,review_issues text[],source_file text,source_sheet text,source_row integer,source_digest text,source_values jsonb,import_key text)
    ON CONFLICT(import_key) DO NOTHING;
    COMMIT;`
}

export function buildAbsenceImport({ sheets, users, labId, sourceDigest, existingTasks = [] }) {
  const rows = []
  for (const sheet of sheets) {
    if (!['leaves', 'WFOs'].includes(sheet.name)) continue
    for (const item of sheet.rows.slice(1)) {
      const cells = item.cells
      if (cells.every(blank)) continue
      const employeeId = String(cells[0] ?? '').trim()
      const matches = users.filter(user => String(user.employee_id ?? '').trim() === employeeId)
      if (matches.length !== 1 || matches[0].approved_status !== 'approved') throw new Error(`Employee ${employeeId} must match exactly one approved existing account.`)
      const user = matches[0]
      const from = day(cells[2]), to = day(cells[3])
      const countInferred = blank(cells[4]) && from && from === to
      const total = countInferred ? 1 : blank(cells[4]) ? null : Number(cells[4])
      const issues = []
      let basis = 'working'
      if (!from) issues.push('Start date is missing or invalid.')
      if (!to) issues.push('End date is missing or invalid.')
      if (from && to && to < from) issues.push('End date is earlier than start date.')
      if (total == null || !Number.isFinite(total) || total <= 0) issues.push('Day total is missing or invalid.')
      if (from && to && to >= from && Number.isFinite(total)) {
        const calendar = (new Date(to) - new Date(from)) / 86400000 + 1
        let working = 0
        if (calendar <= 367) for (let d = new Date(`${from}T00:00:00Z`); d <= new Date(`${to}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + 1)) if (![0, 6].includes(d.getUTCDay())) working++
        if (calendar > 367) issues.push('Date range exceeds 367 days and needs review.')
        else if (from === to && ![0.5, 1].includes(total)) issues.push('Same start and end date should total 1 day, or an explicit half day.')
        else if (from !== to && total % 1) { basis = 'custom'; issues.push('Identify the half-day dates using a custom daily allocation.') }
        else if (from !== to && total !== working) {
          if (total === calendar) { basis = 'calendar'; issues.push('Confirm this historical total includes weekends (calendar days).') }
          else issues.push('Day total differs from calendar and working-day counts; verify dates, holidays or excluded days.')
        }
      }
      const type = sheet.name === 'leaves' ? 'leave' : 'wfo exception'
      const reason = type === 'wfo exception' && !blank(cells[5]) ? String(cells[5]).trim() : null
      const rawUltimatix = cells[type === 'wfo exception' ? 6 : 5]
      const normalizedUltimatix = String(rawUltimatix ?? '').trim().toLowerCase()
      const ultimatix = ['yes', 'no'].includes(normalizedUltimatix) ? normalizedUltimatix : null
      if (!blank(rawUltimatix) && !ultimatix) issues.push('Ultimatix answer is not a simple Yes or No; check the source value.')
      const overlaps = existingTasks.some(task => !task.imported_absence_report_id && task.created_by === user.id && from &&
        day(task.created_at) >= from && day(task.created_at) <= (to || from) &&
        (task.description?.match(/^\[Type:\s*([^\]]+)\]/i)?.[1]?.trim().toLowerCase() || 'leave') === type)
      if (overlaps) issues.push('This period overlaps an existing TeamTrack absence report; check for duplication.')
      const key = createHash('sha256').update(`${sourceDigest}|${sheet.name}|${item.row}`).digest('hex')
      rows.push({ id: randomUUID(), subject_id: user.id, lab_id: labId, absence_type: type,
        subtype: reason ? /personal\s+flexib(?:ili|li)ty/i.test(reason) ? 'WFH - personal flexibility' : 'Other WFO exceptions' : null,
        date_from: from, date_to: to, total_days: Number.isFinite(total) ? total : null,
        day_basis: basis, reason, applied_in_ultimatix: ultimatix,
        review_status: issues.length ? 'needs_verification' : 'recorded', review_issues: issues,
        source_file: 'Employees_Leaves_WFOs.xlsx', source_sheet: sheet.name, source_row: item.row,
        source_digest: sourceDigest, source_values: { headers: sheet.rows[0].cells, cells, day_count_inferred_from_same_date: Boolean(countInferred) }, import_key: key })
    }
  }
  const seen = new Map()
  for (const row of rows) {
    const key = JSON.stringify([row.subject_id,row.absence_type,row.date_from,row.date_to,row.total_days])
    if (!seen.has(key)) seen.set(key, [])
    seen.get(key).push(row)
  }
  for (const duplicates of seen.values()) if (duplicates.length > 1) {
    for (const row of duplicates) {
      row.review_status = 'needs_verification'
      row.review_issues.push(`Same employee, dates and total appear in ${row.source_sheet} rows ${duplicates.map(item => item.source_row).join(', ')}. Verify whether these are duplicate requests.`)
    }
  }
  return rows
}
