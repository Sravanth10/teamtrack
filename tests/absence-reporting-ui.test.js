import assert from 'node:assert/strict'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import { test } from 'node:test'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { transformSync } from 'esbuild'
import * as leaves from '../src/lib/leaves.js'
import * as reporting from '../src/lib/absenceReporting.js'
import * as utils from '../src/lib/utils.js'
import * as reports from '../src/lib/reports.js'
import * as imported from '../src/lib/importedAbsences.js'
import * as engagements from '../src/lib/engagements.js'
import * as buildTeamLogos from '../src/lib/buildTeamLogos.js'

const require = createRequire(import.meta.url)
const lab = { id: 'stellar-lab', name: 'Stellar' }
const stride = { id: 'stride-lab', name: 'Stride' }
let context
const reactMock = {
  ...React,
  useState(initial) {
    const name = context.names[context.index++]
    if (!Object.hasOwn(context.states, name)) context.states[name] = typeof initial === 'function' ? initial() : initial
    return [context.states[name], value => {
      context.states[name] = typeof value === 'function' ? value(context.states[name]) : value
    }]
  },
  useEffect(fn) { context.effects.push(fn) },
  useCallback(fn) { context.callbacks.push(fn); return fn },
  useMemo(fn) { return fn() },
  useRef(value) { return { current: value } }
}

const client = {
  async rpc(name, args) {
    context.calls.push({ name, args })
    if (name === 'get_absence_reporting_labs') return { data: [lab, stride], error: null }
    if (name === 'report_dashboard_absence') return { data: 'saved-report', error: null }
    return { data: [], error: null }
  },
  from(table) {
    let deletion
    const query = {
      select() { return this }, eq(...filter) { deletion?.filters.push(['eq', ...filter]); return this }, in(...filter) { deletion?.filters.push(['in', ...filter]); return this }, is(...filter) { deletion?.filters.push(['is', ...filter]); return this }, order() { return this },
      delete() { deletion = { table, deleting: true, filters: [] }; context.calls.push(deletion); return this },
      single() { return Promise.resolve({ data: context.states.team, error: null }) },
      maybeSingle() { return Promise.resolve({ data: { id: 'membership' }, error: null }) },
      insert(rows) { context.calls.push({ table, rows }); return Promise.resolve({ data: null, error: null }) },
      range(from, to) { return Promise.resolve({ data: (table === 'imported_absence_reports' ? context.importedRows : context.dashboardTasks).slice(from, to + 1), error: null }) },
      then(resolve, reject) {
        if (deletion) return Promise.resolve({ data: context.deletedRows || [{ id: 'day-1' }, { id: 'day-2' }], error: context.deleteError || null }).then(resolve, reject)
        return Promise.resolve({ data: table === 'tasks' ? context.workspaceTasks : [], error: null }).then(resolve, reject)
      }
    }
    return query
  }
}

const load = (path, exportName = 'default') => {
  const source = fs.readFileSync(new URL(path, import.meta.url), 'utf8')
  const names = [...source.matchAll(/const \[([a-zA-Z]\w*),[^\]]+\] = useState/g)].map(match => match[1])
  const module = { exports: {} }
  new Function('require', 'module', 'exports', transformSync(source, { loader: 'jsx', format: 'cjs' }).code)(name => {
    if (name === 'react') return reactMock
    if (name === 'react-router-dom') return {
      useParams: () => ({ teamId: 'workspace', labId: context.labId }),
      useLocation: () => ({ state: context.locationState }), useNavigate: () => () => {}
    }
    if (name.endsWith('/supabaseClient')) return { supabase: client }
    if (name.endsWith('/useAuth')) return { useAuth: () => ({ profile: context.profile, isSupervisor: context.profile.role === 'supervisor', loading: false }) }
    if (name.endsWith('/leaves')) return leaves
    if (name.endsWith('/absenceReporting')) return reporting
    if (name.endsWith('/utils')) return utils
    if (name.endsWith('/reports')) return reports
    if (name.endsWith('/importedAbsences')) return imported
    if (name.endsWith('/engagements')) return engagements
    if (name.endsWith('/buildTeamLogos')) return buildTeamLogos
    if (name.endsWith('/EditImportedAbsenceModal')) return { default: () => null, __esModule: true }
    if (name.startsWith('../components/')) return { default: () => null, __esModule: true }
    if (name.endsWith('.png')) return 'logo.png'
    return require(name)
  }, module, module.exports)
  return { component: module.exports[exportName], names }
}

