import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { PGlite } from '@electric-sql/pglite'
import { emptyEngagementItem, saveEngagementItem, ENGAGEMENT_SKILLS, isEngagementSpace, fetchEngagementItems } from '../src/lib/engagements.js'
import { getTaskTypeLabel } from '../src/lib/utils.js'

const id = n => `10000000-0000-4000-8000-${String(n).padStart(12,'0')}`
const people = { supervisor:id(1),admin:id(2),strideAdmin:id(3),member:id(4),peer:id(5),outsider:id(6),pending:id(7),firstLogin:id(8),unassignedAdmin:id(9) }
const stellar=id(201),stride=id(202),common=id(101),engagement=id(102),second=id(103),otherLab=id(104),strideCommon=id(105),archived=id(106)
let db, legacyItem
before(async()=>{
  db=await PGlite.create()
  await db.exec(`CREATE ROLE authenticated; CREATE ROLE anon; CREATE ROLE service_role BYPASSRLS;
    CREATE SCHEMA auth; CREATE TABLE auth.users(id uuid PRIMARY KEY,raw_app_meta_data jsonb DEFAULT '{}',encrypted_password text);
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
    GRANT USAGE ON SCHEMA auth TO authenticated,anon,service_role;
    CREATE TABLE public.users(id uuid PRIMARY KEY REFERENCES auth.users(id),name text,email text NOT NULL UNIQUE,employee_id text,role text,approved_status text DEFAULT 'approved');
    CREATE TABLE public.labs(id uuid PRIMARY KEY,name text);
    CREATE TABLE public.teams(id uuid PRIMARY KEY,name text,lab_id uuid REFERENCES public.labs(id),category text,is_active boolean DEFAULT true);
    CREATE TABLE public.team_members(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),team_id uuid NOT NULL REFERENCES public.teams(id) ON DELETE CASCADE,user_id uuid REFERENCES public.users(id),email text NOT NULL,UNIQUE(team_id,email));
    CREATE TABLE public.lab_admins(lab_id uuid REFERENCES public.labs(id),user_id uuid REFERENCES public.users(id));
    CREATE TABLE public.tasks(id uuid PRIMARY KEY,team_id uuid,title text);
    CREATE FUNCTION public.is_team_member(team_id uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER AS $$ SELECT EXISTS(SELECT 1 FROM public.team_members m WHERE m.team_id=$1 AND m.user_id=auth.uid()) $$;
    ALTER TABLE public.users ENABLE ROW LEVEL SECURITY;
    CREATE POLICY profiles ON public.users FOR SELECT TO authenticated USING(true);
    ALTER TABLE public.teams ENABLE ROW LEVEL SECURITY;
    CREATE POLICY spaces ON public.teams FOR SELECT TO authenticated USING(public.is_team_member(id));
    ALTER TABLE public.team_members ENABLE ROW LEVEL SECURITY;
    CREATE POLICY memberships ON public.team_members FOR SELECT TO authenticated USING(public.is_team_member(team_id));
    GRANT SELECT ON ALL TABLES IN SCHEMA public TO authenticated;
  `)
  for(const [name,user] of Object.entries(people)){
    await db.query('INSERT INTO auth.users(id,raw_app_meta_data) VALUES($1,$2)',[user,JSON.stringify(name==='firstLogin'?{teamtrack_password_change_required:true}:{})])
    await db.query('INSERT INTO public.users VALUES($1,$2,$3,$4,$5,$6)',[user,name,`${name}@example.test`,name,name.toLowerCase().includes('admin')?'admin':name==='supervisor'?'supervisor':'member',name==='pending'?'pending':'approved'])
  }
  await db.query('INSERT INTO public.labs VALUES($1,$2),($3,$4)',[stellar,'Stellar',stride,'Stride'])
  for(const [space,name,lab,category,active] of [[common,'Common',stellar,'general',true],[engagement,'Client A',stellar,'paid',true],[second,'Client B',stellar,'prototype',true],[otherLab,'Other lab',stride,'paid',true],[strideCommon,'Common',stride,'general',true],[archived,'Old engagement',stellar,'staff',false]]) await db.query('INSERT INTO public.teams VALUES($1,$2,$3,$4,$5)',[space,name,lab,category,active])
  for(const person of ['member','firstLogin']) await db.query('INSERT INTO public.team_members(team_id,user_id,email) VALUES($1,$2,$3)',[engagement,people[person],`${person}@example.test`])
  for(const person of ['member','peer','pending','firstLogin']) await db.query('INSERT INTO public.team_members(team_id,user_id,email) VALUES($1,$2,$3)',[common,people[person],`${person}@example.test`])
  await db.query('INSERT INTO public.team_members(team_id,user_id,email) VALUES($1,$2,$3)',[strideCommon,people.outsider,'outsider@example.test'])
  await db.query('INSERT INTO public.lab_admins VALUES($1,$2),($3,$4)',[stellar,people.admin,stride,people.strideAdmin])
  for(const file of ['011_auto_add_to_general.sql','033_imported_account_onboarding.sql','038_engagement_assignments.sql','038_engagement_assignments.sql']) await db.exec(await readFile(new URL(`../supabase/migrations/${file}`,import.meta.url),'utf8'))
  legacyItem=await asUser(people.admin,()=>save({assignee_id:people.member,title:'Existing single assignment'}))
  const multi=await readFile(new URL('../supabase/migrations/040_multiple_engagement_assignees.sql',import.meta.url),'utf8')
  await db.exec(multi);await db.exec(multi)
  const editing=await readFile(new URL('../supabase/migrations/041_assignee_edit_engagement_items.sql',import.meta.url),'utf8')
  await db.exec(editing);await db.exec(editing)
},{timeout:60000})
after(async()=>db?.close())
async function asUser(user,fn,role='authenticated'){
  await db.query("SELECT set_config('request.jwt.claim.sub',$1,false)",[user||'']); await db.exec(`SET ROLE ${role}`)
  try{return await fn()}finally{await db.exec('RESET ROLE');await db.query("SELECT set_config('request.jwt.claim.sub','',false)")}
}
const fields = changes => { const {assignee_ids,...defaults}=emptyEngagementItem(); return {...defaults,title:'Test item',details:'Planned engagement work',creation_date:'2026-12-24',target_date:'2027-01-15',assignee_id:null,priority:null,severity:null,parent_id:null,...changes} }
async function save(changes={},existing=null,space=engagement){
  const result=await db.query('SELECT * FROM public.save_engagement_item($1,$2,$3,$4)',[space,existing?.id||null,existing?.version||null,JSON.stringify(fields(changes))])
  return result.rows[0]
}
async function update(row,changes){return (await db.query('SELECT * FROM public.save_engagement_item($1,$2,$3,$4)',[row.team_id,row.id,row.version,JSON.stringify(changes)])).rows[0]}

