import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { PGlite } from '@electric-sql/pglite'
import ExcelJS from 'exceljs'
import { buildAbsenceImport, insertAbsenceReportsSql } from '../scripts/lib/absence-import.mjs'
import { importedAbsenceToReport, getImportedDateLabel, canEditImportedAbsence, saveImportedAbsence } from '../src/lib/importedAbsences.js'
import { groupLeaveTasks, filterLeaveReports, getLeaveReportData } from '../src/lib/leaves.js'

const id=n=>`00000000-0000-4000-8000-${String(n).padStart(12,'0')}`
const p={member:id(1),peer:id(2),admin:id(3),supervisor:id(4),otherAdmin:id(5),strideAdmin:id(6),otherSupervisor:id(7),pending:id(8)}
const stellar=id(101),stride=id(102),team=id(201)
let db
before(async()=>{
  db=await PGlite.create()
  await db.exec(`CREATE ROLE authenticated; CREATE ROLE anon; CREATE ROLE service_role BYPASSRLS;
    CREATE SCHEMA auth; CREATE TABLE auth.users(id uuid PRIMARY KEY);
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
    GRANT USAGE ON SCHEMA auth TO authenticated,anon,service_role;
    CREATE FUNCTION public.account_password_change_required() RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT coalesce(current_setting('test.password_required',true)='true',false) $$;
    CREATE TABLE public.users(id uuid PRIMARY KEY REFERENCES auth.users(id),name text,email text,employee_id text,role text,approved_status text DEFAULT 'approved');
    CREATE TABLE public.labs(id uuid PRIMARY KEY,name text);
    CREATE TABLE public.teams(id uuid PRIMARY KEY,lab_id uuid REFERENCES public.labs(id),is_active boolean DEFAULT true);
    CREATE TABLE public.team_members(id uuid DEFAULT gen_random_uuid(),team_id uuid REFERENCES public.teams(id),user_id uuid REFERENCES public.users(id));
    CREATE TABLE public.lab_admins(lab_id uuid REFERENCES public.labs(id),user_id uuid REFERENCES public.users(id));
    CREATE TABLE public.tasks(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),team_id uuid NOT NULL REFERENCES public.teams(id),title text,description text,status text,created_by uuid REFERENCES public.users(id),created_at timestamptz,updated_at timestamptz DEFAULT now());
    CREATE FUNCTION public.is_admin() RETURNS boolean LANGUAGE sql SECURITY DEFINER STABLE AS $$ SELECT EXISTS(SELECT 1 FROM public.users WHERE id=auth.uid() AND role IN ('admin','supervisor')) $$;
    CREATE FUNCTION public.is_team_member(team_id uuid) RETURNS boolean LANGUAGE sql SECURITY DEFINER STABLE AS $$ SELECT EXISTS(SELECT 1 FROM public.team_members m WHERE m.team_id=$1 AND m.user_id=auth.uid()) $$;
    ALTER TABLE public.tasks ENABLE ROW LEVEL SECURITY;
    CREATE POLICY administrators ON public.tasks FOR ALL TO authenticated USING(public.is_admin()) WITH CHECK(public.is_admin());
    CREATE POLICY members ON public.tasks FOR ALL TO authenticated USING(public.is_team_member(team_id)) WITH CHECK(public.is_team_member(team_id));
    GRANT SELECT,INSERT,UPDATE,DELETE ON ALL TABLES IN SCHEMA public TO authenticated,service_role;`)
  for(const [name,user] of Object.entries(p)){
    await db.query('INSERT INTO auth.users VALUES($1)',[user])
    await db.query('INSERT INTO public.users VALUES($1,$2,$3,$4,$5,$6)',[user,name,`${name}@example.test`,name,name.toLowerCase().includes('supervisor')?'supervisor':name.toLowerCase().includes('admin')?'admin':'member',name==='pending'?'pending':'approved'])
  }
  await db.query('INSERT INTO public.labs VALUES($1,$2),($3,$4)',[stellar,'Stellar',stride,'Stride'])
  await db.query('INSERT INTO public.teams VALUES($1,$2,true)',[team,stellar])
  for(const user of [p.member,p.peer,p.pending]) await db.query('INSERT INTO public.team_members(team_id,user_id) VALUES($1,$2)',[team,user])
  for(const user of [p.admin,p.otherAdmin]) await db.query('INSERT INTO public.lab_admins VALUES($1,$2)',[stellar,user])
  await db.query('INSERT INTO public.lab_admins VALUES($1,$2)',[stride,p.strideAdmin])
  for(const file of ['031_dashboard_absence_reporting.sql','032_wfo_ultimatix_status.sql','034_absence_email_queue.sql','035_supervisor_absence_contacts.sql','036_imported_absence_reports.sql']) await db.exec(await readFile(new URL(`../supabase/migrations/${file}`,import.meta.url),'utf8'))
  await db.exec(await readFile(new URL('../supabase/migrations/036_imported_absence_reports.sql',import.meta.url),'utf8'))
},{timeout:60000})
after(async()=>db?.close())
async function asUser(user,fn,role='authenticated'){
  await db.query("SELECT set_config('request.jwt.claim.sub',$1,false)",[user||'']); await db.exec(`SET ROLE ${role}`)
  try{return await fn()}finally{await db.exec('RESET ROLE');await db.query("SELECT set_config('request.jwt.claim.sub','',false)")}
}
let serial=300
async function insertReport(changes={}){
  const n=serial++
  const data={id:id(n),subject_id:p.member,lab_id:stellar,absence_type:'leave',date_from:'2026-06-30',date_to:'2026-06-30',total_days:0.5,day_basis:'working',review_status:'recorded',source_file:'test.xlsx',source_sheet:'leaves',source_row:n,source_digest:'test-digest',source_values:{original:'preserved'},import_key:`import-${n}`,...changes}
  const fields=Object.keys(data)
  await db.query(`INSERT INTO public.imported_absence_reports(${fields.join(',')}) VALUES(${fields.map((_,i)=>`$${i+1}`).join(',')})`,Object.values(data))
  return (await db.query('SELECT * FROM public.imported_absence_reports WHERE id=$1',[data.id])).rows[0]
}
async function edit(row,changes={},version=row.version){return (await db.query('SELECT * FROM public.edit_imported_absence($1,$2,$3)',[row.id,version,JSON.stringify(changes)])).rows[0]}