const modal = load('../src/components/ReportAbsenceModal.jsx')
const admin = load('../src/pages/AdminDashboard.jsx', 'AdminDashboard')
const supervisor = load('../src/pages/SupervisorDashboard.jsx')
const teamSpace = load('../src/pages/TeamSpace.jsx', 'TeamSpace')
const leavesTab = load('../src/components/admin/LeavesTab.jsx', 'LeavesTab')
const editImported = load('../src/components/EditImportedAbsenceModal.jsx')
const calendar = load('../src/components/ActivityCalendar.jsx')

const setup = (view, role = 'supervisor', states = {}) => {
  context = {
    names: view.names, index: 0, effects: [], callbacks: [], calls: [],
    profile: { id: 'reporter', name: 'Reporter Name', employee_id: '124000', email: 'reporter@example.test', role },
    states, dashboardTasks: [], workspaceTasks: [], importedRows: []
  }
}
const render = (view, props = {}) => {
  context.index = 0; context.effects = []; context.callbacks = []
  return view.component(props)
}
const find = (node, predicate) => {
  if (!node || typeof node !== 'object') return null
  if (predicate(node)) return node
  for (const child of React.Children.toArray(node.props?.children)) {
    const result = find(child, predicate)
    if (result) return result
  }
  return null
}
const formState = () => ({
  labs: [lab, stride], labsLoading: false, labId: lab.id, reportFor: 'behalf',
  selectedPerson: { id: 'subject', name: 'Subject Member', employee_id: '444', role: 'member' },
  type: 'leave', subtype: 'Casual Leave', leaveId: 'L-1', discussedWith: '124114', approvedBy: '117133',
  dateFrom: '2026-12-24', dateTo: '2026-12-28', reason: 'Personal reason'
})

const historicalRow = (changes = {}) => ({
  id: 'historical-report', subject_id: 'reporter', lab_id: lab.id,
  users: { id: 'reporter', name: 'Historical Member', employee_id: '444', role: 'member' },
  absence_type: 'leave', subtype: null, description: '[Type: LEAVE] Reason: ',
  date_from: '2026-06-30', date_to: null, total_days: 1.5,
  day_basis: 'custom', day_allocations: {}, review_status: 'needs_verification',
  review_issues: ['End date is missing or invalid.'], source_sheet: 'leaves', source_row: 40, version: 3,
  ...changes
})

test('imported report cards show red review warnings, preserve missing dates, filter by status and open editing', () => {
  for (const role of ['admin', 'supervisor']) {
    setup(leavesTab, role)
    const report = imported.importedAbsenceToReport(historicalRow())
    const props = { groupedLeaves: [report], leavesLoading: false, profile: context.profile }
    let tree = render(leavesTab, props)
    const html = renderToStaticMarkup(tree)
    assert(html.includes('border-rose-500/60'))
    assert(html.includes('End date missing'))
    assert(html.includes('1.5 days (reported total)'))
    assert(html.includes('End date is missing or invalid.'))
    find(tree, node => node.type === 'button' && React.Children.toArray(node.props.children).includes('Edit report')).props.onClick()
    assert.equal(context.states.editingReport.id, report.id)
    find(tree, node => node.props?.id === 'leaves-verification').props.onChange({ target: { value: 'verified' } })
    tree = render(leavesTab, props)
    assert(renderToStaticMarkup(tree).includes('No matching reports'))
  }
})

