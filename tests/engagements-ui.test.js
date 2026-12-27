import assert from 'node:assert/strict'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import { test } from 'node:test'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { transformSync } from 'esbuild'
import * as engagements from '../src/lib/engagements.js'

const require=createRequire(import.meta.url)
let context
const react={...React,useState(initial){
  const key=context.names[context.index++]
  if(!Object.hasOwn(context.states,key))context.states[key]=typeof initial==='function'?initial():initial
  return[context.states[key],value=>{context.states[key]=typeof value==='function'?value(context.states[key]):value}]
},useEffect(fn){context.effects.push(fn)},useCallback(fn){return fn}}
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
    if(name.startsWith('./Engagement'))return{default:()=>null,__esModule:true}
    return require(name)
  },module,module.exports)
  return{component:module.exports.default,names:[...source.matchAll(/const \[([a-zA-Z]\w*),[^\]]+\] = useState/g)].map(match=>match[1])}
}
const assignments=load('../src/components/engagements/EngagementAssignments.jsx')
const form=load('../src/components/engagements/EngagementItemForm.jsx')
const updates=load('../src/components/engagements/EngagementUpdates.jsx')
const team={id:'engagement',lab_id:'stellar',category:'paid',is_active:true}
const profile={id:'member',role:'member'}
const item={...engagements.emptyEngagementItem(),id:'item',item_number:1,item_code:'ENG-1',title:'Feature name',details:'Feature details',creation_date:'2026-12-24',target_date:'2027-01-15',version:2,assignee_id:'member',assignee:{name:'Member Name',employee_id:'123'}}
function setup(view,states={}){context={names:view.names,index:0,states,effects:[],calls:[],items:[item],notes:[],assignees:[{id:'member',name:'Member Name',employee_id:'123'}],allowed:false}}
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

test('only permitted staff see add/edit controls, while archived engagements keep updates readable',()=>{
  for(const canManage of [true,false]){
    setup(assignments,{loading:false,items:[item],canManage})
    const tree=render(assignments,{team,profile})
    assert.equal(Boolean(find(tree,node=>node.type==='button'&&text(node)==='Add Feature / Task')),canManage)
    assert.equal(Boolean(find(tree,node=>node.type==='button'&&text(node)==='Edit')),canManage)
    find(tree,node=>node.type==='button'&&text(node)==='Updates').props.onClick()
    assert.equal(context.states.updatesItem.id,item.id)
  }
  setup(assignments,{loading:false,items:[item],canManage:true})
  const tree=render(assignments,{team:{...team,is_active:false},profile})
  assert.equal(find(tree,node=>node.type==='button'&&text(node)==='Add Feature / Task').props.disabled,true)
  assert.equal(find(tree,node=>node.type==='button'&&text(node)==='Edit').props.disabled,true)
})

test('assignment filters search IDs or people and Assigned to me isolates the current assignee',()=>{
  setup(assignments,{loading:false,items:[item,{...item,id:'other',item_code:'ENG-2',assignee_id:'peer',title:'Peer task'}]})
  let tree=render(assignments,{team,profile})
  field(tree,'Assigned to me','input').props.onChange({target:{checked:true}})
  tree=render(assignments,{team,profile})
  assert(!renderToStaticMarkup(tree).includes('Peer task'))
  find(tree,node=>node.type==='input'&&node.props.type==='search').props.onChange({target:{value:'ENG-2'}})
  tree=render(assignments,{team,profile})
  assert(renderToStaticMarkup(tree).includes('No matching assignment items.'))
})

test('item form has generated IDs, required Sub-Task parents and linked skill menus that reset correctly',()=>{
  setup(form)
  const props={team,item:null,items:[item],assignees:context.assignees,onClose(){},onSaved(){}}
  let tree=render(form,props)
  assert.equal(field(tree,'Task / Feature ID','input').props.readOnly,true)
  assert.equal(field(tree,'Assigned to','select').props.value,'')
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
  setup(form,{fields:{...item,tech_skills:[{category:'Frontend',skill:'React'}]},skillCategory:'Backend',skillValue:'Python'})
  let saved=false,closed=false
  const tree=render(form,{team,item,items:[item],assignees:[],onSaved(){saved=true},onClose(){closed=true}})
  await find(tree,node=>node.type==='form').props.onSubmit({preventDefault(){}})
  const call=context.calls.find(call=>call.name==='save_engagement_item')
  assert(call,context.states.error);assert.equal(call.args.p_expected_version,2)
  assert(!Object.hasOwn(call.args.p_changes,'item_code'))
  assert.deepEqual(call.args.p_changes.tech_skills,[{category:'Frontend',skill:'React'},{category:'Backend',skill:'Python'}])
  assert(saved&&closed)
})

test('assignees post dated text notes without supplying author identity; others only read history',async()=>{
  for(const [viewer,readOnly,canPost] of [[profile,false,true],[{id:'peer'},false,false],[profile,true,false]]){
    setup(updates,{loading:false,updates:[{id:'past',author_name:'Original author',note:'Earlier progress',created_at:'2026-12-24T10:00:00Z'}],note:'New progress'})
    let tree=render(updates,{item,profile:viewer,readOnly,onClose(){}})
    assert(renderToStaticMarkup(tree).includes('Earlier progress'))
    const noteForm=find(tree,node=>node.type==='form')
    assert.equal(Boolean(noteForm),canPost)
    if(canPost){
      await noteForm.props.onSubmit({preventDefault(){}})
      assert.deepEqual(context.calls[0],{name:'post_engagement_update',args:{p_item_id:'item',p_note:'New progress'}})
      tree=render(updates,{item,profile:viewer,readOnly,onClose(){}})
      assert(renderToStaticMarkup(tree).includes('Server author'))
    }
  }
})
