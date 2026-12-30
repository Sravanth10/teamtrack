import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { after, before, test } from 'node:test'
import { PGlite } from '@electric-sql/pglite'
import { formatLeaveDescription, getLeaveContacts, getLeaveReporterLabel, getLeaveReportData, groupLeaveTasks, filterLeaveReports, parseLeaveDescription, validateLeaveDetails } from '../src/lib/leaves.js'
import { canDeleteLeaveReport, deleteLeaveReport, fetchDashboardAbsences, submitDashboardAbsence, validateAbsenceRange } from '../src/lib/absenceReporting.js'

const id = value => `00000000-0000-4000-8000-${String(value).padStart(12, '0')}`
const people = {
  supervisor: id(1), otherSupervisor: id(2), admin: id(3), otherAdmin: id(4),
  strideAdmin: id(5), member: id(6), peer: id(7), strideMember: id(8), pending: id(9), unassignedAdmin: id(10)
}
const stellar = id(101)
const stride = id(102)
const stellarTeam = id(201)
const strideTeam = id(202)
let db

before(async () => {
  db = await PGlite.create()
  // Minimal existing schema and the same permissive task policies as migration
  // 001. This proves the new checks also constrain direct API writes.
  await db.exec(`
    CREATE ROLE authenticated; CREATE ROLE anon; CREATE ROLE service_role BYPASSRLS;
    CREATE SCHEMA auth;
    CREATE TABLE auth.users (id uuid PRIMARY KEY);
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS
      $$ SELECT nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    GRANT USAGE ON SCHEMA auth TO authenticated, anon;
    CREATE FUNCTION public.account_password_change_required() RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT false $$;
    CREATE TABLE public.users (
      id uuid PRIMARY KEY REFERENCES auth.users(id), name text, email text, employee_id text,
      role text NOT NULL, approved_status text NOT NULL DEFAULT 'approved'
    );
    CREATE TABLE public.labs (id uuid PRIMARY KEY, name text NOT NULL);
    CREATE TABLE public.teams (id uuid PRIMARY KEY, lab_id uuid REFERENCES public.labs(id), is_active boolean DEFAULT true);
    CREATE TABLE public.team_members (id uuid DEFAULT gen_random_uuid(), team_id uuid REFERENCES public.teams(id), user_id uuid REFERENCES public.users(id));
    CREATE TABLE public.lab_admins (lab_id uuid REFERENCES public.labs(id), user_id uuid REFERENCES public.users(id));
    CREATE TABLE public.tasks (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), team_id uuid NOT NULL REFERENCES public.teams(id),
      title text NOT NULL, description text, status text NOT NULL DEFAULT 'To Do',
      created_by uuid REFERENCES public.users(id) ON DELETE SET NULL,
      created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE FUNCTION public.is_admin() RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER AS
      $$ SELECT EXISTS (SELECT 1 FROM public.users WHERE id = auth.uid() AND role IN ('admin', 'supervisor')) $$;
    CREATE FUNCTION public.is_team_member(team_id uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER AS
      $$ SELECT EXISTS (SELECT 1 FROM public.team_members m WHERE m.team_id = $1 AND m.user_id = auth.uid()) $$;
    ALTER TABLE public.users ENABLE ROW LEVEL SECURITY;
    CREATE POLICY admin_profiles ON public.users FOR ALL TO authenticated USING (public.is_admin()) WITH CHECK (public.is_admin());
    CREATE POLICY view_profiles ON public.users FOR SELECT TO authenticated USING (true);
    CREATE POLICY own_profile ON public.users FOR UPDATE TO authenticated USING (id = auth.uid()) WITH CHECK (id = auth.uid());
    ALTER TABLE public.tasks ENABLE ROW LEVEL SECURITY;
    CREATE POLICY admin_tasks ON public.tasks FOR ALL TO authenticated USING (public.is_admin()) WITH CHECK (public.is_admin());
    CREATE POLICY member_read ON public.tasks FOR SELECT TO authenticated USING (public.is_team_member(team_id));
    CREATE POLICY member_insert ON public.tasks FOR INSERT TO authenticated WITH CHECK (public.is_team_member(team_id));
    CREATE POLICY member_update ON public.tasks FOR UPDATE TO authenticated USING (public.is_team_member(team_id)) WITH CHECK (public.is_team_member(team_id));
    CREATE POLICY member_delete ON public.tasks FOR DELETE TO authenticated USING (public.is_team_member(team_id));
    GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO authenticated;
  `)
  for (const [name, userId] of Object.entries(people)) {
    const role = /supervisor/i.test(name) ? 'supervisor' : /admin/i.test(name) ? 'admin' : 'member'
    await db.query('INSERT INTO auth.users VALUES ($1)', [userId])
    await db.query('INSERT INTO public.users VALUES ($1,$2,$3,$4,$5,$6)', [
      userId, name, `${name}@example.test`, String(Object.values(people).indexOf(userId) + 1000), role,
      name === 'pending' ? 'pending' : 'approved'
    ])
  }
  await db.query('INSERT INTO public.labs VALUES ($1, $2), ($3, $4)', [stellar, 'Stellar', stride, 'Stride'])
  await db.query('INSERT INTO public.teams (id, lab_id) VALUES ($1,$2), ($3,$4)', [stellarTeam, stellar, strideTeam, stride])
  for (const user of ['member', 'peer', 'pending']) {
    await db.query('INSERT INTO public.team_members (team_id,user_id) VALUES ($1,$2)', [stellarTeam, people[user]])
  }
  await db.query('INSERT INTO public.team_members (team_id,user_id) VALUES ($1,$2)', [strideTeam, people.strideMember])
  for (const user of ['admin', 'otherAdmin']) await db.query('INSERT INTO public.lab_admins VALUES ($1,$2)', [stellar, people[user]])
  await db.query('INSERT INTO public.lab_admins VALUES ($1,$2)', [stride, people.strideAdmin])
  await db.query("INSERT INTO public.tasks (id,team_id,title,description,status,created_by,created_at) VALUES ($1,$2,'Leave','Legacy reason','Blocked',$3,'2026-11-02T12:00:00Z')", [id(301), stellarTeam, people.member])
  const migration = await readFile(new URL('../supabase/migrations/031_dashboard_absence_reporting.sql', import.meta.url), 'utf8')
  await db.exec(migration)
  await db.exec(migration) // Safe to re-run after a manual SQL Editor application.
  const ultimatixMigration = await readFile(new URL('../supabase/migrations/032_wfo_ultimatix_status.sql', import.meta.url), 'utf8')
  await db.exec(ultimatixMigration)
  await db.exec(ultimatixMigration)
  const emailMigration = await readFile(new URL('../supabase/migrations/034_absence_email_queue.sql', import.meta.url), 'utf8')
  await db.exec(emailMigration)
  const supervisorContacts = await readFile(new URL('../supabase/migrations/035_supervisor_absence_contacts.sql', import.meta.url), 'utf8')
  await db.exec(supervisorContacts)
  await db.exec(supervisorContacts)
  await db.exec(await readFile(new URL('../supabase/migrations/036_imported_absence_reports.sql', import.meta.url), 'utf8'))
}, { timeout: 60000 })

