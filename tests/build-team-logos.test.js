import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { PGlite } from '@electric-sql/pglite'
import { compressBuildTeamLogo, saveBuildTeamLogo, logoObjectPath, MAX_LOGO_BYTES, LOGO_BUCKET } from '../src/lib/buildTeamLogos.js'

const id=n=>`20000000-0000-4000-8000-${String(n).padStart(12,'0')}`
const lab=id(101),supervisor=id(1),admin=id(2),member=id(3),pending=id(4),firstLogin=id(5)
let db
before(async()=>{
  db=await PGlite.create()
  await db.exec(`CREATE ROLE authenticated; CREATE ROLE anon; CREATE ROLE service_role BYPASSRLS;
    CREATE SCHEMA auth; CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
    GRANT USAGE ON SCHEMA auth TO authenticated,anon;
    CREATE FUNCTION public.account_password_change_required() RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT auth.uid()='${firstLogin}'::uuid $$;
    CREATE TABLE public.users(id uuid PRIMARY KEY,role text,approved_status text);
    CREATE TABLE public.labs(id uuid PRIMARY KEY,name text,logo_url text);
    CREATE SCHEMA storage; GRANT USAGE ON SCHEMA storage TO authenticated,anon;
    CREATE TABLE storage.buckets(id text PRIMARY KEY,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]);
    CREATE TABLE storage.objects(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),bucket_id text REFERENCES storage.buckets(id),name text);
    ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;
    GRANT SELECT,INSERT,UPDATE,DELETE ON storage.objects TO authenticated;
  `)
  for(const [user,role,status]of[[supervisor,'supervisor','approved'],[admin,'admin','approved'],[member,'member','approved'],[pending,'supervisor','pending'],[firstLogin,'supervisor','approved']])await db.query('INSERT INTO public.users VALUES($1,$2,$3)',[user,role,status])
  await db.query("INSERT INTO public.labs VALUES($1,'Stellar','data:image/png;base64,old-image')",[lab])
  const migration=await readFile(new URL('../supabase/migrations/039_cached_build_team_logos.sql',import.meta.url),'utf8')
  await db.exec(migration);await db.exec(migration)
},{timeout:60000})
after(async()=>db?.close())
async function asUser(user,fn){await db.query("SELECT set_config('request.jwt.claim.sub',$1,false)",[user]);await db.exec('SET ROLE authenticated');try{return await fn()}finally{await db.exec('RESET ROLE');await db.query("SELECT set_config('request.jwt.claim.sub','',false)")}}

test('logo files have a public cached bucket, upload size/type limits, and approved supervisor-only writes',async()=>{
  const bucket=(await db.query('SELECT * FROM storage.buckets')).rows[0]
  assert.equal(bucket.public,true);assert.equal(Number(bucket.file_size_limit),MAX_LOGO_BYTES)
  assert.deepEqual(bucket.allowed_mime_types,['image/webp','image/png','image/jpeg'])
  const object=`${lab}/${id(201)}.webp`
  for(const user of [admin,member,pending,firstLogin])await asUser(user,()=>assert.rejects(db.query('INSERT INTO storage.objects(bucket_id,name) VALUES($1,$2)',[LOGO_BUCKET,object]),/row-level security/))
  await asUser(supervisor,async()=>{
    for(const invalid of [`${id(999)}/${id(201)}.webp`,`${lab}/../forged.webp`,`${lab}/${id(201)}.svg`])await assert.rejects(db.query('INSERT INTO storage.objects(bucket_id,name) VALUES($1,$2)',[LOGO_BUCKET,invalid]),/row-level security/)
    await db.query('INSERT INTO storage.objects(bucket_id,name) VALUES($1,$2)',[LOGO_BUCKET,object])
    assert.equal((await db.query('SELECT * FROM storage.objects')).rows.length,1)
    assert.equal((await db.query("UPDATE storage.objects SET name='overwrite' RETURNING id")).rows.length,0)
    await db.query('DELETE FROM storage.objects WHERE name=$1',[object])
  })
})