test('imports preserve half days and uncertain dates without fabricating calendar rows',async()=>{
  const clean=await insertReport()
  const tasks=(await db.query('SELECT * FROM public.tasks WHERE imported_absence_report_id=$1',[clean.id])).rows
  assert.equal(tasks.length,1);assert.equal(Number(tasks[0].absence_day_fraction),0.5)
  assert.equal(tasks[0].team_id,null);assert.equal(tasks[0].created_by,p.member)
  const uncertain=await insertReport({date_to:null,total_days:3,review_status:'needs_verification',review_issues:['Missing end date']})
  assert.equal((await db.query('SELECT * FROM public.tasks WHERE imported_absence_report_id=$1',[uncertain.id])).rows.length,0)
  assert.equal(uncertain.date_to,null);assert.equal(Number(uncertain.total_days),3)
  assert.deepEqual(groupLeaveTasks(tasks),[])
})
test('database scopes reads and edits by ownership, hierarchy, assigned team and onboarding',async()=>{
  const row=await insertReport({review_status:'needs_verification'})
  const adminRow=await insertReport({subject_id:p.otherAdmin,review_status:'needs_verification'})
  const supervisorRow=await insertReport({subject_id:p.otherSupervisor,review_status:'needs_verification'})
  await asUser(p.member,async()=>{
    assert.equal((await db.query('SELECT id FROM public.imported_absence_reports WHERE id=$1',[adminRow.id])).rows.length,0)
    await assert.rejects(db.query("UPDATE public.imported_absence_reports SET reason='bypass' WHERE id=$1",[row.id]),/permission denied/)
    await assert.rejects(db.query('DELETE FROM public.imported_absence_reports WHERE id=$1',[row.id]),/permission denied/)
    await assert.rejects(edit(adminRow,{reason:'forged'}),/cannot edit/)
    await assert.rejects(edit(row,{subject_id:p.peer}),/cannot be changed/)
    await assert.rejects(db.query('SELECT * FROM public.imported_absence_edits'),/permission denied/)
  })
  for(const user of [p.peer,p.strideAdmin,p.pending]) await asUser(user,()=>assert.rejects(edit(row,{reason:'forged'}),/cannot edit|approved account/))
  await asUser(p.admin,()=>assert.rejects(edit(adminRow,{reason:'forged'}),/cannot edit/))
  await asUser(p.supervisor,()=>assert.rejects(edit(supervisorRow,{reason:'forged'}),/cannot edit/))
  await db.exec("SELECT set_config('test.password_required','true',false)")
  await asUser(p.member,()=>assert.rejects(edit(row,{reason:'bypass'}),/approved account/))
  await db.exec("SELECT set_config('test.password_required','false',false)")
  await asUser(p.admin,()=>edit(row,{reason:'Reviewed by lead admin'}))
  const updated=(await db.query('SELECT * FROM public.imported_absence_reports WHERE id=$1',[row.id])).rows[0]
  await asUser(p.supervisor,()=>edit(updated,{reason:'Reviewed by supervisor'}))
})
test('owners can resolve a report using custom half-day allocation; sources and editor audit remain intact',async()=>{
  const row=await insertReport({date_to:'2026-07-01',total_days:1.5,day_basis:'custom',review_status:'needs_verification',review_issues:['Which day is half?']})
  const updated=await asUser(p.member,()=>edit(row,{review_status:'verified',verification_note:'30 June is half day; 1 July is full day',day_allocations:{'2026-06-30':0.5,'2026-07-01':1}}))
  assert.equal(updated.version,2);assert.equal(updated.updated_by,p.member);assert.deepEqual(updated.source_values,{original:'preserved'})
  assert.equal(updated.review_status,'verified');assert.deepEqual(updated.review_issues,[])
  const tasks=(await db.query('SELECT absence_day_fraction FROM public.tasks WHERE imported_absence_report_id=$1 ORDER BY created_at',[row.id])).rows
  assert.deepEqual(tasks.map(task=>Number(task.absence_day_fraction)),[0.5,1])
  const audit=(await db.query('SELECT * FROM public.imported_absence_edits WHERE report_id=$1',[row.id])).rows
  assert.equal(audit.length,1);assert.equal(audit[0].edited_by,p.member)
  await asUser(p.member,()=>assert.rejects(edit(row,{reason:'stale overwrite'}),/edited by someone else/))
})
test('verification rejects inconsistent totals and missing notes; cancelling retains the source and removes projections',async()=>{
  const row=await insertReport({date_to:null,total_days:3,review_status:'needs_verification'})
  await asUser(p.member,async()=>{
    await assert.rejects(edit(row,{review_status:'verified',verification_note:'Checked'}),/valid dates/)
    await assert.rejects(edit(row,{date_to:'2026-06-30',review_status:'verified',verification_note:'Checked'}),/allocation totals/)
    await assert.rejects(edit(row,{date_to:'2026-07-02',review_status:'verified'}),/verification note/)
  })
  assert.equal((await db.query('SELECT version FROM public.imported_absence_reports WHERE id=$1',[row.id])).rows[0].version,1)
  const clean=await insertReport({total_days:1})
  await asUser(p.member,()=>edit(clean,{review_status:'cancelled',verification_note:'Duplicate source entry'}))
  assert.equal((await db.query('SELECT * FROM public.tasks WHERE imported_absence_report_id=$1',[clean.id])).rows.length,0)
  assert.equal((await db.query('SELECT source_values FROM public.imported_absence_reports WHERE id=$1',[clean.id])).rows[0].source_values.original,'preserved')
})
test('import projections cannot be forged/edited directly and edits never enqueue mail, even when live notifications are enabled',async()=>{
  const row=await insertReport({total_days:1})
  await db.exec('UPDATE public.absence_email_settings SET enabled=true')
  await asUser(p.member,async()=>{
    assert.equal((await db.query("UPDATE public.tasks SET description='forged' WHERE imported_absence_report_id=$1 RETURNING id",[row.id])).rows.length,0)
    await assert.rejects(db.query(`INSERT INTO public.tasks(team_id,title,description,status,created_by,created_at,leave_lab_id,leave_report_id,imported_absence_report_id) VALUES(NULL,'Leave',$1,'Blocked',$2,'2026-06-30T12:00:00Z',$3,$4,$4)`,[row.description,p.member,stellar,row.id]),/calendar rows|row-level security/)
    await edit(row,{reason:'Corrected historical reason'})
  })
  assert.equal((await db.query('SELECT * FROM public.absence_email_outbox')).rows.length,0)
  await db.exec('UPDATE public.absence_email_settings SET enabled=false')
})
test('import analysis retains every row, marks both duplicates, and uses the confirmed one-day default',()=>{
  const sheets=[{name:'leaves',rows:[{row:1,cells:['Emp ID','Name','From','To','Days','Ultimatix']},
    {row:2,cells:['member','Member','2026-06-30','2026-06-30',0.5,'Yes']},
    {row:3,cells:['member','Member','2026-07-01','2026-07-01',1,'Yes']},
    {row:4,cells:['member','Member','2026-07-01','2026-07-01',1,'Yes']}]},
    {name:'WFOs',rows:[{row:1,cells:['Emp ID','Name','From','To','Days','Reason','Ultimatix']},
    {row:2,cells:['member','Member','2026-07-02',null,3,'Training','Yes']},
    {row:3,cells:['member','Member','2026-07-03','2026-07-03',null,null,'No']}]}]
  const args={sheets,users:[{id:p.member,employee_id:'member',approved_status:'approved'}],labId:stellar,sourceDigest:'test'}
  const records=buildAbsenceImport(args)
  assert.equal(records.length,5);assert.equal(records[0].total_days,0.5)
  assert.equal(records[1].review_status,'needs_verification');assert.equal(records[2].review_status,'needs_verification')
  assert.equal(records[3].date_to,null);assert.equal(records[4].total_days,1);assert.equal(records[4].reason,null)
  assert.deepEqual(records.map(row=>row.import_key),buildAbsenceImport(args).map(row=>row.import_key))
})
test('UI report normalization preserves missing dates and fractional totals in filters and exports',()=>{
  const report=importedAbsenceToReport({id:'imported',subject_id:p.member,users:{name:'Member',role:'member'},date_from:'2026-06-30',date_to:null,total_days:1.5,description:'[Type: LEAVE] Reason: Source',review_status:'needs_verification',review_issues:['Check date'],day_allocations:{},source_sheet:'leaves',source_row:10,version:1})
  assert.equal(report.toDate,null);assert.match(getImportedDateLabel(report),/End date missing/)
  assert.equal(filterLeaveReports([report],{view:'monthly',financialYear:2026,month:5,personQuery:'',category:'all',reviewStatus:'needs_verification'}).length,1)
  assert.equal(filterLeaveReports([report],{view:'all',personQuery:'',category:'all',reviewStatus:'verified'}).length,0)
  const data=getLeaveReportData([report]);assert.equal(data.rows[0][6],null);assert.equal(data.rows[0][13],1.5);assert.equal(data.rows[0][14],'Needs verification')
  assert.equal(canEditImportedAbsence(report,{id:p.member,role:'member'}),true)
  assert.equal(canEditImportedAbsence(report,{id:p.peer,role:'member'}),false)
})
test('edit client sends only mutable fields plus the current version',async()=>{
  let payload
  await saveImportedAbsence({rpc:async(name,args)=>{payload={name,args};return{data:{id:'report'}}}},{id:'report',version:7},{absence_type:'leave',subtype:'',date_from:'2026-06-30',date_to:'2026-06-30',total_days:0.5,day_basis:'working',reason:'',applied_in_ultimatix:'',review_status:'needs_verification',verification_note:'',subject_id:'forged'})
  assert.equal(payload.args.p_expected_version,7);assert(!Object.hasOwn(payload.args.p_changes,'subject_id'))
})