after(async () => { await db?.close() })

const asUser = async (userId, run, role = 'authenticated') => {
  await db.query("SELECT set_config('request.jwt.claim.sub', $1, false)", [userId || ''])
  await db.exec(`SET ROLE ${role}`)
  try { return await run() } finally {
    await db.exec('RESET ROLE')
    await db.query("SELECT set_config('request.jwt.claim.sub', '', false)")
  }
}

const report = (subject, lab = stellar, overrides = {}) => {
  const data = {
    type: 'leave', subtype: 'Casual Leave', leaveId: 'L-123', discussed: '117133', approved: '117133',
    reason: 'Personal reason', from: '2026-12-24', to: '2026-12-28', ...overrides
  }
  return db.query('SELECT public.report_dashboard_absence($1,$2,$3,$4,$5,$6,$7,$8,$9::date,$10::date,$11) AS id', [
    subject, lab, data.type, data.subtype, data.leaveId, data.discussed, data.approved, data.reason, data.from, data.to, data.appliedInUltimatix || null
  ])
}

test('role hierarchy and Build Team scope are enforced by PostgreSQL', async () => {
  const matrix = [
    ['supervisor', ['supervisor', 'admin', 'otherAdmin', 'member', 'peer'], ['otherSupervisor', 'pending', 'strideMember', 'strideAdmin']],
    ['admin', ['admin', 'member', 'peer'], ['otherAdmin', 'supervisor', 'otherSupervisor', 'pending', 'strideAdmin', 'strideMember']],
    ['member', [], ['member', 'peer', 'admin', 'supervisor']],
    ['unassignedAdmin', [], ['unassignedAdmin', 'member']]
  ]
  for (const [actor, allowed, forbidden] of matrix) {
    await asUser(people[actor], async () => {
      for (const subject of allowed) assert((await report(people[subject])).rows[0].id)
      for (const subject of forbidden) await assert.rejects(report(people[subject]), /cannot report/)
    })
  }
  await asUser(people.admin, () => assert.rejects(report(people.strideMember, stride), /cannot report/))
  await asUser(people.supervisor, () => report(people.strideAdmin, stride))
  await asUser(people.supervisor, () => report(people.strideMember, stride))
})