test('engagement creation is staff-only, scoped by Build Team, and excluded from Common and archived spaces',async()=>{
  for(const person of ['member','peer','strideAdmin','pending','firstLogin','unassignedAdmin']) await asUser(people[person],()=>assert.rejects(save(),/Only this Build Team/))
  await asUser(people.admin,async()=>{
    await assert.rejects(save({},null,common),/Only this Build Team/)
    await assert.rejects(save({},null,otherLab),/Only this Build Team/)
    await assert.rejects(save({},null,archived),/archived/)
    const row=await save()
    assert.match(row.item_code,/^ENG-\d+$/);assert.equal(row.status,'New');assert.equal(row.assignee_id,null)
    assert.equal(row.created_by,people.admin)
  })
  await asUser(people.supervisor,()=>save({},null,otherLab))
  assert.equal((await db.query('SELECT count(*) FROM public.tasks')).rows[0].count,0)
})

test('assigning a Build Team member adds engagement membership and grants scoped visibility',async()=>{
  assert.equal((await db.query('SELECT count(*) FROM public.team_members WHERE team_id=$1 AND user_id=$2',[engagement,people.peer])).rows[0].count,0)
  const row=await asUser(people.admin,()=>save({assignee_id:people.peer,title:'Assigned outside current engagement'}))
  assert.equal((await db.query('SELECT count(*) FROM public.team_members WHERE team_id=$1 AND user_id=$2',[engagement,people.peer])).rows[0].count,1)
  await asUser(people.peer,async()=>{
    assert.equal((await db.query('SELECT id FROM public.engagement_items WHERE id=$1',[row.id])).rows.length,1)
    assert.equal((await db.query('SELECT id FROM public.teams WHERE id=$1',[engagement])).rows.length,1)

  })
  await asUser(people.admin,()=>assert.rejects(save({assignee_id:people.outsider}),/approved people from this Build Team/))
  await asUser(people.admin,()=>assert.rejects(save({assignee_id:people.pending}),/approved people from this Build Team/))
  for(const person of ['outsider','strideAdmin','firstLogin']) await asUser(people[person],async()=>{
    assert.equal((await db.query('SELECT id FROM public.engagement_items WHERE id=$1',[row.id])).rows.length,0)
  })
  await asUser(people.member,()=>assert.rejects(update(row,{title:'Unassigned member edit bypass'}),/Only current assignees/))
  const updated=await asUser(people.admin,()=>update(row,{status:'In-Progress'}))
  assert.equal(updated.version,2)
  assert.equal((await db.query('SELECT count(*) FROM public.team_members WHERE team_id=$1 AND user_id=$2',[engagement,people.peer])).rows[0].count,1)
})

