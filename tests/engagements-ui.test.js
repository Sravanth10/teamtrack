import assert from 'node:assert/strict'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import { test } from 'node:test'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { transformSync } from 'esbuild'
import * as engagements from '../src/lib/engagements.js'
import { toDateKey } from '../src/lib/utils.js'

const require=createRequire(import.meta.url)
let context
const react={...React,useState(initial){
  const key=context.names[context.index++]
  if(!Object.hasOwn(context.states,key))context.states[key]=typeof initial==='function'?initial():initial
  return[context.states[key],value=>{context.states[key]=typeof value==='function'?value(context.states[key]):value}]
},useEffect(fn){context.effects.push(fn)},useCallback(fn){return fn},useRef(value){return{current:value}}}
const client={
  async rpc(name,args){context.calls.push({name,args});return {data:name==='can_access_engagement'?context.allowed:name==='get_engagement_assignees'?context.assignees:name==='post_engagement_update'?{id:'note-new',author_name:'Server author',note:args.p_note,created_at:'2026-12-24T12:00:00Z'}:{id:'saved'},error:null}},
  from(table){return{select(){return this},eq(){return this},order(){return this},range(start,end){return Promise.resolve({data:(table==='engagement_items'?context.items:context.notes).slice(start,end+1),error:null})}}}
}
const load=path=>{
  const source=fs.readFileSync(new URL(path,import.meta.url),'utf8'),module={exports:{}}
  new Function('require','module','exports',transformSync(source,{loader:'jsx',format:'cjs'}).code)(name=>{
    if(name==='react')return react
    if(name.endsWith('/supabaseClient'))return{supabase:client}
    if(name.endsWith('/engagements'))return engagements
    if(name.endsWith('/engagementReports'))return{fetchEngagementReport:async(_client,scope)=>{
      context.exportScopes.push(scope)
      if(context.exportError)throw new Error(context.exportError)
      return{sheets:[]}
    }}
    if(name.endsWith('/reports'))return{downloadExcelReport:async report=>context.downloads.push(report)}
    if(name.endsWith('/utils'))return{toDateKey}
    if(name.startsWith('./Engagement'))return{default:()=>null,__esModule:true}
    return require(name)
  },module,module.exports)
  return{component:module.exports.default,names:[...source.matchAll(/const \[([a-zA-Z]\w*),[^\]]+\] = useState/g)].map(match=>match[1])}
}
const assignments=load('../src/components/engagements/EngagementAssignments.jsx')
const form=load('../src/components/engagements/EngagementItemForm.jsx')
const updates=load('../src/components/engagements/EngagementUpdates.jsx')
const exportButton=load('../src/components/engagements/EngagementExportButton.jsx')
const team={id:'engagement',lab_id:'stellar',category:'paid',is_active:true}
const profile={id:'member',role:'member'}
const item={...engagements.emptyEngagementItem(),id:'item',item_number:1,item_code:'ENG-1',title:'Feature name',details:'Feature details',creation_date:'2026-12-24',target_date:'2027-01-15',version:2,assignee_ids:['member'],assignee_id:'member',assignee:{name:'Member Name',employee_id:'123'}}
function setup(view,states={}){context={names:view.names,index:0,states,effects:[],calls:[],items:[item],notes:[],assignees:[{id:'member',name:'Member Name',employee_id:'123'}],allowed:false,exportScopes:[],downloads:[]}}
function render(view,props){context.index=0;context.effects=[];return view.component(props)}
function find(node,predicate){if(!node||typeof node!=='object')return null;if(predicate(node))return node;for(const child of React.Children.toArray(node.props?.children)){const found=find(child,predicate);if(found)return found}return null}
function text(node){if(typeof node==='string'||typeof node==='number')return String(node);return React.Children.toArray(node?.props?.children).map(text).join('')}
const field=(tree,label,type)=>find(find(tree,node=>node.type==='label'&&React.Children.toArray(node.props.children).filter(child=>typeof child==='string').join('').trim().replace(/\s*\*$/,'')===label),node=>node.type===type)

