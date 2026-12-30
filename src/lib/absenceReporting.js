import { validateLeaveDetails } from './leaves.js'

export const canDeleteLeaveReport = (report, profile) => {
  if (!profile || report.imported || !['supervisor', 'admin'].includes(profile.role)) return false
  const subjectId = report.subjectId || report.user?.id
  if (subjectId === profile.id) return true
  return profile.role === 'supervisor' ? ['admin', 'member'].includes(report.user?.role) : report.user?.role === 'member'
}

export async function deleteLeaveReport(client, report) {
  if (report.imported) throw new Error('Imported reports cannot be deleted with this action.')
  const ids = [...new Set((report.taskIds || []).filter(Boolean))]
  if (!ids.length || !report.subjectId) throw new Error('Refresh the leave list before deleting this report.')
  let query = client.from('tasks').delete().eq('title', 'Leave').eq('created_by', report.subjectId).is('imported_absence_report_id', null)
  // Modern reports share one ID across all days. Legacy cards retain the exact
  // task IDs of their full, unfiltered group. Existing DELETE RLS remains authoritative.
  query = report.reportId ? query.eq('leave_report_id', report.reportId) : query.in('id', ids)
  const { data, error } = await query.select('id')
  if (error) throw error
  if (!data?.length) throw new Error('This report no longer exists or you do not have permission to delete it. Refresh the list.')
  return data.length
}

export const validateAbsenceRange = (from, to) => {
  const parseDate = value => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value || '')) return null
    const [year, month, day] = value.split('-').map(Number)
    const date = new Date(year, month - 1, day)
    return date.getFullYear() === year && date.getMonth() === month - 1 && date.getDate() === day ? date : null
  }
  const start = parseDate(from)
  const end = parseDate(to)
  if (!start || !end) return 'Please select valid From and To dates.'
  if (end < start) return 'To Date cannot be earlier than From Date.'
  if ([start.getDay(), end.getDay()].some(day => day === 0 || day === 6)) {
    return 'From and To dates must be working days (Monday–Friday).'
  }
  return null
}

export const loadAbsenceReportingLabs = async client => {
  const { data, error } = await client.rpc('get_absence_reporting_labs')
  if (error) {
    if (error.code === 'PGRST202' || error.code === '42883') {
      throw new Error('Dashboard leave reporting is not available yet. Please contact your administrator.')
    }
    throw error
  }
  return data || []
}

export const searchAbsenceReportingPeople = async (client, labId, query) => {
  const { data, error } = await client.rpc('search_absence_reporting_people', {
    p_lab_id: labId, p_query: query.trim()
  })
  if (error) throw error
  return data || []
}

export const submitDashboardAbsence = async (client, details, { reporterRole } = {}) => {
  if (!details.subjectId || !details.labId) throw new Error('Select a Build Team and the person whose absence is being reported.')
  if (!['leave', 'wfo exception'].includes(details.type)) throw new Error('Select Leave or WFO Exception.')
  const error = validateLeaveDetails(details, { reporterRole }) || validateAbsenceRange(details.dateFrom, details.dateTo)
  if (error) throw new Error(error)
  const { data, error: reportError } = await client.rpc('report_dashboard_absence', {
    p_subject_id: details.subjectId,
    p_lab_id: details.labId,
    p_type: details.type,
    p_subtype: details.subtype,
    p_leave_id: details.leaveId?.trim() || '',
    p_discussed_with: reporterRole === 'supervisor' ? '' : details.discussedWith,
    p_approved_by: reporterRole === 'supervisor' ? '' : details.approvedBy,
    p_reason: details.reason.trim(),
    p_date_from: details.dateFrom,
    p_date_to: details.dateTo,
    ...(details.type === 'wfo exception' ? { p_applied_in_ultimatix: details.appliedInUltimatix } : {})
  })
  if (reportError) throw reportError
  return data
}

// Dashboard absences have no workspace. The original member form continues to
// write workspace leave tasks, which are loaded through the existing queries.
export const fetchDashboardAbsences = async (client, { labIds = null, subjectId = null } = {}) => {
  if (Array.isArray(labIds) && labIds.length === 0) return []
  let query = client.from('tasks')
    .select('*, users ( id, name, email, employee_id, role )')
    .eq('title', 'Leave').is('team_id', null)
    .order('created_at', { ascending: false }).order('id', { ascending: false })
  if (labIds) query = query.in('leave_lab_id', labIds)
  if (subjectId) query = query.eq('created_by', subjectId)
  const reports = []
  while (true) {
    const { data, error } = await query.range(reports.length, reports.length + 499)
    if (error) {
      // Existing leave views remain usable before the additive migration is run.
      if (error.code === '42703' && error.message?.includes('leave_lab_id')) return []
      throw error
    }
    if (!data?.length) break
    reports.push(...data)
  }
  return reports
}