test('target search and Build Team choices contain only authorized people', async () => {
  await asUser(people.admin, async () => {
    assert.deepEqual((await db.query('SELECT name FROM public.get_absence_reporting_labs()')).rows, [{ name: 'Stellar' }])
    const targets = (await db.query('SELECT id FROM public.search_absence_reporting_people($1,$2)', [stellar, ''])).rows.map(row => row.id)
    assert.deepEqual(targets.sort(), [people.member, people.peer].sort())
    assert.equal((await db.query('SELECT * FROM public.search_absence_reporting_people($1,$2)', [stride, ''])).rows.length, 0)
  })
  await asUser(people.supervisor, async () => {
    const targets = (await db.query('SELECT id FROM public.search_absence_reporting_people($1,$2)', [stellar, ''])).rows.map(row => row.id)
    assert(targets.includes(people.admin)); assert(!targets.includes(people.otherSupervisor))
    const byId = await db.query('SELECT id FROM public.search_absence_reporting_people($1,$2)', [stellar, '1005'])
    assert.deepEqual(byId.rows, [{ id: people.member }])
  })
})

test('subject ownership, reporter identity, report ranges, and legacy rows remain correct', async () => {
  const { rows: [saved] } = await asUser(people.admin, () => report(people.member))
  const tasks = (await db.query('SELECT * FROM public.tasks WHERE leave_report_id=$1 ORDER BY created_at', [saved.id])).rows
  assert.equal(tasks.length, 3, 'Thursday, Friday, Monday; weekend skipped')
  assert(tasks.every(task => task.team_id === null && task.created_by === people.member && task.reported_by === people.admin))
  assert(tasks.every(task => task.reported_by_name === 'admin' && task.reported_by_employee_id === '1002'))
  const groups = groupLeaveTasks(tasks.map(task => ({ ...task, users: { id: people.member, name: 'member' } })))
  assert.equal(groups.length, 1)
  assert.equal(getLeaveReporterLabel(groups[0]), 'admin (1002)')
  const exported = getLeaveReportData(groups)
  assert.equal(exported.rows[0][exported.headers.indexOf('Reported By')], 'admin (1002)')
  const legacy = (await db.query('SELECT description,reported_by,leave_report_id FROM public.tasks WHERE id=$1', [id(301)])).rows[0]
  assert.deepEqual(legacy, { description: 'Legacy reason', reported_by: null, leave_report_id: null })
})