test('staff leave cards offer full-report deletion with confirmation, refresh and failure feedback; members have no icon', async () => {
  const native = leaves.groupLeaveTasks([
    { id: 'day-1', created_by: 'subject', leave_report_id: 'native', created_at: '2026-12-31T12:00:00Z', description: '[Type: LEAVE] Reason: Personal', users: { id: 'subject', name: 'Member', role: 'member' } },
    { id: 'day-2', created_by: 'subject', leave_report_id: 'native', created_at: '2027-01-01T12:00:00Z', description: '[Type: LEAVE] Reason: Personal', users: { id: 'subject', name: 'Member', role: 'member' } }
  ])[0]
  const originalWindow = globalThis.window
  try {
    for (const role of ['supervisor', 'admin', 'member']) {
      setup(leavesTab, role)
      let refreshed = 0, confirmation = ''
      globalThis.window = { confirm: message => { confirmation = message; return false } }
      const props = { groupedLeaves: [native], leavesLoading: false, profile: context.profile, onSaved() { refreshed++ } }
      let tree = render(leavesTab, props)
      const icon = find(tree, node => String(node.props?.['aria-label']).startsWith('Delete absence report'))
      assert.equal(Boolean(icon), role !== 'member')
      if (!icon) continue
      await icon.props.onClick()
      assert.equal(context.calls.length, 0); assert.equal(refreshed, 0)
      assert(confirmation.includes('entire report'))
      globalThis.window.confirm = () => true
      await icon.props.onClick()
      assert.equal(refreshed, 1)
      assert(context.calls[0].filters.some(filter => filter[0] === 'eq' && filter[1] === 'leave_report_id' && filter[2] === 'native'))
      context.deleteError = { message: 'Permission denied' }
      await icon.props.onClick()
      tree = render(leavesTab, props)
      assert(renderToStaticMarkup(tree).includes('Permission denied'))
      assert.equal(context.states.deletingReport, null)
      assert.equal(refreshed, 1)
    }
  } finally { if (originalWindow === undefined) delete globalThis.window; else globalThis.window = originalWindow }
})

test('members can open their imported report editor and half days do not block task entry', () => {
  setup(teamSpace, 'member', {
    team: { id: 'workspace', name: 'Workspace', is_active: true, category: 'general', labs: lab },
    loading: false, importedReports: [historicalRow()],
    tasks: [
      { id: 'half-day', title: 'Leave', created_by: 'reporter', created_at: new Date().toISOString(), absence_day_fraction: 0.5, imported_absence_report_id: 'historical-report' },
      { id: 'own-native', title: 'Leave', created_by: 'reporter', created_at: '2020-06-30T12:00:00Z', leave_report_id: 'own-report', description: '[Type: LEAVE] Reason: Own report entered by lead admin', reported_by: 'manager', reported_by_name: 'Lead Admin' },
      { id: 'peer-native', title: 'Leave', created_by: 'peer', created_at: '2020-06-30T12:00:00Z', leave_report_id: 'peer-report', description: '[Type: LEAVE] Reason: Another member report' }
    ]
  })
  let tree = render(teamSpace)
  let html = renderToStaticMarkup(tree)
  assert(html.includes('End date missing'))
  assert(html.includes('Needs verification'))
  assert(!html.includes('You are marked as On Leave today'))
  assert(html.includes('Another member report'))
  find(tree, node => node.type === 'button' && React.Children.toArray(node.props.children).includes('My leaves')).props.onClick()
  tree = render(teamSpace)
  html = renderToStaticMarkup(tree)
  assert(!html.includes('Another member report'))
  assert(html.includes('Own report entered by lead admin'))
  assert(html.includes('Needs verification'))
  assert.equal(find(tree, node => node.type === 'button' && React.Children.toArray(node.props.children).includes('My leaves')).props['aria-pressed'], true)
  find(tree, node => node.type === 'button' && React.Children.toArray(node.props.children).includes('All leaves')).props.onClick()
  tree = render(teamSpace)
  assert(renderToStaticMarkup(tree).includes('Another member report'))
  find(tree, node => node.type === 'button' && node.props.children === 'Edit report').props.onClick()
  assert.equal(context.states.editingImportedReport.id, 'historical-report')
})

