import { toExcelDate } from './reports.js'

export const ABSENCE_TYPES = {
  leave: {
    label: 'Leave',
    subtypeLabel: 'Leave Type',
    subtypes: ['Casual Leave', 'Sick Leave', 'Earned Leave']
  },
  'wfo exception': {
    label: 'WFO Exception',
    subtypeLabel: 'WFO Exception Type',
    subtypes: ['WFH - personal flexibility', 'Other WFO exceptions']
  },
  holiday: {
    label: 'Holiday',
    subtypeLabel: 'Holiday Type',
    subtypes: ['Flexi Holidays', 'SWON Holidays']
  }
}

const LEAVE_CONTACTS_BY_BUILD_TEAM = {
  stellar: [
    { id: '124114', name: 'Manjula Menon' },
    { id: '2170725', name: 'Sanitha M.A' },
    { id: '117133', name: 'Hema Vijayam' }
  ],
  stride: [
    { id: '1520802', name: 'Priyanka Tota' },
    { id: '118524', name: 'Veera Mudi Reddy' },
    { id: '117133', name: 'Hema Vijayam' }
  ]
}

export const getLeaveContacts = (buildTeamName = '') => {
  const key = (buildTeamName || '').trim().toLowerCase()
  return Object.hasOwn(LEAVE_CONTACTS_BY_BUILD_TEAM, key) ? LEAVE_CONTACTS_BY_BUILD_TEAM[key] : []
}

export const validateLeaveDetails = ({ type, subtype, leaveId, discussedWith, approvedBy, reason, buildTeamName, appliedInUltimatix }, { reporterRole } = {}) => {
  const config = Object.hasOwn(ABSENCE_TYPES, type) ? ABSENCE_TYPES[type] : null
  if (!config) return 'Please select an absence type.'
  if (!config.subtypes.includes(subtype)) return `Please select a ${config.subtypeLabel.toLowerCase()}.`
  if (type === 'leave' && !leaveId?.trim()) return 'Leave ID is required.'
  if (type === 'wfo exception' && !['yes', 'no'].includes(appliedInUltimatix)) {
    return 'Please select Yes or No for Applied in Ultimatix.'
  }

  const supervisorReport = reporterRole === 'supervisor'
  const requiresApproval = type !== 'holiday' && !supervisorReport
  const contacts = getLeaveContacts(buildTeamName)
  if (requiresApproval && contacts.length === 0) return 'Leave approval contacts have not been configured for this Build Team.'
  if (requiresApproval && !discussedWith) return 'Discussed With is required for leave and WFO exceptions.'
  if (requiresApproval && !approvedBy) return 'Approved By is required for leave and WFO exceptions.'
  if (!supervisorReport && discussedWith && !contacts.some(person => person.id === discussedWith)) {
    return 'Please choose Discussed With from the available names.'
  }
  if (!supervisorReport && approvedBy && !contacts.some(person => person.id === approvedBy)) {
    return 'Please choose Approved By from the available names.'
  }
  if (!reason?.trim()) return 'Reason / Description is required.'
  return null
}

// Extend the existing description metadata so old reports, grouping, exports,
// activity calendars, and leave-day checks keep using the same task records.
export const formatLeaveDescription = (details) => {
  const validationError = validateLeaveDetails(details)
  if (validationError) throw new Error(validationError)
  const contacts = getLeaveContacts(details.buildTeamName)

  const tags = [`[Type: ${details.type.toUpperCase()}]`, `[Subtype: ${details.subtype}]`]
  if (details.type === 'leave') tags.push(`[Leave ID: ${details.leaveId.trim()}]`)
  if (details.type === 'wfo exception') tags.push(`[Applied in Ultimatix: ${details.appliedInUltimatix === 'yes' ? 'Yes' : 'No'}]`)

  for (const [label, contactId] of [['Discussed With', details.discussedWith], ['Approved By', details.approvedBy]]) {
    const contact = contacts.find(person => person.id === contactId)
    if (contact) tags.push(`[${label}: ${contact.name} (${contact.id})]`)
  }

  return `${tags.join(' ')} Reason: ${details.reason.trim()}`
}

export const parseLeaveDescription = (description = '') => {
  const text = description || ''
  const reasonMatch = text.match(/(?:^|\s)Reason:\s*([\s\S]*)$/i)
  const metadata = reasonMatch ? text.slice(0, reasonMatch.index) : text
  const readTag = (label) => metadata.match(new RegExp(`\\[${label}:\\s*([^\\]]+)\\]`, 'i'))?.[1].trim() || null

  return {
    type: readTag('Type') || 'Leave',
    subtype: readTag('Subtype'),
    leaveId: readTag('Leave ID'),
    discussedWith: readTag('Discussed With'),
    approvedBy: readTag('Approved By'),
    appliedInUltimatix: readTag('Applied in Ultimatix'),
    reason: reasonMatch ? reasonMatch[1].trim() : text
  }
}

export const getFinancialYearStart = (date = new Date()) => (
  date.getMonth() >= 3 ? date.getFullYear() : date.getFullYear() - 1
)

export const getLeaveFinancialYears = (reports, currentDate = new Date()) => {
  const currentYear = getFinancialYearStart(currentDate)
  let earliest = currentYear
  let latest = currentYear
  for (const report of reports) {
    for (const date of [...(report.dates || []), report.fromDate, report.toDate]) {
      if (date && !Number.isNaN(date.getTime())) {
        const year = getFinancialYearStart(date)
        earliest = Math.min(earliest, year)
        latest = Math.max(latest, year)
      }
    }
  }
  return Array.from({ length: latest - earliest + 1 }, (_, index) => latest - index)
}