test('direct writes cannot impersonate another person or forge the reporter', async () => {
  const insert = (subject, reportedBy = people.otherSupervisor) => db.query(
    "INSERT INTO public.tasks (team_id,title,status,created_by,reported_by,reported_by_name) VALUES ($1,'Leave','Blocked',$2,$3,'Forged') RETURNING *",
    [stellarTeam, subject, reportedBy]
  )
  await asUser(people.member, async () => {
    await assert.rejects(insert(people.peer), /cannot report/)
    const task = (await insert(people.member)).rows[0]
    assert.equal(task.reported_by, people.member); assert.equal(task.reported_by_name, 'member')
  })
  await asUser(people.admin, () => assert.rejects(insert(people.supervisor), /cannot report/))
  const { rows: [saved] } = await asUser(people.admin, () => report(people.member))
  await asUser(people.admin, () => assert.rejects(db.query("UPDATE public.tasks SET reported_by_name='Forged' WHERE leave_report_id=$1", [saved.id]), /reporting identity/))
})

test('dashboard absence RLS hides other members and unassigned Build Teams', async () => {
  await asUser(people.member, async () => {
    const tasks = (await db.query('SELECT created_by FROM public.tasks WHERE team_id IS NULL')).rows
    assert(tasks.length > 0); assert(tasks.every(task => task.created_by === people.member))
  })
  await asUser(people.admin, async () => {
    assert.equal((await db.query('SELECT id FROM public.tasks WHERE team_id IS NULL AND leave_lab_id=$1', [stride])).rows.length, 0)
  })
  await asUser(null, () => assert.rejects(report(people.member), /permission denied/), 'anon')
})

test('members cannot change or cancel another member’s leave through direct API writes', async () => {
  const { rows: [saved] } = await asUser(people.supervisor, () => report(people.peer))
  const workspaceLeave = (await db.query("INSERT INTO public.tasks (team_id,title,status,created_by) VALUES ($1,'Leave','Blocked',$2) RETURNING id", [stellarTeam, people.peer])).rows[0]
  await asUser(people.member, async () => {
    await assert.rejects(db.query("UPDATE public.tasks SET description='Changed' WHERE id=$1", [workspaceLeave.id]), /cannot report/)
    assert.equal((await db.query('DELETE FROM public.tasks WHERE id=$1 RETURNING id', [workspaceLeave.id])).rows.length, 0)
    assert.equal((await db.query('DELETE FROM public.tasks WHERE leave_report_id=$1 RETURNING id', [saved.id])).rows.length, 0)
  })
})

test('staff can delete full historical reports within existing role/Build Team scope and cannot delete privileged or unrelated reports', async () => {
  const create = async (subject, lab = stellar) => (await asUser(people.supervisor, () => report(subject, lab, { from: '2020-01-06', to: '2020-01-08' }))).rows[0].id
  const remove = async reportId => (await db.query('DELETE FROM public.tasks WHERE leave_report_id=$1 RETURNING id', [reportId])).rows.length
  const memberReport = await create(people.member)
  const adminReport = await create(people.otherAdmin)
  const supervisorReport = await asUser(people.otherSupervisor, async () => (await report(people.otherSupervisor)).rows[0].id)
  const outsideReport = await create(people.strideMember, stride)
  await asUser(people.admin, async () => {
    assert.equal(await remove(memberReport), 3)
    assert.equal(await remove(adminReport), 0)
    assert.equal(await remove(supervisorReport), 0)
    assert.equal(await remove(outsideReport), 0)
  })
  const ownAdminReport = await asUser(people.admin, async () => (await report(people.admin)).rows[0].id)
  await asUser(people.admin, async () => assert.equal(await remove(ownAdminReport), 3))
  await asUser(people.supervisor, async () => {
    assert.equal(await remove(adminReport), 3)
    assert.equal(await remove(outsideReport), 3)
    assert.equal(await remove(supervisorReport), 0)
  })
})