test('historical edit form submits corrected dates, exact half-day allocations and optimistic version', async () => {
  setup(editImported, 'member', { fields: {
    ...historicalRow(), subtype: '', date_to: '2026-07-01', review_status: 'verified',
    day_allocations: { '2026-06-30': 0.5, '2026-07-01': 1, '2026-07-02': 1 },
    reason: '', applied_in_ultimatix: '', verification_note: 'Checked against original request'
  } })
  let closed = false, refreshed = false
  const tree = render(editImported, { report: imported.importedAbsenceToReport(historicalRow()), onClose() { closed = true }, onSaved() { refreshed = true } })
  const html = renderToStaticMarkup(tree)
  assert(html.includes('Custom daily allocation'))
  assert(html.includes('Allocated total: 1.5 days'))
  await find(tree, node => node.type === 'form').props.onSubmit({ preventDefault() {} })
  const saved = context.calls.find(call => call.name === 'edit_imported_absence')
  assert(saved, context.states.error)
  assert.equal(saved.args.p_expected_version, 3)
  assert.deepEqual(saved.args.p_changes.day_allocations, { '2026-06-30': 0.5, '2026-07-01': 1 })
  assert.equal(saved.args.p_changes.review_status, 'verified')
  assert(closed && refreshed)
})

test('activity calendar shows imported history before registration and counts explicit half days correctly', () => {
  setup(calendar, 'member', { viewDate: new Date(2020, 5, 1), leaveDays: new Map([['2020-06-30', 0.5]]) })
  context.profile.created_at = '2026-12-22T00:00:00Z'
  const html = renderToStaticMarkup(render(calendar, { isOpen: true, onClose() {} }))
  assert(html.includes('Jun 30: leave'))
  assert(html.includes('Leave (0.5)'))
})

test('both main dashboards expose reporting without entering a workspace', () => {
  for (const [view, role] of [[admin, 'admin'], [admin, 'supervisor'], [supervisor, 'supervisor']]) {
    setup(view, role, { loading: false })
    const html = renderToStaticMarkup(render(view))
    assert(html.includes('Report Leave / WFO'))
    assert(!html.includes('Track Pad'))
  }
})

test('only engagement spaces expose Board view and Assignments, and Board task labels use Time bound tasks', () => {
  for (const category of ['general', 'paid', 'prototype', 'staff', 'assignment', 'gtm (cos)']) {
    setup(teamSpace, 'member', { team: { id: 'workspace', name: 'Workspace', lab_id: lab.id, is_active: true, category, labs: lab }, loading: false, isCreateModalOpen: true })
    let tree = render(teamSpace)
    let html = renderToStaticMarkup(tree)
    assert(html.includes('Time bound tasks'))
    const switcher = find(tree, node => node.props?.['aria-label'] === 'Team space view')
    assert.equal(Boolean(switcher), category !== 'general')
    if (switcher) {
      find(switcher, node => node.type === 'button' && React.Children.toArray(node.props.children).includes('Assignments')).props.onClick()
      context.states.isCreateModalOpen = false
      tree = render(teamSpace)
      assert.equal(context.states.spaceView, 'assignments')
      assert.equal(find(tree, node => node.type === 'button' && React.Children.toArray(node.props.children).includes('Add Task')), null)
    }
  }
})