test('Assignments displays all eight tabs with only Features & tasks active and other sections marked for later',()=>{
  setup(assignments,{loading:false,items:[item]})
  let tree=render(assignments,{team,profile})
  const html=renderToStaticMarkup(tree)
  for(const tab of engagements.ASSIGNMENT_TABS)assert(html.includes(tab.replaceAll('&','&amp;')))
  assert(html.includes('Feature name'));assert(!html.includes('Add Feature / Task'))
  find(tree,node=>node.props?.role==='tab'&&node.props.children==='Summary').props.onClick()
  tree=render(assignments,{team,profile})
  assert(renderToStaticMarkup(tree).includes('This section will be added later.'))
  assert(!renderToStaticMarkup(tree).includes('Feature name'))
})

test('staff can create and edit; current assignees can edit only their own items, with archives read-only',()=>{
  for(const [canManage,viewer,canEdit] of [[true,profile,true],[false,profile,true],[false,{id:'peer'},false]]){
    setup(assignments,{loading:false,items:[item],canManage})
    const tree=render(assignments,{team,profile:viewer})
    assert.equal(Boolean(find(tree,node=>node.type==='button'&&text(node)==='Add Feature / Task')),canManage)
    assert.equal(Boolean(find(tree,node=>node.type==='button'&&text(node)==='Edit')),canEdit)
    assert.equal(Boolean(find(tree,node=>typeof node.type==='function'&&node.props?.team===team&&Object.hasOwn(node.props,'disabled'))),canManage)
    find(tree,node=>node.type==='button'&&text(node)==='Updates').props.onClick()
    assert.equal(context.states.updatesItem.id,item.id)
  }
  setup(assignments,{loading:false,items:[item],canManage:true})
  const tree=render(assignments,{team:{...team,is_active:false},profile})
  assert.equal(find(tree,node=>node.type==='button'&&text(node)==='Add Feature / Task').props.disabled,true)
  assert.equal(find(tree,node=>node.type==='button'&&text(node)==='Edit').props.disabled,true)
})

test('Excel download icon offers current/all scopes, names files, and shows failures without downloading',async()=>{
  for(const allEngagements of [false,true]){
    setup(exportButton)
    const props={team:{...team,name:'Client / A'}}
    let tree=render(exportButton,props)
    assert.equal(find(tree,node=>node.props?.['aria-label']==='Excel export options'),null)
    find(tree,node=>node.props?.['aria-label']==='Download tasks and features Excel').props.onClick()
    tree=render(exportButton,props)
    assert(find(tree,node=>node.type==='button'&&text(node)==='Current engagement'))
    assert(find(tree,node=>node.type==='button'&&text(node)==='Across all engagements'))
    await find(tree,node=>node.type==='button'&&text(node)===(allEngagements?'Across all engagements':'Current engagement')).props.onClick()
    assert.deepEqual(context.exportScopes,[{teamId:team.id,allEngagements}])
    assert.equal(context.downloads.length,1)
    assert(context.downloads[0].filename.includes(allEngagements?'all_engagements':'Client_A'))
    assert(context.downloads[0].filename.endsWith('.xlsx'))
    assert.equal(context.states.open,false)
  }
  setup(exportButton,{open:true})
  context.exportError='Connection failed'
  let tree=render(exportButton,{team})
  await find(tree,node=>node.type==='button'&&text(node)==='Current engagement').props.onClick()
  tree=render(exportButton,{team})
  assert(text(find(tree,node=>node.props?.role==='alert')).includes('Connection failed'))
  assert.equal(context.downloads.length,0)
  assert.equal(context.states.exporting,false)
})