// Financial years run April–March. The exclusive end keeps month/quarter
// boundaries correct without relying on UTC conversions or end-of-day times.
export const getLeavePeriodRange = ({ view, financialYear, quarter, month }) => {
  if (view === 'all') return null
  const year = Number(financialYear)
  if (view === 'quarterly') {
    const startMonth = 3 + (Number(quarter) - 1) * 3
    return { start: new Date(year, startMonth, 1), end: new Date(year, startMonth + 3, 1) }
  }
  const monthIndex = Number(month)
  const calendarYear = year + (monthIndex < 3 ? 1 : 0)
  return { start: new Date(calendarYear, monthIndex, 1), end: new Date(calendarYear, monthIndex + 1, 1) }
}

export const filterLeaveReports = (reports, filters) => {
  const period = getLeavePeriodRange(filters)
  const search = filters.personQuery.trim().toLowerCase()

  return reports.flatMap(report => {
    if (filters.reviewStatus && filters.reviewStatus !== 'all' && (report.reviewStatus || 'recorded') !== filters.reviewStatus) return []
    if (search && ![report.user?.name, report.user?.employee_id].some(value => (
      String(value || '').toLowerCase().includes(search)
    ))) return []

    const details = parseLeaveDescription(report.description)
    if (filters.category !== 'all') {
      if (details.type.toLowerCase().trim() !== filters.category) return []
      if (filters.subtype === 'unspecified' && details.subtype) return []
      if (filters.subtype !== 'all' && filters.subtype !== 'unspecified' && details.subtype !== filters.subtype) return []
    }

    if (!period) return [report]

    // Imported rows retain the spreadsheet's full date range and stated total;
    // do not invent daily allocations for reports still awaiting verification.
    if (report.imported) {
      const from = report.fromDate || report.toDate
      const to = report.toDate || report.fromDate
      return from && to && from < period.end && to >= period.start ? [report] : []
    }

    // Match actual reported days, rather than the span between the first and
    // last date. Identical descriptions can group separate leave ranges.
    const dates = report.dates
      .filter(date => date >= period.start && date < period.end)
      .sort((a, b) => a - b)
    if (dates.length === 0) return []
    return [{ ...report, dates, fromDate: dates[0], toDate: dates[dates.length - 1] }]
  })
}

export const getLeaveReportData = (reports) => {
  const headers = [
    'Member Name', 'Email', 'Employee ID', 'Absence Type',
    'Absence Subtype', 'From Date', 'To Date', 'Leave ID',
    'Discussed With', 'Approved By', 'Reason / Description', 'Reported By', 'Applied in Ultimatix?',
    'Number of Days', 'Verification Status', 'Review Notes', 'Import Source', 'Last Edited By'
  ]
  const rows = reports.map(report => {
    const details = parseLeaveDescription(report.description)
    return [
      report.user?.name || report.user?.email || 'Unknown Member',
      report.user?.email || '',
      report.user?.employee_id || '',
      details.type,
      details.subtype || '',
      toExcelDate(report.fromDate),
      toExcelDate(report.toDate),
      details.leaveId || '',
      details.discussedWith || '',
      details.approvedBy || '',
      details.reason || 'No reason provided.',
      getLeaveReporterLabel(report),
      details.type.toLowerCase() === 'wfo exception' || report.imported ? details.appliedInUltimatix || '' : '',
      report.imported ? report.totalDays : report.dates?.length ?? '',
      report.reviewStatus === 'needs_verification' ? 'Needs verification' : report.reviewStatus || '',
      report.reviewIssues?.join('; ') || '',
      report.imported ? `${report.sourceSheet}, row ${report.sourceRow}` : '',
      report.updatedByName || ''
    ]
  })
  return { headers, rows, columnFormats: { 6: 'dd mmm yyyy', 7: 'dd mmm yyyy' } }
}

export const getLeaveReporterLabel = report => {
  const reporter = report.reportedBy
  if (!reporter?.name || (reporter.id && reporter.id === (report.subjectId || report.user?.id))) return ''
  return `${reporter.name}${reporter.employeeId ? ` (${reporter.employeeId})` : ''}`
}

export const groupLeaveTasks = tasks => {
  const groups = new Map()
  tasks.filter(task => !task.imported_absence_report_id).forEach(task => {
    const legacyKey = `${task.team_id || task.teams?.id || task.leave_lab_id}_${task.description}`
    const key = `${task.created_by}_${task.leave_report_id || legacyKey}_${task.reported_by || ''}`
    if (!groups.has(key)) {
      groups.set(key, {
        key, subjectId: task.created_by, user: task.users,
        description: task.description, dates: [], taskIds: [], reportId: task.leave_report_id || null,
        reportedBy: task.reported_by_name ? {
          id: task.reported_by, name: task.reported_by_name,
          employeeId: task.reported_by_employee_id
        } : null
      })
    }
    groups.get(key).dates.push(new Date(task.created_at))
    groups.get(key).taskIds.push(task.id)
  })
  return [...groups.values()].map(group => {
    group.dates.sort((a, b) => a - b)
    return { ...group, fromDate: group.dates[0], toDate: group.dates[group.dates.length - 1] }
  }).sort((a, b) => b.fromDate - a.fromDate)
}
