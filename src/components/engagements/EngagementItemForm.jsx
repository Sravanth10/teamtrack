import React, { useState } from 'react'
import { X, Plus, Loader } from 'lucide-react'
import { supabase } from '../../lib/supabaseClient'
import { ENGAGEMENT_SKILLS, ITEM_TYPES, ITEM_STATUSES, ITEM_PRIORITIES, ITEM_SEVERITIES, emptyEngagementItem, saveEngagementItem } from '../../lib/engagements'

const inputClass = 'mt-1 w-full rounded-xl border border-dark-700 bg-dark-950 px-3 py-2.5 text-sm text-slate-200 focus:border-brand-500 focus:outline-none'

export default function EngagementItemForm({ team, item, items, assignees, onClose, onSaved }) {
  const [fields, setFields] = useState(() => item ? { ...item, assignee_id: item.assignee_id || '', priority: item.priority || '', severity: item.severity || '', parent_id: item.parent_id || '' } : emptyEngagementItem())
  const [skillCategory, setSkillCategory] = useState('')
  const [skillValue, setSkillValue] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState(null)
  const setField = (key, value) => setFields(previous => ({ ...previous, [key]: value }))
  const parents = items.filter(candidate => candidate.id !== item?.id && candidate.item_type !== 'Sub-Task')
  const dependencies = items.filter(candidate => candidate.id !== item?.id && candidate.item_type === 'Feature')
  const addSkill = () => {
    if (!skillCategory || !skillValue) return
    if (!fields.tech_skills.some(value => value.category === skillCategory && value.skill === skillValue)) {
      setField('tech_skills', [...fields.tech_skills, { category: skillCategory, skill: skillValue }])
    }
    setSkillValue('')
  }
  const submit = async event => {
    event.preventDefault(); setSaving(true); setError(null)
    try {
      const selectedSkill = skillCategory && skillValue && !fields.tech_skills.some(value => value.category === skillCategory && value.skill === skillValue)
        ? [{ category: skillCategory, skill: skillValue }] : []
      await saveEngagementItem(supabase, team.id, { ...fields, tech_skills: [...fields.tech_skills, ...selectedSkill] }, item)
      await onSaved()
      onClose()
    } catch (err) { setError(err.message) } finally { setSaving(false) }
  }

  return <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4">
    <section role="dialog" aria-modal="true" aria-labelledby="engagement-item-form-title" className="max-h-[92vh] w-full max-w-3xl overflow-y-auto rounded-2xl border border-dark-700 bg-dark-900 p-6 text-slate-300 shadow-2xl">
      <div className="mb-5 flex items-center justify-between gap-4"><h2 id="engagement-item-form-title" className="text-lg font-bold text-white">{item ? `Edit ${item.item_code}` : 'Add Feature / Task'}</h2><button type="button" disabled={saving} aria-label="Close assignment form" onClick={onClose}><X className="h-5 w-5" /></button></div>
      <form onSubmit={submit} className="space-y-4">
        {error && <p role="alert" className="rounded-xl border border-rose-500/30 bg-review-surface p-3 text-sm text-review-text">{error}</p>}
        <fieldset disabled={saving} className="space-y-4 disabled:opacity-60">
          <div className="grid gap-4 sm:grid-cols-2">
            <label className="text-sm">Type *<select className={inputClass} value={fields.item_type} onChange={event => setFields(previous => ({ ...previous, item_type: event.target.value, parent_id: '' }))}>{ITEM_TYPES.map(value => <option key={value}>{value}</option>)}</select></label>
            <label className="text-sm">Task / Feature ID<input className={inputClass} readOnly value={item?.item_code || 'Generated when saved'} /></label>
          </div>
          <label className="block text-sm">Task / Feature name *<input autoFocus required maxLength={200} className={inputClass} value={fields.title} onChange={event => setField('title', event.target.value)} /></label>
          <label className="block text-sm">Details *<textarea required maxLength={20000} rows={3} className={inputClass} value={fields.details} onChange={event => setField('details', event.target.value)} /></label>
          <div className="grid gap-4 sm:grid-cols-2">
            <label className="text-sm">Creation date *<input required type="date" className={inputClass} value={fields.creation_date} onChange={event => setField('creation_date', event.target.value)} /></label>
            <label className="text-sm">Target date *<input required type="date" min={fields.creation_date} className={inputClass} value={fields.target_date} onChange={event => setField('target_date', event.target.value)} /></label>
            <label className="text-sm">Assigned to<select className={inputClass} value={fields.assignee_id} onChange={event => setField('assignee_id', event.target.value)}><option value="">Unassigned</option>{assignees.map(person => <option key={person.id} value={person.id}>{person.name || person.email}{person.employee_id ? ` (${person.employee_id})` : ''}</option>)}</select></label>
            <label className="text-sm">Status<select className={inputClass} value={fields.status} onChange={event => setField('status', event.target.value)}>{ITEM_STATUSES.map(value => <option key={value}>{value}</option>)}</select></label>
            <label className="text-sm">Implementation priority<select className={inputClass} value={fields.priority} onChange={event => setField('priority', event.target.value)}><option value="">Select...</option>{ITEM_PRIORITIES.map(value => <option key={value}>{value}</option>)}</select></label>
            <label className="text-sm">Severity<select className={inputClass} value={fields.severity} onChange={event => setField('severity', event.target.value)}><option value="">Select...</option>{ITEM_SEVERITIES.map(value => <option key={value}>{value}</option>)}</select></label>
          </div>
          {fields.item_type === 'Sub-Task' && <label className="block text-sm">Parent Feature / Task *<select required className={inputClass} value={fields.parent_id} onChange={event => setField('parent_id', event.target.value)}><option value="">Select a parent...</option>{parents.map(parent => <option key={parent.id} value={parent.id}>{parent.item_code} - {parent.title}</option>)}</select>{!parents.length && <span className="mt-1 block text-xs text-slate-500">Create a Feature or Task in this engagement first.</span>}</label>}
          <div><p className="text-sm">Dependent features</p><div className="mt-1 max-h-40 space-y-2 overflow-y-auto rounded-xl border border-dark-700 bg-dark-950 p-3">{dependencies.length ? dependencies.map(dependency => <label key={dependency.id} className="flex items-start gap-2 text-sm"><input type="checkbox" className="mt-1 accent-brand-500" checked={fields.dependency_ids.includes(dependency.id)} onChange={event => setField('dependency_ids', event.target.checked ? [...fields.dependency_ids, dependency.id] : fields.dependency_ids.filter(id => id !== dependency.id))} /><span>{dependency.item_code} - {dependency.title}</span></label>) : <p className="text-xs text-slate-500">No other Features in this engagement.</p>}</div></div>
          <div className="rounded-xl border border-dark-700 p-3">
            <p className="mb-2 text-sm font-semibold text-slate-200">Tech details: skills used</p>
            <div className="flex flex-wrap items-end gap-2">
              <label className="min-w-40 flex-1 text-xs">Skill category<select className={inputClass} value={skillCategory} onChange={event => { setSkillCategory(event.target.value); setSkillValue('') }}><option value="">Skill category...</option>{Object.keys(ENGAGEMENT_SKILLS).map(category => <option key={category}>{category}</option>)}</select></label>
              <label className="min-w-40 flex-1 text-xs">Skill<select disabled={!skillCategory} className={inputClass} value={skillValue} onChange={event => setSkillValue(event.target.value)}><option value="">Select a skill...</option>{(ENGAGEMENT_SKILLS[skillCategory] || []).map(skill => <option key={skill}>{skill}</option>)}</select></label>
              <button type="button" onClick={addSkill} disabled={!skillValue} className="flex items-center gap-1 rounded-lg border border-dark-700 px-3 py-2.5 text-sm text-brand-400 disabled:opacity-40"><Plus className="h-4 w-4" />Add skill</button>
            </div>
            <div className="mt-3 flex flex-wrap gap-2">{fields.tech_skills.map(({ category, skill }, index) => <span key={`${category}:${skill}`} className="flex items-center gap-2 rounded-lg bg-dark-950 px-2 py-1 text-xs">{category}: {skill}<button type="button" aria-label={`Remove ${skill}`} onClick={() => setField('tech_skills', fields.tech_skills.filter((_, n) => n !== index))}><X className="h-3 w-3" /></button></span>)}</div>
          </div>
          <label className="block text-sm">Additional info<textarea maxLength={10000} rows={3} className={inputClass} value={fields.additional_info} onChange={event => setField('additional_info', event.target.value)} /></label>
          <p className="text-xs text-slate-500">Assigning a person adds them to this engagement space. Items stay separate from daily Board tasks.</p>
          <div className="flex justify-end gap-3"><button type="button" onClick={onClose} className="rounded-xl bg-dark-800 px-4 py-2 text-sm">Cancel</button><button type="submit" className="flex items-center gap-2 rounded-xl bg-brand-500 px-4 py-2 font-semibold text-white">{saving && <Loader className="h-4 w-4 animate-spin" />}Save item</button></div>
        </fieldset>
      </form>
    </section>
  </div>
}
