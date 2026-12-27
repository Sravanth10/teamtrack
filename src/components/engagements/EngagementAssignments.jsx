import React, { useCallback, useEffect, useState } from 'react'
import { Plus, Pencil, MessageSquare, Loader, RefreshCw, ClipboardList, Search } from 'lucide-react'
import { supabase } from '../../lib/supabaseClient'
import { ASSIGNMENT_TABS, fetchEngagementItems } from '../../lib/engagements'
import EngagementItemForm from './EngagementItemForm'
import EngagementUpdates from './EngagementUpdates'

const formatDate = value => new Date(`${value}T12:00:00`).toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' })
export default function EngagementAssignments({ team, profile }) {
  const [activeTab, setActiveTab] = useState('Features & tasks')
  const [items, setItems] = useState([])
  const [assignees, setAssignees] = useState([])
  const [canManage, setCanManage] = useState(false)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(null)
  const [editor, setEditor] = useState(null)
  const [updatesItem, setUpdatesItem] = useState(null)
  const [search, setSearch] = useState('')
  const [onlyMine, setOnlyMine] = useState(false)
  const load = useCallback(async () => {
    setError(null); setLoading(true)
    try {
      const { data: allowed, error: permissionError } = await supabase.rpc('can_access_engagement', { p_team_id: team.id, p_manage: true })
      if (permissionError) throw permissionError
      const rows = await fetchEngagementItems(supabase, team.id)
      let people = []
      if (allowed) {
        const result = await supabase.rpc('get_engagement_assignees', { p_team_id: team.id })
        if (result.error) throw result.error
        people = result.data || []
      }
      setItems(rows); setAssignees(people); setCanManage(Boolean(allowed))
    } catch (err) { setError(['42P01', 'PGRST202', 'PGRST205'].includes(err.code) ? 'Assignments are not available yet. Please contact your administrator.' : err.message) }
    finally { setLoading(false) }
  }, [team.id])
  useEffect(() => { load() }, [load])
  const query = search.trim().toLowerCase()
  const visibleItems = items.filter(item => (!onlyMine || item.assignee_id === profile.id) && (!query || [item.title, item.item_code, item.assignee?.name, item.assignee?.employee_id].some(value => String(value || '').toLowerCase().includes(query))))
  const readOnly = team.is_active === false

  return <section className="min-w-0 space-y-5" aria-label="Engagement assignments">
    <div role="tablist" aria-label="Assignment sections" className="flex flex-wrap gap-2 rounded-2xl border border-dark-800 bg-dark-900 p-3">{ASSIGNMENT_TABS.map(tab => <button type="button" role="tab" key={tab} aria-selected={activeTab === tab} aria-controls="assignment-section-content" onClick={() => setActiveTab(tab)} className={`rounded-xl px-3 py-2.5 text-xs font-semibold transition ${activeTab === tab ? 'bg-brand-500/10 text-brand-400' : 'text-slate-400 hover:bg-dark-800'}`}>{tab}</button>)}</div>
    <div id="assignment-section-content" role="tabpanel" aria-label={activeTab}>
      {activeTab !== 'Features & tasks' ? <div className="rounded-2xl border border-dashed border-dark-700 bg-dark-900 p-12 text-center"><h3 className="mb-2 font-semibold text-white">{activeTab}</h3><p className="text-sm text-slate-500">This section will be added later. Use Features & tasks to manage this engagement's work.</p></div> : <div className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3"><div><h2 className="flex items-center gap-2 text-xl font-bold text-white"><ClipboardList className="h-5 w-5 text-brand-400" />Features & tasks</h2><p className="mt-1 text-xs text-slate-500">{visibleItems.length} of {items.length} items · Planned work for this engagement</p></div><div className="flex gap-2"><button type="button" disabled={loading} aria-label="Refresh assignment items" onClick={load} className="rounded-xl border border-dark-700 bg-dark-900 p-2.5 text-slate-400"><RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} /></button>{canManage && <button type="button" disabled={loading || readOnly} onClick={() => setEditor({ item: null })} className="flex items-center gap-2 rounded-xl bg-brand-500 px-4 py-2.5 text-sm font-semibold text-white disabled:opacity-40"><Plus className="h-4 w-4" />Add Feature / Task</button>}</div></div>
        <div className="flex flex-wrap items-center gap-3"><label className="relative min-w-56 flex-1"><span className="sr-only">Search assignment items</span><Search className="absolute left-3 top-3 h-4 w-4 text-slate-500" /><input type="search" value={search} onChange={event => setSearch(event.target.value)} placeholder="Search name, ID or assignee" className="w-full rounded-xl border border-dark-700 bg-dark-900 py-2.5 pl-9 pr-3 text-sm text-slate-200" /></label><label className="flex items-center gap-2 text-sm text-slate-300"><input type="checkbox" checked={onlyMine} onChange={event => setOnlyMine(event.target.checked)} className="accent-brand-500" />Assigned to me</label></div>
        {error && <div role="alert" className="rounded-xl border border-rose-500/30 bg-review-surface p-4 text-sm text-review-text">{error}</div>}
        {loading ? <div className="flex justify-center py-16"><Loader className="h-7 w-7 animate-spin text-brand-400" /></div> : !visibleItems.length ? <div className="rounded-2xl border border-dashed border-dark-700 p-12 text-center text-sm text-slate-500">{items.length ? 'No matching assignment items.' : 'No Features or Tasks yet.'}</div> : <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">{visibleItems.map(item => {
          const parent = items.find(candidate => candidate.id === item.parent_id)
          return <article key={item.id} className="flex flex-col gap-4 rounded-2xl border border-dark-800 bg-dark-900 p-5 shadow-glass">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs"><span className="font-mono text-brand-400">{item.item_code} · {item.item_type}</span><span className="rounded-lg border border-dark-700 px-2 py-1 font-semibold text-slate-200">{item.status}</span></div>
            <div><h3 className="break-words text-base font-bold text-white">{item.title}</h3><p className="mt-2 line-clamp-3 whitespace-pre-wrap break-words text-sm text-slate-400">{item.details}</p></div>
            <dl className="grid grid-cols-2 gap-3 text-xs"><div><dt className="text-slate-500">Creation date</dt><dd className="mt-1 text-slate-200">{formatDate(item.creation_date)}</dd></div><div><dt className="text-slate-500">Target date</dt><dd className="mt-1 text-slate-200">{formatDate(item.target_date)}</dd></div><div className="col-span-2"><dt className="text-slate-500">Assigned to</dt><dd className="mt-1 text-slate-200">{item.assignee?.name || item.assignee?.email || 'Unassigned'}{item.assignee?.employee_id ? ` (${item.assignee.employee_id})` : ''}</dd></div></dl>
            {parent && <p className="text-xs text-slate-400">Parent: {parent.item_code} - {parent.title}</p>}
            <details className="text-xs text-slate-400"><summary className="cursor-pointer font-semibold text-brand-400">More details</summary><div className="mt-3 space-y-2"><p className="whitespace-pre-wrap break-words">{item.details}</p><p>Priority: {item.priority || 'Not set'} · Severity: {item.severity || 'Not set'}</p>{item.dependency_ids.length > 0 && <p>Dependent features: {item.dependency_ids.map(id => { const dependency = items.find(row => row.id === id); return dependency ? `${dependency.item_code} - ${dependency.title}` : 'Unavailable Feature' }).join('; ')}</p>}{item.tech_skills.map(skill => <p key={`${skill.category}:${skill.skill}`}>{skill.category}: {skill.skill}</p>)}{item.additional_info && <p className="whitespace-pre-wrap break-words">{item.additional_info}</p>}</div></details>
            <div className="mt-auto flex flex-wrap justify-end gap-2 border-t border-dark-800 pt-3">{canManage && <button type="button" disabled={readOnly} onClick={() => setEditor({ item })} className="flex items-center gap-1.5 rounded-lg border border-dark-700 px-3 py-2 text-xs font-semibold text-brand-400 disabled:opacity-40"><Pencil className="h-3.5 w-3.5" />Edit</button>}<button type="button" onClick={() => setUpdatesItem(item)} className="flex items-center gap-1.5 rounded-lg border border-dark-700 px-3 py-2 text-xs font-semibold text-slate-200"><MessageSquare className="h-3.5 w-3.5" />Updates</button></div>
          </article>
        })}</div>}
      </div>}
    </div>
    {editor && <EngagementItemForm team={team} item={editor.item} items={items} assignees={assignees} onClose={() => setEditor(null)} onSaved={load} />}
    {updatesItem && <EngagementUpdates item={updatesItem} profile={profile} readOnly={readOnly} onClose={() => setUpdatesItem(null)} />}
  </section>
}
