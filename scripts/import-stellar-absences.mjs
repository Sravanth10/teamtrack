import ExcelJS from 'exceljs'
import { createHash } from 'node:crypto'
import { readFile, writeFile, mkdir } from 'node:fs/promises'
import { adminClient } from './check-provisioning-access.mjs'
import { managementQuery } from './supabase-management.mjs'
import { buildAbsenceImport, insertAbsenceReportsSql } from './lib/absence-import.mjs'

async function checked(request) { const { data, error } = await request; if (error) throw new Error(error.message); return data }
try {
  const workbookPath = 'docs/Employees_Leaves_WFOs.xlsx'
  const bytes = await readFile(workbookPath)
  const digest = createHash('sha256').update(bytes).digest('hex')
  const workbook = new ExcelJS.Workbook()
  await workbook.xlsx.load(bytes)
  const value = cell => cell.value instanceof Date ? cell.value.toISOString() : cell.value?.richText ? cell.value.richText.map(part => part.text).join('') : cell.value && typeof cell.value === 'object' ? cell.value.result ?? cell.value.text ?? null : cell.value
  const sheets = workbook.worksheets.filter(sheet => ['leaves','WFOs'].includes(sheet.name)).map(sheet => {
    const rows = []
    for (let n=1;n<=sheet.rowCount;n++) {
      const cells = Array.from({length:sheet.columnCount},(_,i)=>value(sheet.getRow(n).getCell(i+1)))
      while (cells.length && cells.at(-1)==null) cells.pop()
      if (cells.some(item=>item!=null && String(item).trim()!=='')) rows.push({row:n,cells})
    }
    return {name:sheet.name,rows}
  })
  if (sheets.length!==2 || sheets.find(sheet=>sheet.name==='leaves')?.rows.length!==181 || sheets.find(sheet=>sheet.name==='WFOs')?.rows.length!==287) throw new Error('The workbook changed from the reviewed 180-leave/286-WFO version; review it before importing.')
  const client=await adminClient()
  const users=await checked(client.from('users').select('id,name,email,employee_id,role,approved_status'))
  const labs=await checked(client.from('labs').select('id,name').ilike('name','Stellar'))
  if(labs.length!==1) throw new Error('Expected one Stellar Build Team.')
  const native=[]
  for(let offset=0;;offset+=500){
    const rows=await checked(client.from('tasks').select('id,created_by,created_at,description,imported_absence_report_id').eq('title','Leave').order('id').range(offset,offset+499))
    native.push(...rows); if(rows.length<500) break
  }
  const reports=buildAbsenceImport({sheets,users,labId:labs[0].id,sourceDigest:digest,existingTasks:native})
  if(reports.length!==466) throw new Error('Expected all 466 reviewed source rows.')
  const existing=await checked(client.from('imported_absence_reports').select('id,source_digest,source_file,import_key,version').eq('source_file','Employees_Leaves_WFOs.xlsx'))
  if(existing.some(row=>row.source_digest!==digest)) throw new Error('A different workbook version was already imported. Refusing to duplicate or overwrite it.')
  const settings=await checked(client.from('absence_email_settings').select('enabled').eq('singleton',true).single())
  if(settings.enabled) throw new Error('Email notifications must remain paused during this historical import.')
  await mkdir('.private/stellar-onboarding',{recursive:true})
  await writeFile('.private/stellar-onboarding/absence-import-plan.json',JSON.stringify({sourceDigest:digest,reports},null,2))
  const summary={total:reports.length,leave:reports.filter(row=>row.absence_type==='leave').length,wfo:reports.filter(row=>row.absence_type==='wfo exception').length,
    needsVerification:reports.filter(row=>row.review_status==='needs_verification').length,alreadyImported:existing.length,sourceDigest:digest}
  if(!process.argv.includes('--execute')) console.log(JSON.stringify({dryRun:true,...summary}))
  else {
    if(createHash('sha256').update(await readFile(workbookPath)).digest('hex')!==digest) throw new Error('Workbook changed during preflight; nothing imported.')
    await managementQuery(insertAbsenceReportsSql(reports))
    const verified=await managementQuery(`SELECT count(*)::integer AS total,count(*) FILTER(WHERE review_status='needs_verification')::integer AS needs_verification,
      count(*) FILTER(WHERE absence_type='leave')::integer AS leaves,count(*) FILTER(WHERE absence_type='wfo exception')::integer AS wfos,
      (SELECT count(*)::integer FROM public.tasks t JOIN public.imported_absence_reports r ON r.id=t.imported_absence_report_id WHERE r.source_digest='${digest}') AS allocated_days
      FROM public.imported_absence_reports WHERE source_digest='${digest}'`,true)
    if(verified[0]?.total!==466) throw new Error('Import count verification failed.')
    await writeFile('.private/stellar-onboarding/absence-import-receipt.json',JSON.stringify({importedAt:new Date().toISOString(),...summary,verified:verified[0]},null,2))
    console.log(JSON.stringify({importCompleted:true,...verified[0],notificationsSent:0,existingAccountRolesPreserved:true}))
  }
}catch(error){console.error('Absence import stopped:',error.message.split('\n')[0]);process.exitCode=1}