test('assignment filters search IDs or people and Assigned to me isolates the current assignee',()=>{
  setup(assignments,{loading:false,items:[item,{...item,id:'other',item_code:'ENG-2',assignee_ids:['peer'],assignee_id:'peer',title:'Peer task'}]})
  let tree=render(assignments,{team,profile})
  assert.equal(find(tree,node=>node.type==='input'&&node.props.type==='search'),null)
  find(tree,node=>node.props?.['aria-label']==='Filter assignment items').props.onClick()
  tree=render(assignments,{team,profile})
  field(tree,'Assigned to me','input').props.onChange({target:{checked:true}})
  tree=render(assignments,{team,profile})
  assert(!renderToStaticMarkup(tree).includes('Peer task'))
  find(tree,node=>node.type==='input'&&node.props.type==='search').props.onChange({target:{value:'ENG-2'}})
  tree=render(assignments,{team,profile})
  assert(renderToStaticMarkup(tree).includes('No matching assignment items.'))
  find(tree,node=>node.props?.['aria-label']==='Close assignment filters').props.onClick()
  tree=render(assignments,{team,profile})
  assert.equal(find(tree,node=>node.type==='input'&&node.props.type==='search'),null)
  assert(renderToStaticMarkup(tree).includes('No matching assignment items.'))
  assert(renderToStaticMarkup(tree).includes('Active filters: '))
  find(tree,node=>node.props?.['aria-label']==='Filter assignment items').props.onClick()
  tree=render(assignments,{team,profile})
  find(tree,node=>node.type==='button'&&text(node)==='Clear filters').props.onClick()
  tree=render(assignments,{team,profile})
  assert(renderToStaticMarkup(tree).includes('Peer task'))
  assert.equal(context.states.onlyMine,false)
  assert.equal(context.states.search,'')
})

test('Sub-Tasks appear inside collapsible parent groups and keep their own edit, update and details actions',()=>{
  const parent={...item,id:'parent',item_code:'ENG-10',title:'Parent work',item_type:'Task'}
  const child={...item,id:'child',item_code:'ENG-11',title:'Nested work',item_type:'Sub-Task',parent_id:'parent'}
  setup(assignments,{loading:false,items:[child,parent],canManage:true})
  let tree=render(assignments,{team,profile})
  let panel=find(tree,node=>node.props?.id==='assignment-children-parent')
  assert(panel)
  assert(text(panel).includes('Nested work'))
  const html=renderToStaticMarkup(tree)
  assert(html.indexOf('Parent work')<html.indexOf('Nested work'))
  assert(!html.includes('Parent:'))
  find(panel,node=>node.props?.['aria-label']==='Edit ENG-11').props.onClick()
  assert.equal(context.states.editor.item.id,'child')
  find(panel,node=>node.props?.['aria-label']==='Updates for ENG-11').props.onClick()
  assert.equal(context.states.updatesItem.id,'child')
  find(panel,node=>node.type==='button'&&text(node)==='More details').props.onClick()
  tree=render(assignments,{team,profile})
  assert(find(tree,node=>node.props?.id==='assignment-details-child'))
  find(tree,node=>node.props?.['aria-label']==='Collapse sub-tasks of ENG-10').props.onClick()
  tree=render(assignments,{team,profile})
  assert.equal(find(tree,node=>node.props?.id==='assignment-children-parent'),null)
  find(tree,node=>node.props?.['aria-label']==='Expand sub-tasks of ENG-10').props.onClick()
  tree=render(assignments,{team,profile})
  assert(find(tree,node=>node.props?.id==='assignment-children-parent'))
})