test('Sub-Tasks require a same-engagement parent and dependencies are same-space Features without cycles',async()=>{
  await asUser(people.admin,async()=>{
    const feature=await save({title:'Parent Feature'})
    const task=await save({item_type:'Task',title:'Parent Task'})
    const foreign=await save({},null,second)
    await assert.rejects(save({item_type:'Sub-Task'}),/requires a parent/)
    await assert.rejects(save({item_type:'Sub-Task',parent_id:foreign.id}),/requires a parent/)
    const sub=await save({item_type:'Sub-Task',parent_id:task.id,dependency_ids:[feature.id]})
    assert.equal(sub.parent_id,task.id)
    await assert.rejects(save({item_type:'Sub-Task',parent_id:sub.id}),/requires a parent/)
    await assert.rejects(save({dependency_ids:[foreign.id]}),/same engagement/)
    await assert.rejects(save({dependency_ids:[task.id]}),/same engagement/)
    await assert.rejects(update(task,{item_type:'Sub-Task',parent_id:feature.id}),/with Sub-Tasks/)
    const dependent=await save({dependency_ids:[feature.id]})
    await assert.rejects(update(feature,{dependency_ids:[dependent.id]}),/cycle/)
    await assert.rejects(update(feature,{item_type:'Task'}),/depend on this Feature/)
  })
})

test('only the current assignee can append dated notes; identity, old notes and archived items are protected',async()=>{
  const row=await asUser(people.admin,()=>save({assignee_id:people.member}))
  for(const person of ['peer','admin','supervisor','outsider','firstLogin']) await asUser(people[person],()=>assert.rejects(db.query('SELECT * FROM public.post_engagement_update($1,$2)',[row.id,'Not allowed']),/Only an assigned person/))
  const note=await asUser(people.member,async()=>{
    await assert.rejects(db.query('SELECT * FROM public.post_engagement_update($1,$2)',[row.id,'   ']),/Enter a progress note/)
    const saved=(await db.query('SELECT * FROM public.post_engagement_update($1,$2)',[row.id,'  Work completed today  '])).rows[0]
    await assert.rejects(db.query('UPDATE public.engagement_item_updates SET note=$1 WHERE id=$2',['rewrite',saved.id]),/permission denied/)
    return saved
  })
  assert.equal(note.author_id,people.member);assert.equal(note.author_name,'member');assert.equal(note.note,'Work completed today');assert(note.created_at)
  await asUser(people.member,()=>assert.rejects(db.query("INSERT INTO public.engagement_item_updates(item_id,author_name,note) VALUES($1,'forged','bypass')",[row.id]),/permission denied/))
  await db.query('UPDATE public.teams SET is_active=false WHERE id=$1',[engagement])
  await asUser(people.member,()=>assert.rejects(db.query('SELECT * FROM public.post_engagement_update($1,$2)',[row.id,'after archive']),/archived/))
  await db.query('UPDATE public.teams SET is_active=true WHERE id=$1',[engagement])
  const reassigned=await asUser(people.admin,()=>update(row,{assignee_id:people.peer}))
  await asUser(people.member,()=>assert.rejects(db.query('SELECT * FROM public.post_engagement_update($1,$2)',[reassigned.id,'former assignee']),/Only an assigned person/))
  await asUser(people.peer,()=>db.query('SELECT * FROM public.post_engagement_update($1,$2)',[row.id,'New assignee progress']))
})

