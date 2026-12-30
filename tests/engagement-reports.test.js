import { test } from 'node:test'
import assert from 'node:assert/strict'
import ExcelJS from 'exceljs'
import { fetchEngagementReport, getEngagementReportData } from '../src/lib/engagementReports.js'
import { buildExcelReport } from '../src/lib/reports.js'

const parent={id:'parent',team_id:'a',item_code:'ENG-1',item_type:'Feature',title:'Feature',details:'Plan',status:'New',creation_date:'2026-12-29',target_date:'2027-01-15',engagement:{name:'Client A',is_active:true,lab:{name:'Stellar'}},assignee_ids:['one','two'],assignees:[{id:'one',name:'One',email:'one@example.test',employee_id:'123'},{id:'two',name:'Two',email:'two@example.test',employee_id:'456'}],tech_skills:[{category:'Backend',skill:'Python'}]}
const child={...parent,id:'child',item_code:'ENG-2',item_type:'Sub-Task',parent_id:'parent',title:'Child',dependency_ids:['parent']}
const other={...parent,id:'other',team_id:'b',item_code:'ENG-3',title:'=A1',engagement:{name:'Client B',is_active:false,lab:{name:'Stride'}},assignee_ids:[],assignees:[]}
const note={id:'note',item_id:'child',author_name:'One',created_at:'2026-12-29T12:00:00Z',note:'Progress'}

test('Excel uses one row per item, explicit parent links, every assignee and a separate filtered notes table',async()=>{
  const report=getEngagementReportData([child,other,parent],[note,{...note,id:'hidden',item_id:'unavailable'}])
  const [items,notes]=report.sheets
  const cell=(id,header)=>items.rows.find(row=>row[3]===id)[items.headers.indexOf(header)]
  assert.equal(items.rows.length,3);assert.equal(notes.rows.length,1)
  assert.deepEqual(items.rows.map(row=>row[3]),['ENG-1','ENG-2','ENG-3'])
  assert.equal(cell('ENG-2','Parent ID'),'ENG-1');assert.equal(cell('ENG-2','Parent Name'),'Feature')
  assert.equal(cell('ENG-1','Assignees'),'One\nTwo');assert.equal(cell('ENG-1','Employee IDs'),'123\n456')
  assert.equal(cell('ENG-3','Engagement Status'),'Archived')
  assert.equal(cell('ENG-2','Dependent Features'),'ENG-1')
  assert.equal(cell('ENG-1','Creation Date').toISOString(),'2026-12-29T00:00:00.000Z')
  const workbook=new ExcelJS.Workbook()
  await workbook.xlsx.load(await buildExcelReport(report))
  assert.equal(workbook.worksheets.length,2)
  for(const sheet of workbook.worksheets){
    assert.equal(sheet.views[0].ySplit,1)
    const table=Object.values(sheet.tables)[0].table
    assert(table.columns.every(column=>column.filterButton))
  }
  assert.equal(workbook.worksheets[0].getCell('H4').value,'=A1')
  assert.equal(workbook.worksheets[0].getCell('N2').numFmt,'dd mmm yyyy')
  assert.equal(workbook.worksheets[1].getCell('F2').value,'One')
  assert.equal(workbook.worksheets[1].getCell('H2').value,'Progress')
  // Other existing exports keep their original single-sheet format.
  const legacy=new ExcelJS.Workbook()
  await legacy.xlsx.load(await buildExcelReport({sheetName:'Legacy',headers:['Name'],rows:[['Existing report']]}))
  assert.equal(legacy.worksheets.length,1)
  assert.equal(legacy.worksheets[0].getCell('A2').value,'Existing report')
  const empty=new ExcelJS.Workbook()
  await empty.xlsx.load(await buildExcelReport(getEngagementReportData([],[])))
  assert.equal(empty.worksheets.length,2)
})

function clientFor({allowed=true,items=[parent,child,other],updates=[note]}={}){
  const calls=[]
  return{calls,
    async rpc(name,args){calls.push({rpc:name,args});return{data:allowed}},
    from(table){
      const call={table,filters:[],ranges:[],orders:[]};calls.push(call)
      return{select(){return this},order(...order){call.orders.push(order);return this},eq(key,value){call.filters.push([key,value]);return this},in(key,values){call.ids=values;return this},async range(start,end){
        call.ranges.push([start,end])
        let rows=table==='engagement_items'?items:updates.filter(row=>call.ids.includes(row.item_id))
        for(const [key,value] of call.filters)rows=rows.filter(row=>row[key]===value)
        return{data:rows.slice(start,end+1)}
      }}
    }
  }
}

test('current export scopes to the engagement and staff permission is checked before any data read',async()=>{
  const client=clientFor()
  const report=await fetchEngagementReport(client,{teamId:'a'})
  assert.equal(report.sheets[0].rows.length,2)
  assert.deepEqual(client.calls[0],{rpc:'can_access_engagement',args:{p_team_id:'a',p_manage:true}})
  assert.deepEqual(client.calls[1].filters,[['team_id','a']])
  const denied=clientFor({allowed:false})
  await assert.rejects(fetchEngagementReport(denied,{teamId:'a',allEngagements:true}),/Only supervisors and lead admins/)
  assert.equal(denied.calls.length,1)
})

test('across-engagement export paginates all RLS-visible items and notes without child relation truncation',async()=>{
  const items=Array.from({length:501},(_,n)=>({...parent,id:`item-${n}`,item_code:`ENG-${n}`}))
  const updates=Array.from({length:501},(_,n)=>({...note,id:`note-${n}`,item_id:'item-0'}))
  const client=clientFor({items,updates})
  const report=await fetchEngagementReport(client,{teamId:'a',allEngagements:true})
  assert.equal(report.sheets[0].rows.length,501);assert.equal(report.sheets[1].rows.length,501)
  assert.deepEqual(client.calls[1].filters,[])
  assert.deepEqual(client.calls[1].ranges,[[0,499],[500,999]])
  assert.equal(client.calls.filter(call=>call.table==='engagement_item_updates').length,7)
  assert(client.calls.filter(call=>call.ids).every(call=>call.ids.length<=100))
})