test('filtered children retain their parent for context without showing unmatched siblings or hiding matches in collapsed groups',()=>{
  const parent={...item,id:'parent',item_code:'ENG-10',title:'Parent work',assignee_ids:['peer'],assignee_id:'peer'}
  const child={...item,id:'child',item_code:'ENG-11',title:'My nested work',item_type:'Sub-Task',parent_id:'parent'}
  const sibling={...child,id:'sibling',item_code:'ENG-12',title:'Other nested work',assignee_ids:['peer'],assignee_id:'peer'}
  setup(assignments,{loading:false,items:[child,sibling,parent],collapsedParents:['parent'],filtersOpen:true})
  let tree=render(assignments,{team,profile})
  field(tree,'Assigned to me','input').props.onChange({target:{checked:true}})
  tree=render(assignments,{team,profile})
  let html=renderToStaticMarkup(tree)
  assert(html.includes('Parent work'));assert(html.includes('For context'))
  assert(html.includes('My nested work'));assert(!html.includes('Other nested work'))
  assert(html.includes('1 of 2 sub-tasks'))
  find(tree,node=>node.type==='input'&&node.props.type==='search').props.onChange({target:{value:'ENG-11'}})
  tree=render(assignments,{team,profile})
  assert(find(tree,node=>node.props?.id==='assignment-children-parent'))
  const orphan={...child,id:'orphan',parent_id:'missing'}
  const groups=engagements.groupEngagementItems([orphan,child,parent],[orphan,child])
  assert.deepEqual(groups.map(group=>group.item.id),['orphan','parent'])
  assert.equal(groups[1].isContext,true)
  assert.deepEqual(groups[1].children.map(row=>row.id),['child'])
})

test('item form has generated IDs, required Sub-Task parents and linked skill menus that reset correctly',()=>{
  setup(form)
  const props={team,canManageAssignments:true,item:null,items:[item],assignees:context.assignees,onClose(){},onSaved(){}}
  let tree=render(form,props)
  assert.equal(field(tree,'Task / Feature ID','input').props.readOnly,true)
  assert.equal(find(tree,node=>node.props?.['aria-label']==='Unassigned').props.checked,true)
  field(tree,'Type','select').props.onChange({target:{value:'Sub-Task'}})
  tree=render(form,props)
  assert.equal(field(tree,'Parent Feature / Task','select').props.required,true)
  field(tree,'Skill category','select').props.onChange({target:{value:'Backend'}})
  tree=render(form,props)
  assert(renderToStaticMarkup(field(tree,'Skill','select')).includes('Python'))
  field(tree,'Skill','select').props.onChange({target:{value:'Python'}})
  tree=render(form,props)
  find(tree,node=>node.type==='button'&&text(node)==='Add skill').props.onClick()
  assert.deepEqual(context.states.fields.tech_skills,[{category:'Backend',skill:'Python'}])
  field(tree,'Skill category','select').props.onChange({target:{value:'Frontend'}})
  assert.equal(context.states.skillValue,'')
})

test('staff edit submission sends only editable fields plus the optimistic version',async()=>{
  setup(form,{fields:{...item,additional_info:'Keep existing information',tech_skills:[{category:'Frontend',skill:'React'}]},skillCategory:'Backend',skillValue:'Python'})
  let saved=false,closed=false
  const tree=render(form,{team,canManageAssignments:true,item,items:[item],assignees:[],onSaved(){saved=true},onClose(){closed=true}})
  await find(tree,node=>node.type==='form').props.onSubmit({preventDefault(){}})
  const call=context.calls.find(call=>call.name==='save_engagement_item')
  assert(call,context.states.error);assert.equal(call.args.p_expected_version,2)
  assert(!Object.hasOwn(call.args.p_changes,'item_code'))
  assert.equal(call.args.p_changes.additional_info,'Keep existing information')
  assert.deepEqual(call.args.p_changes.tech_skills,[{category:'Frontend',skill:'React'},{category:'Backend',skill:'Python'}])
  assert(saved&&closed)
})

test('edit replaces Additional info with embedded updates; creating an item keeps Additional info',()=>{
  const props={team,profile,item,items:[item],assignees:[],onSaved(){},onClose(){}}
  setup(form)
  let tree=render(form,props)
  assert.equal(field(tree,'Additional info','textarea'),null)
  const embedded=find(tree,node=>node.props?.embedded===true)
  assert(embedded);assert.equal(embedded.props.item,item);assert.equal(embedded.props.profile,profile)
  assert.equal(embedded.props.readOnly,false)
  embedded.props.onPostingChange(true)
  tree=render(form,props)
  assert.equal(find(tree,node=>node.type==='fieldset').props.disabled,true)
  assert.equal(find(tree,node=>node.props?.['aria-label']==='Close assignment form').props.disabled,true)
  setup(form)
  tree=render(form,{...props,item:null})
  assert(field(tree,'Additional info','textarea'))
  assert.equal(find(tree,node=>node.props?.embedded===true),null)
})