test('delete payload protects imported/ordinary tasks, retains full IDs through date filters, and reports denied deletes', async () => {
  const user = { id: people.member, role: 'member' }
  const [group] = groupLeaveTasks([
    { id: 'one', created_by: user.id, users: user, leave_report_id: 'report', created_at: '2026-12-31T12:00:00Z' },
    { id: 'two', created_by: user.id, users: user, leave_report_id: 'report', created_at: '2027-01-01T12:00:00Z' }
  ])
  const [filtered] = filterLeaveReports([group], { view: 'monthly', financialYear: 2026, month: 11, personQuery: '', category: 'all' })
  assert.equal(filtered.dates.length, 1); assert.deepEqual(filtered.taskIds, ['one', 'two'])
  for (const role of ['admin', 'supervisor', 'member']) assert.equal(canDeleteLeaveReport(group, { id: 'viewer', role }), role !== 'member')
  assert.equal(canDeleteLeaveReport({ ...group, user: { role: 'admin' } }, { id: 'viewer', role: 'admin' }), false)
  assert.equal(canDeleteLeaveReport({ ...group, imported: true }, { id: 'viewer', role: 'supervisor' }), false)
  let filters = [], selected = [{ id: 'one' }, { id: 'two' }]
  const query = { delete() { return this }, eq(...args) { filters.push(['eq', ...args]); return this }, is(...args) { filters.push(['is', ...args]); return this }, in(...args) { filters.push(['in', ...args]); return this }, select() { return { data: selected } } }
  const client = { from(table) { assert.equal(table, 'tasks'); return query } }
  assert.equal(await deleteLeaveReport(client, filtered), 2)
  assert(filters.some(filter => filter[1] === 'title' && filter[2] === 'Leave'))
  assert(filters.some(filter => filter[1] === 'imported_absence_report_id' && filter[2] === null))
  assert(filters.some(filter => filter[1] === 'leave_report_id' && filter[2] === 'report'))
  filters = []
  await deleteLeaveReport(client, { ...group, reportId: null })
  assert.deepEqual(filters.find(filter => filter[0] === 'in'), ['in', 'id', ['one', 'two']])
  selected = []
  await assert.rejects(deleteLeaveReport(client, group), /no longer exists or you do not have permission/)
  await assert.rejects(deleteLeaveReport(client, { ...group, imported: true }), /Imported reports/)
})

test('backend validates categories, contacts, required fields, and working dates', async () => {
  await asUser(people.supervisor, async () => {
    for (const overrides of [
      { type: 'holiday', subtype: 'Flexi Holidays' }, { subtype: 'Invalid' },
      { reason: '   ' }, { leaveId: ' ' },
      { from: '2026-12-26', to: '2026-12-28' }, { from: '2026-12-28', to: '2026-12-24' }
    ]) await assert.rejects(report(people.member, stellar, overrides))
  })
  await asUser(people.admin, async () => {
    for (const overrides of [{ discussed: '' }, { approved: '' }, { discussed: '1520802' }, { approved: '118524' }]) {
      await assert.rejects(report(people.member, stellar, overrides), /Discussed With and Approved By/)
    }
  })
  await asUser(people.strideAdmin, async () => {
    for (const contact of getLeaveContacts('Stride')) {
      await report(people.strideMember, stride, { type: 'wfo exception', subtype: 'WFH - personal flexibility', discussed: contact.id, approved: contact.id, leaveId: '', appliedInUltimatix: 'yes' })
    }
  })
})