test('the entire reviewed workbook imports atomically and reruns preserve user edits and daily projections', { skip: !existsSync(new URL('../docs/Employees_Leaves_WFOs.xlsx', import.meta.url)) }, async () => {
  const workbook = new ExcelJS.Workbook()
  await workbook.xlsx.readFile(new URL('../docs/Employees_Leaves_WFOs.xlsx', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'))
  const users = []
  workbook.worksheets[0].eachRow((row, index) => {
    if (index === 1) return
    users.push({ id: id(1000 + index), employee_id: String(row.getCell(2).value), approved_status: 'approved' })
  })
  for (const user of users) {
    await db.query('INSERT INTO auth.users VALUES($1)', [user.id])
    await db.query("INSERT INTO public.users(id,employee_id,role,approved_status) VALUES($1,$2,'member','approved')", [user.id, user.employee_id])
    await db.query('INSERT INTO public.team_members(team_id,user_id) VALUES($1,$2)', [team,user.id])
  }
  const sheets = workbook.worksheets.slice(1).map(sheet => {
    const rows = []
    sheet.eachRow((row, index) => rows.push({ row: index, cells: Array.from({ length: sheet.columnCount }, (_, n) => row.getCell(n + 1).value) }))
    return { name: sheet.name, rows }
  })
  const plan = buildAbsenceImport({ sheets, users, labId: stellar, sourceDigest: 'reviewed-workbook' })
  assert.equal(plan.length,466)
  assert.equal(plan.filter(row => row.absence_type === 'leave').length,180)
  assert.equal(plan.filter(row => row.review_status === 'needs_verification').length,26)
  await db.exec(insertAbsenceReportsSql(plan))
  const originalCount = (await db.query('SELECT count(*) FROM public.tasks')).rows[0].count
  await db.query("UPDATE public.imported_absence_reports SET reason='User correction',version=2 WHERE id=$1", [plan[0].id])
  await db.exec(insertAbsenceReportsSql(plan))
  assert.equal((await db.query("SELECT count(*) FROM public.imported_absence_reports WHERE source_digest='reviewed-workbook'")).rows[0].count,466)
  assert.equal((await db.query('SELECT count(*) FROM public.tasks')).rows[0].count,originalCount)
  assert.equal((await db.query('SELECT reason FROM public.imported_absence_reports WHERE id=$1',[plan[0].id])).rows[0].reason,'User correction')
})