test('database accepts small HTTPS references and rejects new embedded or oversized logo values',async()=>{
  await assert.rejects(db.query('UPDATE public.labs SET logo_url=$1 WHERE id=$2',['data:image/png;base64,new-image',lab]),/compressed logo file/)
  await assert.rejects(db.query('UPDATE public.labs SET logo_url=$1 WHERE id=$2',[`https://example.com/${'x'.repeat(2048)}`,lab]),/compressed logo file/)
  await db.query('UPDATE public.labs SET logo_url=$1 WHERE id=$2',['https://example.com/logo.webp',lab])
  assert.equal((await db.query('SELECT logo_url FROM public.labs WHERE id=$1',[lab])).rows[0].logo_url,'https://example.com/logo.webp')
})

test('logo processing preserves aspect ratio, bounds dimensions and releases decoded image memory',async()=>{
  let closed=false,drawing
  const bitmap={width:2000,height:1000,close(){closed=true}}
  const canvas={getContext(){return{drawImage(...args){drawing=args}}},toBlob(fn,type){fn(new Blob(['optimized'],{type}))}}
  const result=await compressBuildTeamLogo(new Blob(['input'],{type:'image/png'}),{decode:async()=>bitmap,makeCanvas:()=>canvas})
  assert.equal(canvas.width,256);assert.equal(canvas.height,128);assert.equal(result.type,'image/webp');assert(closed)
  assert.equal(drawing[0],bitmap)
  await assert.rejects(compressBuildTeamLogo(new Blob(['svg'],{type:'image/svg+xml'})),/PNG, JPEG or WebP/)
  await assert.rejects(compressBuildTeamLogo(new Blob([new Uint8Array(6*1024*1024)],{type:'image/png'})),/smaller than 5 MB/)
})

const base='https://project.supabase.co/storage/v1/object/public/build-team-logos/'
function mockClient({saveError=null,currentError=null,currentUrl=null,cleanupError=null}={}){
  const calls=[]
  const bucket={upload:async(path,blob,options)=>{calls.push({action:'upload',path,blob,options});return{error:null}},getPublicUrl:path=>({data:{publicUrl:base+path}}),remove:async(paths)=>{calls.push({action:'remove',paths});return{error:cleanupError}}}
  const client={storage:{from:name=>{assert.equal(name,LOGO_BUCKET);return bucket}},from:()=>({update(value){calls.push({action:'save',value});return{eq(){return this},select(){return this},single:async()=>({data:saveError?null:{id:lab},error:saveError})}},select(){return{eq(){return this},single:async()=>({data:{logo_url:currentUrl},error:currentError})}}})}
  return{client,calls}
}
test('uploads use immutable year-cached filenames and store only the URL before removing the old object',async()=>{
  const {client,calls}=mockClient(),objectId=id(202),previousUrl=base+`${lab}/${id(201)}.webp`
  const result=await saveBuildTeamLogo(client,lab,new Blob(['small'],{type:'image/webp'}),{objectId,previousUrl})
  assert.equal(calls[0].options.cacheControl,'31536000');assert.equal(calls[0].options.upsert,false)
  assert.deepEqual(calls[1].value,{logo_url:base+`${lab}/${objectId}.webp`})
  assert.equal(calls[2].action,'remove');assert.equal(result.cleanupFailed,false)
  assert.equal(logoObjectPath(client,'data:image/png;base64,old',lab),null)
  assert.equal(logoObjectPath(client,base+`${id(999)}/${id(201)}.webp`,lab),null)
})
test('failed saves clean only confirmed-unused uploads and ambiguous responses preserve the referenced file',async()=>{
  const error=new Error('Save failed'),objectId=id(202),url=base+`${lab}/${objectId}.png`
  const failed=mockClient({saveError:error})
  await assert.rejects(saveBuildTeamLogo(failed.client,lab,new Blob(['small'],{type:'image/png'}),{objectId}),/Save failed/)
  assert.equal(failed.calls.at(-1).action,'remove')
  const ambiguous=mockClient({saveError:error,currentUrl:url})
  assert.equal((await saveBuildTeamLogo(ambiguous.client,lab,new Blob(['small'],{type:'image/png'}),{objectId})).url,url)
  assert(!ambiguous.calls.some(call=>call.action==='remove'))
})