test('save validates skills and dates, rejects direct writes and immutable fields, and detects stale edits',async()=>{
  const row=await asUser(people.admin,()=>save({tech_skills:[{category:'Backend',skill:'Python'}],priority:'P1',severity:'Complex'}))
  await asUser(people.admin,async()=>{
    await assert.rejects(db.query('DELETE FROM public.engagement_items WHERE id=$1',[row.id]),/permission denied/)
    await assert.rejects(db.query("UPDATE public.engagement_items SET title='bypass' WHERE id=$1",[row.id]),/permission denied/)
    await assert.rejects(update(row,{team_id:second}),/cannot be changed/)
    await assert.rejects(update(row,{item_number:999}),/cannot be changed/)
    await assert.rejects(update(row,{tech_skills:[{category:'Backend',skill:'React'}]}),/configured category lists/)
    await assert.rejects(update(row,{target_date:'2026-01-01'}),/Target date/)
    await assert.rejects(update(row,{priority:'P9'}),/check constraint/)
    await update(row,{title:'Updated title'})
    await assert.rejects(update(row,{title:'Stale title'}),/edited by someone else/)
  })
})

test('every current assignee can edit item fields, with assignment control, scope and audit enforced by the server',async()=>{
  let row=await asUser(people.admin,()=>save({assignee_ids:[people.member,people.peer]}))
  const membershipBefore=(await db.query('SELECT * FROM public.team_members ORDER BY id')).rows
  for(const person of ['member','peer']){
    const previous=row
    row=await asUser(people[person],()=>update(row,{title:`Edited by ${person}`,details:'Revised scope',status:'In-Progress',target_date:'2027-02-01',priority:'P2',severity:'Medium',tech_skills:[{category:'Backend',skill:'Python'}],additional_info:'Assignee edit'}))
    assert.equal(row.updated_by,people[person]);assert.equal(row.created_by,people.admin)
    assert.equal(row.version,previous.version+1);assert.equal(row.item_code,previous.item_code)
    await asUser(people[person],()=>assert.rejects(update(previous,{title:'Stale edit'}),/edited by someone else/))
    await asUser(people[person],()=>assert.rejects(save({assignee_ids:[people[person]]}),/Only this Build Team/))
    for(const changes of [{assignee_ids:[]},{assignee_ids:[people[person]]},{assignee_ids:[people.member,people.peer,people.outsider]},{assignee_ids:[people.member,people.peer],assignee_id:people.outsider}]){
      await asUser(people[person],()=>assert.rejects(update(row,changes),/Only lead admins and supervisors can change assignees/))
    }
    await asUser(people[person],()=>assert.rejects(update(row,{created_by:people[person]}),/cannot be changed/))
    await asUser(people[person],()=>assert.rejects(update(row,{target_date:'2020-01-01'}),/Target date/))
    await asUser(people[person],()=>assert.rejects(db.query('SELECT * FROM public.save_engagement_item_single($1,$2,$3,$4)',[engagement,row.id,row.version,'{}']),/permission denied/))
  }
  // Unchanged legacy/canonical selections are accepted without dropping co-assignees.
  row=await asUser(people.peer,()=>update(row,{assignee_id:row.assignee_id,status:'In-Testing'}))
  row=await asUser(people.member,()=>update(row,{assignee_ids:[people.peer,people.member],status:'Completed'}))
  assert.deepEqual((await db.query('SELECT * FROM public.team_members ORDER BY id')).rows,membershipBefore)
  assert.deepEqual((await db.query('SELECT user_id FROM public.engagement_item_assignees WHERE item_id=$1 ORDER BY user_id',[row.id])).rows.map(r=>r.user_id),[people.member,people.peer])
  for(const person of ['outsider','strideAdmin','pending','firstLogin']) await asUser(people[person],()=>assert.rejects(update(row,{title:'Forbidden'}),/Only this Build Team/))
  // Even an existing assignment does not bypass approval or first-login requirements.
  for(const person of ['pending','firstLogin']){
    await db.query('INSERT INTO public.engagement_item_assignees(item_id,user_id) VALUES($1,$2)',[row.id,people[person]])
    await asUser(people[person],()=>assert.rejects(update(row,{status:'Closed'}),/Only this Build Team/))
    await db.query('DELETE FROM public.engagement_item_assignees WHERE item_id=$1 AND user_id=$2',[row.id,people[person]])
  }
  await db.query('UPDATE public.teams SET is_active=false WHERE id=$1',[engagement])
  await asUser(people.member,()=>assert.rejects(update(row,{status:'Closed'}),/archived/))
  await db.query('UPDATE public.teams SET is_active=true WHERE id=$1',[engagement])
  const reassigned=await asUser(people.admin,()=>update(row,{assignee_ids:[people.peer]}))
  await asUser(people.member,()=>assert.rejects(update(reassigned,{status:'Closed'}),/Only current assignees/))
  await asUser(people.peer,()=>update(reassigned,{status:'Closed'}))
})