test('embedded updates load shared history and post independently without nested forms or requiring a note for item edits',async()=>{
  const history={id:'past',author_name:'Original author',note:'Earlier progress',created_at:'2026-12-24T10:00:00Z'}
  setup(updates,{note:'  New progress  '})
  context.notes=[history]
  const busy=[]
  const props={item,profile,readOnly:false,embedded:true,onPostingChange:value=>busy.push(value)}
  let tree=render(updates,props)
  context.effects[0]()
  await new Promise(resolve=>setImmediate(resolve))
  tree=render(updates,props)
  const html=renderToStaticMarkup(tree)
  assert(html.includes('Update notes'));assert(html.includes('Earlier progress'));assert(html.includes('Original author'))
  assert(find(tree,node=>node.type==='time'&&node.props.dateTime===history.created_at))
  assert.equal(find(tree,node=>node.props?.role==='dialog'),null)
  assert.equal(find(tree,node=>node.type==='form'),null)
  const textarea=field(tree,'Progress note','textarea')
  assert.equal(textarea.props.required,false)
  const post=find(tree,node=>node.type==='button'&&text(node)==='Post update')
  assert.equal(post.props.type,'button')
  await post.props.onClick({preventDefault(){}})
  assert.deepEqual(context.calls,[{name:'post_engagement_update',args:{p_item_id:item.id,p_note:'New progress'}}])
  assert.deepEqual(busy,[true,false])
  assert.equal(context.states.note,'')
  tree=render(updates,props)
  assert(renderToStaticMarkup(tree).includes('Server author'))
  assert(renderToStaticMarkup(tree).includes('Earlier progress'))
})

test('embedded updates retain assignee/archive permissions and block posting while item details are saving',async()=>{
  for(const [viewer,readOnly,canPost] of [[profile,false,true],[{id:'unassigned'},false,false],[profile,true,false]]){
    setup(updates,{loading:false,note:'Unsaved note'})
    const tree=render(updates,{item,profile:viewer,readOnly,embedded:true,disabled:true})
    const post=find(tree,node=>node.type==='button'&&text(node)==='Post update')
    assert.equal(Boolean(post),canPost)
    if(post){
      assert.equal(post.props.disabled,true)
      await post.props.onClick({preventDefault(){}})
      assert.equal(context.calls.length,0)
    }
  }
})

test('assignee edit forms allow details/status/dates while showing assignees without assignment controls',async()=>{
  setup(form)
  const props={team,item,items:[item],assignees:[],canManageAssignments:false,onSaved(){},onClose(){}}
  let tree=render(form,props)
  assert(renderToStaticMarkup(tree).includes('Member Name'))
  assert.equal(find(tree,node=>node.props?.['aria-label']==='Choose assignees'),null)
  assert.equal(find(tree,node=>String(node.props?.['aria-label']).startsWith('Remove assignee')),null)
  field(tree,'Task / Feature name','input').props.onChange({target:{value:'Revised feature'}})
  field(tree,'Details','textarea').props.onChange({target:{value:'Revised details'}})
  field(tree,'Status','select').props.onChange({target:{value:'Completed'}})
  field(tree,'Target date','input').props.onChange({target:{value:'2027-02-01'}})
  tree=render(form,props)
  await find(tree,node=>node.type==='form').props.onSubmit({preventDefault(){}})
  const call=context.calls.find(call=>call.name==='save_engagement_item')
  assert(call,context.states.error)
  assert.equal(call.args.p_changes.title,'Revised feature')
  assert.equal(call.args.p_changes.status,'Completed')
  assert.equal(call.args.p_changes.target_date,'2027-02-01')
  assert(!Object.hasOwn(call.args.p_changes,'assignee_ids'))
  assert(!Object.hasOwn(call.args.p_changes,'assignee_id'))
})