test('reporting form keeps Build Team contacts and resets selections when the Build Team changes', () => {
  setup(modal, 'admin', formState())
  const props = { profile: context.profile, onClose() {} }
  let tree = render(modal, props)
  let html = renderToStaticMarkup(tree)
  assert(html.includes('Reported by: Reporter Name (124000)'))
  assert(html.includes('Subject Member (444)'))
  assert(html.includes('Manjula Menon (124114)'))
  assert(!html.includes('Priyanka Tota'))
  assert(!html.includes('Holiday'))
  assert(!html.includes('Team Space'))
  find(tree, node => node.props?.id === 'dashboard-absence-lab').props.onChange({ target: { value: stride.id } })
  assert.equal(context.states.selectedPerson, null)
  assert.equal(context.states.discussedWith, '')
  assert.equal(context.states.approvedBy, '')
  tree = render(modal, props); html = renderToStaticMarkup(tree)
  assert(html.includes('Priyanka Tota (1520802)'))
  assert(html.includes('Veera Mudi Reddy (118524)'))
  assert(!html.includes('Manjula Menon'))
})

test('supervisors report for themselves or others without approval-contact fields', async () => {
  for (const reportFor of ['self', 'behalf']) {
    for (const type of ['leave', 'wfo exception']) {
      setup(modal, 'supervisor', { ...formState(), reportFor, type,
        subtype: type === 'leave' ? 'Casual Leave' : 'Other WFO exceptions',
        appliedInUltimatix: type === 'wfo exception' ? 'no' : '', discussedWith: '', approvedBy: '' })
      const tree = render(modal, { profile: context.profile, onClose() {} })
      const html = renderToStaticMarkup(tree)
      assert(!html.includes('Discussed With'))
      assert(!html.includes('Approved By'))
      assert.equal(find(tree, node => node.type === 'button' && node.props.type === 'submit').props.disabled, false)
      await find(tree, node => node.type === 'form').props.onSubmit({ preventDefault() {} })
      const saved = context.calls.find(call => call.name === 'report_dashboard_absence')
      assert(saved, context.states.error)
      assert.equal(saved.args.p_discussed_with, '')
      assert.equal(saved.args.p_approved_by, '')
    }
  }
})

test('lead admins retain mandatory Discussed With and Approved By fields', async () => {
  setup(modal, 'admin', { ...formState(), discussedWith: '', approvedBy: '' })
  const tree = render(modal, { profile: context.profile, onClose() {} })
  assert.equal(find(tree, node => node.props?.id === 'dashboard-absence-discussed').props.required, true)
  assert.equal(find(tree, node => node.props?.id === 'dashboard-absence-approved').props.required, true)
  await find(tree, node => node.type === 'form').props.onSubmit({ preventDefault() {} })
  assert.match(context.states.error, /Discussed With is required/)
  assert.equal(context.calls.length, 0)
})

test('on-behalf and self submissions send the correct subject and rely on server audit identity', async () => {
  for (const role of ['admin', 'supervisor']) {
    for (const mode of ['self', 'behalf']) {
      setup(modal, role, { ...formState(), reportFor: mode })
      let closed = false, saved
      const tree = render(modal, { profile: context.profile, onClose() { closed = true }, onSaved(value) { saved = value } })
      await find(tree, node => node.type === 'form').props.onSubmit({ preventDefault() {} })
      const submission = context.calls.find(call => call.name === 'report_dashboard_absence')
      assert(submission)
      assert.equal(submission.args.p_subject_id, mode === 'self' ? 'reporter' : 'subject')
      assert(!Object.hasOwn(submission.args, 'reported_by'))
      assert.equal(closed, true); assert.equal(saved.reportId, 'saved-report')
    }
  }
})

test('invalid on-behalf submission is disabled and does not call the write RPC', async () => {
  setup(modal, 'admin', { ...formState(), selectedPerson: null })
  const tree = render(modal, { profile: context.profile, onClose() {} })
  const submit = find(tree, node => node.type === 'button' && node.props.type === 'submit')
  assert.equal(submit.props.disabled, true)
  await find(tree, node => node.type === 'form').props.onSubmit({ preventDefault() {} })
  assert(context.states.error.includes('person'))
  assert.equal(context.calls.length, 0)
})