test('client payload keeps IDs server-owned and maps legacy Board task types to Time bound tasks',async()=>{
  assert.equal(getTaskTypeLabel('assignment'),'Time bound tasks')
  assert.equal(getTaskTypeLabel('exploration/other'),'Exploration/Other')
  assert.equal(isEngagementSpace({lab_id:stellar,category:'general'}),false)
  assert.equal(isEngagementSpace({lab_id:stellar,category:'paid'}),true)
  let payload
  const client={rpc:async(name,args)=>{payload={name,args};return{data:{id:'saved'}}}}
  await saveEngagementItem(client,engagement,fields({item_number:123,created_by:'forged',parent_id:'ignored'}))
  assert(!Object.hasOwn(payload.args.p_changes,'item_number'));assert(!Object.hasOwn(payload.args.p_changes,'created_by'))
  assert.equal(payload.args.p_changes.parent_id,null)
  await assert.rejects(saveEngagementItem(client,engagement,fields({item_type:'Sub-Task'})),/requires a parent/)
  assert.deepEqual(Object.keys(ENGAGEMENT_SKILLS),['AI Platform & Runtime','Backend','Data & Databases','Frontend'])
  const rows=Array.from({length:501},(_,n)=>({id:n}))
  const query={select(){return this},eq(){return this},order(){return this},range(start,end){return{data:rows.slice(start,end+1)}}}
  assert.equal((await fetchEngagementItems({from:()=>query},engagement)).length,501)
})

test('deleting an engagement still cascades its features, Sub-Tasks and progress notes',async()=>{
  const space=id(107)
  await db.query("INSERT INTO public.teams VALUES($1,'Temporary engagement',$2,'paid',true)",[space,stellar])
  const feature=await asUser(people.admin,()=>save({},null,space))
  const sub=await asUser(people.admin,()=>save({item_type:'Sub-Task',parent_id:feature.id,assignee_id:people.member},null,space))
  await asUser(people.member,()=>db.query('SELECT * FROM public.post_engagement_update($1,$2)',[sub.id,'A note']))
  await db.query('DELETE FROM public.teams WHERE id=$1',[space])
  assert.equal((await db.query('SELECT id FROM public.engagement_items WHERE team_id=$1',[space])).rows.length,0)
  assert.equal((await db.query('SELECT id FROM public.engagement_item_updates WHERE item_id=$1',[sub.id])).rows.length,0)
})