test('staff can select multiple people, preserve their selections on save, or clear to Unassigned',async()=>{
  setup(form)
  context.assignees=[{id:'member',name:'Member Name',employee_id:'123'},{id:'peer',name:'Peer Name',employee_id:'456'}]
  const props={team,canManageAssignments:true,item:null,items:[],assignees:context.assignees,onSaved(){},onClose(){}}
  let tree=render(form,props)
  for(const name of ['Member Name (123)','Peer Name (456)']){
    find(find(tree,node=>node.type==='label'&&text(node)===name),node=>node.type==='input').props.onChange({target:{checked:true}})
    tree=render(form,props)
  }
  assert.deepEqual(context.states.fields.assignee_ids,['member','peer'])
  assert.equal(find(tree,node=>node.props?.['aria-label']==='Unassigned').props.checked,false)
  assert(renderToStaticMarkup(tree).includes('2 people selected'))
  field(tree,'Task / Feature name','input').props.onChange({target:{value:'Shared work'}})
  field(tree,'Details','textarea').props.onChange({target:{value:'Two people collaborate'}})
  field(tree,'Target date','input').props.onChange({target:{value:'2099-01-01'}})
  tree=render(form,props)
  await find(tree,node=>node.type==='form').props.onSubmit({preventDefault(){}})
  const call=context.calls.find(call=>call.name==='save_engagement_item')
  assert(call,context.states.error);assert.deepEqual(call.args.p_changes.assignee_ids,['member','peer'])
  assert(!Object.hasOwn(call.args.p_changes,'assignee_id'))
  find(tree,node=>node.props?.['aria-label']==='Unassigned').props.onChange({target:{checked:true}})
  tree=render(form,props)
  assert.deepEqual(context.states.fields.assignee_ids,[])
})

test('shared rows display all assignees and search/mine filters include secondary people',()=>{
  const shared={...item,assignee_ids:['peer','member','third'],assignee_id:'peer',assignees:[{id:'peer',name:'Peer Name',employee_id:'456'},{id:'member',name:'Member Name',employee_id:'123'},{id:'third',name:'Third Name',employee_id:'789'}]}
  setup(assignments,{loading:false,items:[shared],filtersOpen:true})
  let tree=render(assignments,{team,profile})
  const html=renderToStaticMarkup(tree)
  assert(html.includes('Peer Name'));assert(html.includes('Member Name'));assert(html.includes('+1 more'))
  field(tree,'Assigned to me','input').props.onChange({target:{checked:true}})
  tree=render(assignments,{team,profile})
  assert(renderToStaticMarkup(tree).includes('Feature name'))
  find(tree,node=>node.type==='input'&&node.props.type==='search').props.onChange({target:{value:'789'}})
  tree=render(assignments,{team,profile})
  assert(renderToStaticMarkup(tree).includes('Feature name'))
})

test('assignees post dated text notes without supplying author identity; others only read history',async()=>{
  const sharedItem={...item,assignee_ids:['member','peer']}
  for(const [viewer,readOnly,canPost] of [[profile,false,true],[{id:'peer'},false,true],[{id:'unassigned'},false,false],[profile,true,false]]){
    setup(updates,{loading:false,updates:[{id:'past',author_name:'Original author',note:'Earlier progress',created_at:'2026-12-24T10:00:00Z'}],note:'New progress'})
    let tree=render(updates,{item:sharedItem,profile:viewer,readOnly,onClose(){}})
    assert(renderToStaticMarkup(tree).includes('Earlier progress'))
    const noteForm=find(tree,node=>node.type==='form')
    assert.equal(Boolean(noteForm),canPost)
    if(canPost){
      await noteForm.props.onSubmit({preventDefault(){}})
      assert.deepEqual(context.calls[0],{name:'post_engagement_update',args:{p_item_id:'item',p_note:'New progress'}})
      tree=render(updates,{item:sharedItem,profile:viewer,readOnly,onClose(){}})
      assert(renderToStaticMarkup(tree).includes('Server author'))
    }
  }
})
