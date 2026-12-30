import React, { useCallback, useEffect, useRef, useState } from 'react'
import { Plus, Pencil, MessageSquare, Loader, RefreshCw, ClipboardList, Search, ChevronDown, CornerDownRight, Filter, X } from 'lucide-react'
import { supabase } from '../../lib/supabaseClient'
import { ASSIGNMENT_TABS, fetchEngagementItems, groupEngagementItems, getEngagementAssignees, isEngagementAssignee } from '../../lib/engagements'
import EngagementItemForm from './EngagementItemForm'
import EngagementUpdates from './EngagementUpdates'
import EngagementExportButton from './EngagementExportButton'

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
  const [expandedItems, setExpandedItems] = useState([])
  const [collapsedParents, setCollapsedParents] = useState([])
  const [filtersOpen, setFiltersOpen] = useState(false)
  const filterPanelRef = useRef(null)
  const filterButtonRef = useRef(null)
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
  useEffect(() => {
    if (!filtersOpen) return
    const closeOutside = event => {
      if (!filterPanelRef.current?.contains(event.target)) setFiltersOpen(false)
    }
    const closeOnEscape = event => {
      if (event.key === 'Escape') {
        setFiltersOpen(false)
        filterButtonRef.current?.focus()
      }
    }
    document.addEventListener('pointerdown', closeOutside)
    document.addEventListener('keydown', closeOnEscape)
    return () => {
      document.removeEventListener('pointerdown', closeOutside)
      document.removeEventListener('keydown', closeOnEscape)
    }
  }, [filtersOpen])
  const query = search.trim().toLowerCase()
  const activeFilterCount = Number(Boolean(query)) + Number(onlyMine)
  const visibleItems = items.filter(item => (!onlyMine || isEngagementAssignee(item, profile.id)) && (!query || [item.title, item.item_code, ...getEngagementAssignees(item).flatMap(person => [person.name, person.employee_id, person.email])].some(value => String(value || '').toLowerCase().includes(query))))
  const itemGroups = groupEngagementItems(items, visibleItems)
  const contextCount = itemGroups.filter(group => group.isContext).length
  const readOnly = team.is_active === false

  const renderItemRow = (item, { nested = false, group = null } = {}) => {
    const assignedPeople = getEngagementAssignees(item)
    const renderPerson = person => <div key={person.id}><p className="text-xs font-medium text-slate-200">{person.name || person.email}</p>{person.employee_id && <p className="mt-0.5 text-[10px] text-slate-500">{person.employee_id}</p>}</div>
    const expanded = expandedItems.includes(item.id)
    const childrenExpanded = group && !collapsedParents.includes(item.id)
    return <React.Fragment key={item.id}>
      <tr className={`align-top transition-colors ${nested ? 'hover:bg-brand-500/5' : 'hover:bg-dark-950/40'}`}>
        <td className={`relative ${nested ? 'py-3 pl-7 pr-4' : 'px-5 py-4'}`}>
          {nested && <CornerDownRight aria-hidden="true" className="absolute left-1 top-4 h-4 w-4 text-brand-400" />}
          <div className="mb-1.5 flex flex-wrap items-center gap-2 text-xs">
            <span className="font-mono text-brand-400">{item.item_code}</span>
            {!nested && <span className="rounded-md bg-dark-950 px-2 py-0.5 text-slate-400">{item.item_type}</span>}
            {group?.isContext && <span className="text-slate-500">For context</span>}
          </div>
          <h3 className={`break-words ${nested ? 'text-xs font-semibold text-slate-200' : 'font-semibold text-white'}`}>{item.title}</h3>
          <p className={`mt-1 whitespace-pre-wrap break-words text-xs leading-relaxed text-slate-400 ${nested ? 'line-clamp-1' : 'line-clamp-2'}`}>{item.details}</p>
          <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-2">
            {group?.children.length > 0 && <button type="button" aria-label={`${childrenExpanded ? 'Collapse' : 'Expand'} sub-tasks of ${item.item_code}`} aria-expanded={childrenExpanded} aria-controls={`assignment-children-${item.id}`} onClick={() => setCollapsedParents(previous => childrenExpanded ? [...previous, item.id] : previous.filter(id => id !== item.id))} className="inline-flex items-center gap-1.5 rounded-md bg-brand-500/10 px-2 py-1 text-xs font-semibold text-brand-400"><ChevronDown className={`h-3.5 w-3.5 transition-transform ${childrenExpanded ? '' : '-rotate-90'}`} />{group.children.length === group.totalChildren ? group.totalChildren : `${group.children.length} of ${group.totalChildren}`} {group.totalChildren === 1 ? 'sub-task' : 'sub-tasks'}</button>}
            {group?.totalChildren > 0 && !group.children.length && <span className="text-xs text-slate-500">0 of {group.totalChildren} sub-tasks match</span>}
            <button type="button" aria-expanded={expanded} aria-controls={`assignment-details-${item.id}`} onClick={() => setExpandedItems(previous => expanded ? previous.filter(id => id !== item.id) : [...previous, item.id])} className="inline-flex items-center gap-1 text-xs font-semibold text-brand-400 hover:underline"><ChevronDown className={`h-3.5 w-3.5 transition-transform ${expanded ? 'rotate-180' : ''}`} />{expanded ? 'Hide details' : 'More details'}</button>
          </div>
        </td>
        <td className="px-4 py-4"><span className="inline-block whitespace-nowrap rounded-lg border border-dark-700 px-2 py-1 text-xs font-semibold text-slate-200">{item.status}</span></td>
        <td className="min-w-44 px-4 py-4"><div className="space-y-2">{assignedPeople.length ? assignedPeople.slice(0, 2).map(renderPerson) : <p className="text-xs text-slate-400">Unassigned</p>}{assignedPeople.length > 2 && <details className="text-xs"><summary className="cursor-pointer font-semibold text-brand-400">+{assignedPeople.length - 2} more</summary><div className="mt-2 space-y-2">{assignedPeople.slice(2).map(renderPerson)}</div></details>}</div></td>
        <td className="whitespace-nowrap px-4 py-4 text-xs text-slate-300">{formatDate(item.creation_date)}</td>
        <td className="whitespace-nowrap px-4 py-4 text-xs text-slate-300">{formatDate(item.target_date)}</td>
        <td className="px-5 py-4"><div className="flex justify-end gap-2">{(canManage || isEngagementAssignee(item, profile.id)) && <button type="button" aria-label={`Edit ${item.item_code}`} disabled={readOnly} onClick={() => setEditor({ item })} className="flex items-center gap-1.5 rounded-lg border border-dark-700 px-3 py-2 text-xs font-semibold text-brand-400 disabled:opacity-40"><Pencil className="h-3.5 w-3.5" />Edit</button>}<button type="button" aria-label={`Updates for ${item.item_code}`} onClick={() => setUpdatesItem(item)} className="flex items-center gap-1.5 rounded-lg border border-dark-700 px-3 py-2 text-xs font-semibold text-slate-200"><MessageSquare className="h-3.5 w-3.5" />Updates</button></div></td>
      </tr>
      {expanded && <tr id={`assignment-details-${item.id}`} className="border-t border-slate-500/50 bg-dark-950/40"><td colSpan={6} className="px-5 py-4"><div className="grid gap-4 text-xs text-slate-400 md:grid-cols-2">
        <div><h4 className="mb-1 font-semibold text-slate-200">Details</h4><p className="whitespace-pre-wrap break-words leading-relaxed">{item.details}</p></div>
        <div className="space-y-2"><p>Priority: {item.priority || 'Not set'} · Severity: {item.severity || 'Not set'}</p>{item.dependency_ids.length > 0 && <p>Dependent features: {item.dependency_ids.map(id => { const dependency = items.find(row => row.id === id); return dependency ? `${dependency.item_code} - ${dependency.title}` : 'Unavailable Feature' }).join('; ')}</p>}{item.tech_skills.map(skill => <p key={`${skill.category}:${skill.skill}`}>{skill.category}: {skill.skill}</p>)}{item.additional_info && <p className="whitespace-pre-wrap break-words">{item.additional_info}</p>}</div>
      </div></td></tr>}
    </React.Fragment>
  }

  return <section className="min-w-0 space-y-5" aria-label="Engagement assignments">
    <div role="tablist" aria-label="Assignment sections" className="flex flex-wrap gap-2 rounded-2xl border border-dark-800 bg-dark-900 p-3">{ASSIGNMENT_TABS.map(tab => <button type="button" role="tab" key={tab} aria-selected={activeTab === tab} aria-controls="assignment-section-content" onClick={() => { setActiveTab(tab); setFiltersOpen(false) }} className={`rounded-xl px-3 py-2.5 text-xs font-semibold transition ${activeTab === tab ? 'bg-brand-500/10 text-brand-400' : 'text-slate-400 hover:bg-dark-800'}`}>{tab}</button>)}</div>
    <div id="assignment-section-content" role="tabpanel" aria-label={activeTab}>
      {activeTab !== 'Features & tasks' ? <div className="rounded-2xl border border-dashed border-dark-700 bg-dark-900 p-12 text-center"><h3 className="mb-2 font-semibold text-white">{activeTab}</h3><p className="text-sm text-slate-500">This section will be added later. Use Features & tasks to manage this engagement's work.</p></div> : <div className="space-y-4">
        <div className="relative flex flex-wrap items-center justify-between gap-3">
          <div><h2 className="flex items-center gap-2 text-xl font-bold text-white"><ClipboardList className="h-5 w-5 text-brand-400" />Features & tasks</h2><p className="mt-1 text-xs text-slate-500">{visibleItems.length} of {items.length} items{contextCount > 0 ? ` · ${contextCount} parent${contextCount === 1 ? '' : 's'} shown for context` : ''} · Planned work for this engagement</p></div>
          <div className="flex gap-2">
            <div ref={filterPanelRef}>
              <button ref={filterButtonRef} type="button" aria-label="Filter assignment items" title={activeFilterCount ? `Filters (${activeFilterCount} active)` : 'Filters'} aria-expanded={filtersOpen} aria-controls="assignment-filters" onClick={() => setFiltersOpen(previous => !previous)} className={`relative rounded-xl border p-2.5 transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 ${filtersOpen || activeFilterCount ? 'border-brand-500/50 bg-brand-500/10 text-brand-400' : 'border-dark-700 bg-dark-900 text-slate-400 hover:bg-dark-800'}`}>
                <Filter className="h-4 w-4" />
                {activeFilterCount > 0 && <span className="absolute -right-1 -top-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-brand-600 px-1 text-[10px] font-bold text-brand-50"><span className="sr-only">Active filters: </span>{activeFilterCount}</span>}
              </button>
              {filtersOpen && <div id="assignment-filters" role="group" aria-labelledby="assignment-filters-title" className="absolute right-0 top-full z-20 mt-2 w-80 max-w-[calc(100vw-2rem)] space-y-4 rounded-2xl border border-dark-700 bg-dark-900 p-4 shadow-xl">
                <div className="flex items-center justify-between"><h3 id="assignment-filters-title" className="text-sm font-semibold text-white">Filters</h3><button type="button" aria-label="Close assignment filters" onClick={() => { setFiltersOpen(false); filterButtonRef.current?.focus() }} className="rounded-md p-1 text-slate-400 hover:bg-dark-800"><X className="h-4 w-4" /></button></div>
                <label className="block text-xs font-semibold text-slate-400">Search<span className="relative mt-1.5 block"><Search className="absolute left-3 top-3 h-4 w-4 text-slate-500" /><input autoFocus type="search" aria-label="Search assignment items" value={search} onChange={event => { setSearch(event.target.value); setCollapsedParents([]) }} placeholder="Name, ID or assignee" className="w-full rounded-xl border border-dark-700 bg-dark-950 py-2.5 pl-9 pr-3 text-sm font-normal text-slate-200 focus:border-brand-500 focus:outline-none" /></span></label>
                <label className="flex items-center gap-2 text-sm text-slate-300"><input type="checkbox" checked={onlyMine} onChange={event => { setOnlyMine(event.target.checked); setCollapsedParents([]) }} className="accent-brand-500" />Assigned to me</label>
                <div className="border-t border-dark-800 pt-3"><button type="button" disabled={!activeFilterCount} onClick={() => { setSearch(''); setOnlyMine(false); setCollapsedParents([]) }} className="text-xs font-semibold text-brand-400 hover:underline disabled:opacity-40 disabled:no-underline">Clear filters</button></div>
              </div>}
            </div>
            {canManage && <EngagementExportButton team={team} disabled={loading} />}
            <button type="button" disabled={loading} aria-label="Refresh assignment items" onClick={load} className="rounded-xl border border-dark-700 bg-dark-900 p-2.5 text-slate-400"><RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} /></button>
            {canManage && <button type="button" disabled={loading || readOnly} onClick={() => setEditor({ item: null })} className="flex items-center gap-2 rounded-xl bg-brand-500 px-4 py-2.5 text-sm font-semibold text-white disabled:opacity-40"><Plus className="h-4 w-4" />Add Feature / Task</button>}
          </div>
        </div>
        {error && <div role="alert" className="rounded-xl border border-rose-500/30 bg-review-surface p-4 text-sm text-review-text">{error}</div>}
        {loading ? <div className="flex justify-center py-16"><Loader className="h-7 w-7 animate-spin text-brand-400" /></div> : !visibleItems.length ? <div className="rounded-2xl border border-dashed border-dark-700 p-12 text-center text-sm text-slate-500">{items.length ? 'No matching assignment items.' : 'No Features or Tasks yet.'}</div> : (
          <div role="region" aria-label="Features and tasks list" tabIndex={0} className="overflow-x-auto rounded-2xl border-2 border-slate-500/80 bg-dark-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500">
            <table className="w-full min-w-[1040px] text-left text-sm">
              <caption className="sr-only">Features and tasks for this engagement</caption>
              <thead className="border-b-2 border-slate-500/80 bg-dark-950/60 text-xs font-semibold text-slate-400">
                <tr>
                  <th scope="col" className="w-[34%] px-5 py-3.5">Feature / Task</th>
                  <th scope="col" className="px-4 py-3.5">Status</th>
                  <th scope="col" className="px-4 py-3.5">Assigned to</th>
                  <th scope="col" className="px-4 py-3.5">Creation date</th>
                  <th scope="col" className="px-4 py-3.5">Target date</th>
                  <th scope="col" className="px-5 py-3.5 text-right">Actions</th>
                </tr>
              </thead>
              {itemGroups.map(group => <tbody key={group.item.id} className="border-b-2 border-slate-500/80 last:border-b-0">
                {renderItemRow(group.item, { group })}
                {group.children.length > 0 && !collapsedParents.includes(group.item.id) && <tr id={`assignment-children-${group.item.id}`}>
                  <td colSpan={6} className="px-5 pb-4">
                    <div className="ml-3 rounded-r-xl border-y border-r border-l-4 border-slate-500/50 border-l-brand-500/70 bg-brand-500/5 pl-3">
                      <p className="px-1 pb-1 pt-2 text-xs font-semibold text-slate-400">Sub-tasks of {group.item.item_code}</p>
                      <table className="w-full text-left text-sm">
                        <caption className="sr-only">Sub-tasks of {group.item.title}</caption>
                        <colgroup><col className="w-[34%]" /><col /><col /><col /><col /><col /></colgroup>
                        <thead className="sr-only"><tr>{['Sub-Task', 'Status', 'Assigned to', 'Creation date', 'Target date', 'Actions'].map(label => <th key={label} scope="col">{label}</th>)}</tr></thead>
                        <tbody className="divide-y divide-slate-500/50">{group.children.map(child => renderItemRow(child, { nested: true }))}</tbody>
                      </table>
                    </div>
                  </td>
                </tr>}
              </tbody>)}
            </table>
          </div>
        )}
      </div>}
    </div>
    {editor && <EngagementItemForm team={team} profile={profile} item={editor.item} items={items} assignees={assignees} canManageAssignments={canManage} onClose={() => setEditor(null)} onSaved={load} />}
    {updatesItem && <EngagementUpdates item={updatesItem} profile={profile} readOnly={readOnly} onClose={() => setUpdatesItem(null)} />}
  </section>
}