test('supervisor contact exemption uses the authenticated role and applies to self and on-behalf reports', async () => {
  const legacyBefore = (await db.query('SELECT description FROM public.tasks WHERE id=$1', [id(301)])).rows[0].description
  await asUser(people.supervisor, async () => {
    for (const subject of [people.supervisor, people.admin, people.member]) {
      for (const absence of [
        { type: 'leave', subtype: 'Casual Leave' },
        { type: 'wfo exception', subtype: 'Other WFO exceptions', appliedInUltimatix: 'no' }
      ]) {
        const saved = (await report(subject, stellar, { ...absence, discussed: null, approved: null })).rows[0]
        const descriptions = (await db.query('SELECT description FROM public.tasks WHERE leave_report_id=$1', [saved.id])).rows
        assert(descriptions.length > 0)
        for (const task of descriptions) {
          assert.equal(parseLeaveDescription(task.description).discussedWith, null)
          assert.equal(parseLeaveDescription(task.description).approvedBy, null)
          assert.equal(parseLeaveDescription(task.description).reason, 'Personal reason')
        }
      }
    }
    const saved = (await report(people.member, stellar, { discussed: 'untrusted', approved: 'untrusted' })).rows[0]
    assert(!(await db.query('SELECT description FROM public.tasks WHERE leave_report_id=$1', [saved.id])).rows[0].description.includes('untrusted'))
  })
  await asUser(people.admin, () => assert.rejects(report(people.member, stellar, { discussed: null, approved: null }), /Discussed With and Approved By/))
  await asUser(people.member, () => assert.rejects(report(people.member, stellar, { discussed: null, approved: null }), /cannot report/))
  assert.equal((await db.query('SELECT description FROM public.tasks WHERE id=$1', [id(301)])).rows[0].description, legacyBefore)
})

test('client validation and RPC payload keep reporter identity server-owned', async () => {
  assert.equal(validateAbsenceRange('2026-12-24', '2026-12-28'), null)
  assert(validateAbsenceRange('2026-02-31', '2026-03-02'))
  assert(validateAbsenceRange('2026-12-26', '2026-12-28'))
  let payload
  const client = { rpc: async (name, args) => { payload = { name, args }; return { data: id(999), error: null } } }
  await submitDashboardAbsence(client, {
    subjectId: people.member, labId: stellar, buildTeamName: 'Stellar', type: 'leave', subtype: 'Sick Leave',
    leaveId: ' L-1 ', discussedWith: '124114', approvedBy: '117133', reason: ' Sick ',
    dateFrom: '2026-12-24', dateTo: '2026-12-28', reportedBy: people.otherSupervisor
  })
  assert.equal(payload.name, 'report_dashboard_absence')
  assert.equal(payload.args.p_subject_id, people.member)
  assert.equal(payload.args.p_reason, 'Sick')
  assert(!Object.keys(payload.args).some(key => key.includes('reported')))
  assert.deepEqual(await fetchDashboardAbsences({ from: () => { throw new Error('Unscoped fetch') } }, { labIds: [] }), [])
})

test('profile editing cannot be used to self-promote or self-approve reporting privileges', async () => {
  await asUser(people.member, async () => {
    await assert.rejects(db.query("UPDATE public.users SET role='supervisor' WHERE id=$1", [people.member]), /Only approved lead admins/)
    await db.query("UPDATE public.users SET name='member' WHERE id=$1", [people.member])
  })
  await asUser(people.pending, () => assert.rejects(db.query("UPDATE public.users SET approved_status='approved' WHERE id=$1", [people.pending]), /Only approved lead admins/))
  await asUser(people.admin, async () => {
    await assert.rejects(db.query("UPDATE public.users SET role='supervisor' WHERE id=$1", [people.admin]), /Only supervisors/)
    await assert.rejects(db.query("UPDATE public.users SET role='member' WHERE id=$1", [people.otherSupervisor]), /Only supervisors/)
  })
  await asUser(people.supervisor, async () => {
    await db.query("UPDATE public.users SET role='member' WHERE id=$1", [people.unassignedAdmin])
    await db.query("UPDATE public.users SET role='admin' WHERE id=$1", [people.unassignedAdmin])
  })
})