test('existing single assignments survive migration and multiple assignees each gain membership and update access',async()=>{
  const original=(await db.query('SELECT * FROM public.engagement_items WHERE id=$1',[legacyItem.id])).rows[0]
  assert.equal(original.assignee_id,people.member);assert.equal(original.version,legacyItem.version)
  assert.deepEqual((await db.query('SELECT user_id FROM public.engagement_item_assignees WHERE item_id=$1',[legacyItem.id])).rows.map(row=>row.user_id),[people.member])
  const row=await asUser(people.admin,()=>save({assignee_ids:[people.member,people.peer,people.member]},null,second))
  const assigned=(await db.query('SELECT user_id FROM public.engagement_item_assignees WHERE item_id=$1 ORDER BY user_id',[row.id])).rows.map(row=>row.user_id)
  assert.deepEqual(assigned,[people.member,people.peer])
  for(const user of [people.member,people.peer]){
    assert.equal((await db.query('SELECT id FROM public.team_members WHERE team_id=$1 AND user_id=$2',[second,user])).rows.length,1)
    await asUser(user,()=>db.query('SELECT * FROM public.post_engagement_update($1,$2)',[row.id,'Shared assignment progress']))
  }
  await asUser(people.admin,()=>assert.rejects(db.query('SELECT * FROM public.post_engagement_update($1,$2)',[row.id,'Not assigned']),/assigned person/))
  await asUser(people.member,async()=>{
    await assert.rejects(db.query('DELETE FROM public.engagement_item_assignees WHERE item_id=$1',[row.id]),/permission denied/)
    await assert.rejects(db.query('SELECT * FROM public.save_engagement_item_single($1,$2,$3,$4)',[second,row.id,row.version,JSON.stringify({assignee_id:people.member})]),/permission denied/)
  })
  await asUser(people.strideAdmin,async()=>assert.equal((await db.query('SELECT user_id FROM public.engagement_item_assignees WHERE item_id=$1',[row.id])).rows.length,0))
  const changed=await asUser(people.admin,()=>update(row,{assignee_ids:[people.peer]}))
  await asUser(people.member,()=>assert.rejects(db.query('SELECT * FROM public.post_engagement_update($1,$2)',[row.id,'Removed assignee']),/assigned person/))
  await asUser(people.peer,()=>db.query('SELECT * FROM public.post_engagement_update($1,$2)',[row.id,'Still assigned']))
  const cleared=await asUser(people.admin,()=>update(changed,{assignee_ids:[]}))
  assert.equal(cleared.assignee_id,null)
  assert.equal((await db.query('SELECT user_id FROM public.engagement_item_assignees WHERE item_id=$1',[row.id])).rows.length,0)
  assert.equal((await db.query('SELECT id FROM public.engagement_item_updates WHERE item_id=$1',[row.id])).rows.length,3)
})

test('invalid multi-assignee saves are atomic and older clients cannot silently remove co-assignees',async()=>{
  const space=id(108)
  await db.query("INSERT INTO public.teams VALUES($1,'Atomic assignment test',$2,'paid',true)",[space,stellar])
  await asUser(people.admin,async()=>{
    await assert.rejects(save({assignee_ids:[people.member,people.outsider]},null,space),/approved people/)
    await assert.rejects(save({assignee_ids:[people.pending]},null,space),/approved people/)
    await assert.rejects(save({assignee_ids:null},null,space),/list of assignees/)
    await assert.rejects(save({assignee_ids:[null]},null,space),/valid assignees/)
  })
  assert.equal((await db.query('SELECT id FROM public.team_members WHERE team_id=$1',[space])).rows.length,0)
  assert.equal((await db.query('SELECT id FROM public.engagement_items WHERE team_id=$1',[space])).rows.length,0)
  const row=await asUser(people.admin,()=>save({assignee_ids:[people.member,people.peer]}))
  const edited=await asUser(people.admin,()=>update(row,{assignee_id:row.assignee_id,status:'On-Hold'}))
  assert.equal((await db.query('SELECT user_id FROM public.engagement_item_assignees WHERE item_id=$1',[row.id])).rows.length,2)
  await asUser(people.admin,async()=>{
    await assert.rejects(update(edited,{assignee_id:people.peer}),/updated Assignments screen/)
    await assert.rejects(update(row,{assignee_ids:[people.member]}),/edited by someone else/)
  })
})