test('member form stays self-only and dashboard absences still lock their leave-day task controls', async () => {
  setup(teamSpace, 'member', {
    team: { id: 'workspace', name: 'Workspace', is_active: true, category: 'general', labs: lab },
    loading: false, isLeaveModalOpen: true, leaveSubtype: 'Casual Leave'
  })
  context.workspaceTasks = [{ id: 'normal-task', title: 'Task', status: 'To Do', created_by: 'reporter' }]
  context.dashboardTasks = [{
    id: 'absence', title: 'Leave', status: 'Blocked', description: '[Type: LEAVE] Reason: Today',
    created_by: 'reporter', reported_by: 'manager', reported_by_name: 'Lead Admin',
    reported_by_employee_id: '99', created_at: new Date().toISOString(), leave_report_id: 'report'
  }]
  let tree = render(teamSpace)
  await context.callbacks[0]()
  assert.equal(context.states.tasks.length, 2)
  tree = render(teamSpace)
  const html = renderToStaticMarkup(tree)
  assert(html.includes('Reported by: Lead Admin (99)'))
  assert(html.includes('You are marked as On Leave today'))
  assert(html.includes('id="absence-type"'))
  assert(html.includes('Holiday'))
  assert(!html.includes('dashboard-absence-for'))
  const addTask = find(tree, node => node.type === 'button' && React.Children.toArray(node.props.children).some(child => child === 'Add Task'))
  assert.equal(addTask.props.disabled, true)
})

test('Ultimatix dropdown is WFO-only for members, lead admins, and supervisors', () => {
  for (const [view, role, stateKey, subtypeKey, fieldId, typeId] of [
    [modal, 'admin', 'type', 'subtype', 'dashboard-absence-ultimatix', 'dashboard-absence-type'],
    [modal, 'supervisor', 'type', 'subtype', 'dashboard-absence-ultimatix', 'dashboard-absence-type'],
    [teamSpace, 'member', 'leaveType', 'leaveSubtype', 'leave-ultimatix', 'absence-type']
  ]) {
    const base = view === modal ? formState() : {
      team: { id: 'workspace', name: 'Workspace', is_active: true, category: 'general', labs: lab },
      loading: false, isLeaveModalOpen: true
    }
    for (const subtype of leaves.ABSENCE_TYPES['wfo exception'].subtypes) {
      setup(view, role, { ...base, [stateKey]: 'wfo exception', [subtypeKey]: subtype })
      const props = view === modal ? { profile: context.profile, onClose() {} } : {}
      const tree = render(view, props)
      const dropdown = find(tree, node => node.props?.id === fieldId)
      assert(dropdown); assert.equal(dropdown.props.required, true)
      const options = React.Children.toArray(dropdown.props.children).map(option => option.props.value)
      assert.deepEqual(options, ['', 'yes', 'no'])
      dropdown.props.onChange({ target: { value: 'no' } })
      find(tree, node => node.props?.id === typeId).props.onChange({ target: { value: 'leave' } })
      assert.equal(context.states[view === modal ? 'appliedInUltimatix' : 'leaveAppliedInUltimatix'], '')
      assert(!find(render(view, props), node => node.props?.id === fieldId))
    }
  }
})

test('dashboard WFO submits both Yes and No explicitly', async () => {
  for (const appliedInUltimatix of ['yes', 'no']) {
    setup(modal, 'admin', { ...formState(), type: 'wfo exception', subtype: 'Other WFO exceptions', appliedInUltimatix })
    const tree = render(modal, { profile: context.profile, onClose() {} })
    await find(tree, node => node.type === 'form').props.onSubmit({ preventDefault() {} })
    const submission = context.calls.find(call => call.name === 'report_dashboard_absence')
    assert.equal(submission.args.p_applied_in_ultimatix, appliedInUltimatix)
  }
})