test('WFO Ultimatix status requires an explicit Yes/No and round-trips through storage and export', async () => {
  const details = {
    type: 'wfo exception', subtype: 'Other WFO exceptions', buildTeamName: 'Stellar',
    discussedWith: '124114', approvedBy: '117133', reason: 'Client visit'
  }
  for (const value of [undefined, '', 'maybe', true, false]) {
    assert(validateLeaveDetails({ ...details, appliedInUltimatix: value }))
  }
  for (const value of ['yes', 'no']) {
    const description = formatLeaveDescription({ ...details, appliedInUltimatix: value })
    assert.equal(parseLeaveDescription(description).appliedInUltimatix, value === 'yes' ? 'Yes' : 'No')
    await asUser(people.supervisor, async () => {
      for (const subtype of ['WFH - personal flexibility', 'Other WFO exceptions']) {
        const { rows: [saved] } = await report(people.member, stellar, { type: 'wfo exception', subtype, appliedInUltimatix: value })
        const tasks = (await db.query('SELECT * FROM public.tasks WHERE leave_report_id=$1', [saved.id])).rows
        const exported = getLeaveReportData(groupLeaveTasks(tasks))
        assert.equal(exported.rows[0][exported.headers.indexOf('Applied in Ultimatix?')], value === 'yes' ? 'Yes' : 'No')
      }
    })
  }
  await asUser(people.supervisor, async () => {
    for (const appliedInUltimatix of [undefined, '', 'maybe']) {
      await assert.rejects(report(people.member, stellar, { type: 'wfo exception', subtype: details.subtype, appliedInUltimatix }), /Ultimatix/)
    }
  })
  const legacy = '[Type: WFO EXCEPTION] Reason: Older report'
  assert.equal(parseLeaveDescription(legacy).appliedInUltimatix, null)
  const row = getLeaveReportData([{ description: legacy, fromDate: new Date(2026, 11, 21), toDate: new Date(2026, 11, 21) }])
  assert.equal(row.rows[0][row.headers.indexOf('Applied in Ultimatix?')], '')
})

test('actual dashboard RPC and member bulk insert stamp subjects and queue one email per report', async () => {
  await db.exec('UPDATE public.absence_email_settings SET enabled=true')
  try {
    let reportId
    await asUser(people.supervisor, async () => {
      const result = await report(people.member, stellar)
      reportId = result.rows[0].id
    })
    let queue = (await db.query('SELECT * FROM public.absence_email_outbox WHERE report_id=$1', [reportId])).rows
    assert.equal(queue.length, 1)
    assert.equal(queue[0].subject_id, people.member)
    assert.equal(queue[0].payload.reported_by_name, 'supervisor')
    assert.equal(queue[0].payload.lab_name, 'Stellar')
    const memberReport = id(990)
    await asUser(people.member, () => db.query(`INSERT INTO public.tasks
      (team_id,title,description,status,created_by,created_at,leave_report_id)
      SELECT $1, 'Leave', '[Type: LEAVE] [Subtype: Casual Leave] Reason: Appointment', 'Blocked', $2,
        day, $3 FROM unnest(ARRAY['2027-01-04T12:00:00Z','2027-01-05T12:00:00Z']::timestamptz[]) day`,
    [stellarTeam, people.member, memberReport]))
    queue = (await db.query('SELECT * FROM public.absence_email_outbox WHERE report_id=$1', [memberReport])).rows
    assert.equal(queue.length, 1)
    assert.equal(queue[0].payload.days, 2)
    assert.equal(queue[0].payload.reported_by_name, 'member')
    assert.equal(queue[0].payload.subject_name, 'member')
  } finally { await db.exec('UPDATE public.absence_email_settings SET enabled=false') }
})