test('member multi-day submission shares one report UUID so it can produce one email', async () => {
  setup(teamSpace, 'member', {
    team: { id: 'workspace', name: 'Workspace', is_active: true, category: 'general', labs: lab },
    loading: false, isLeaveModalOpen: true, leaveType: 'leave', leaveSubtype: 'Casual Leave',
    leaveId: 'L-500', leaveReason: 'Appointment', leaveDiscussedWith: '124114', leaveApprovedBy: '117133',
    leaveStartDate: '2027-01-04', leaveEndDate: '2027-01-06'
  })
  const tree = render(teamSpace)
  await find(tree, node => node.type === 'form').props.onSubmit({ preventDefault() {} })
  const submission = context.calls.find(call => call.table === 'tasks' && call.rows)
  assert(submission, context.states.leaveError)
  assert.equal(submission.rows.length, 3)
  assert.equal(new Set(submission.rows.map(row => row.leave_report_id)).size, 1)
  assert.match(submission.rows[0].leave_report_id, /^[0-9a-f-]{36}$/)
  assert(submission.rows.every(row => row.created_by === 'reporter' && row.team_id === 'workspace'))
})

test('member date-picker navigation never alerts or resets dates; invalid dates are rejected inline on submission', async () => {
  setup(teamSpace, 'member', {
    team: { id: 'workspace', name: 'Workspace', is_active: true, category: 'general', labs: lab },
    loading: false, isLeaveModalOpen: true, leaveType: 'leave', leaveSubtype: 'Casual Leave',
    leaveId: 'L-501', leaveReason: 'Appointment', leaveDiscussedWith: '124114', leaveApprovedBy: '117133',
    leaveStartDate: '2027-01-04', leaveEndDate: '2027-01-06'
  })
  const oldAlert = globalThis.alert
  let alerts = 0
  globalThis.alert = () => { alerts++ }
  try {
    for (const [fieldId, stateKey] of [['leave-from-date', 'leaveStartDate'], ['leave-to-date', 'leaveEndDate']]) {
      for (const value of ['2027-01-02', '2027-01-03', '', '2027-02-01']) {
        const tree = render(teamSpace)
        find(tree, node => node.props?.id === fieldId).props.onChange({ target: { value } })
        assert.equal(context.states[stateKey], value)
        assert.equal(context.states.leaveError, null)
        assert.equal(alerts, 0)
        assert.equal(context.calls.length, 0)
      }
    }
    for (const [from, to, message] of [
      ['2027-01-02', '2027-01-04', /working days/],
      ['2027-01-01', '2027-01-03', /working days/],
      ['', '2027-01-04', /valid From and To dates/],
      ['2027-01-05', '2027-01-04', /cannot be earlier/]
    ]) {
      context.states.leaveStartDate = from; context.states.leaveEndDate = to
      let tree = render(teamSpace)
      await find(tree, node => node.type === 'form').props.onSubmit({ preventDefault() {} })
      assert.match(context.states.leaveError, message)
      tree = render(teamSpace)
      assert(find(tree, node => node.props?.role === 'alert'))
      assert.equal(context.calls.length, 0)
      assert.equal(alerts, 0)
    }
    let tree = render(teamSpace)
    find(tree, node => node.props?.id === 'leave-from-date').props.onChange({ target: { value: '2027-01-01' } })
    find(tree, node => node.props?.id === 'leave-to-date').props.onChange({ target: { value: '2027-01-04' } })
    tree = render(teamSpace)
    await find(tree, node => node.type === 'form').props.onSubmit({ preventDefault() {} })
    const inserted = context.calls.find(call => call.table === 'tasks' && call.rows)
    assert(inserted, context.states.leaveError)
    assert.equal(inserted.rows.length, 2, 'Friday and Monday, skipping the weekend')
    assert.equal(alerts, 0)
    await new Promise(resolve => setImmediate(resolve))
  } finally { if (oldAlert === undefined) delete globalThis.alert; else globalThis.alert = oldAlert }
})
