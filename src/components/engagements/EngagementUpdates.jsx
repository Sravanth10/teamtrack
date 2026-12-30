import React, { useEffect, useState } from 'react'
import { X, Loader, MessageSquare } from 'lucide-react'
import { supabase } from '../../lib/supabaseClient'
import { fetchEngagementUpdates, isEngagementAssignee } from '../../lib/engagements'

export default function EngagementUpdates({ item, profile, readOnly, onClose, embedded = false, disabled = false, onPostingChange }) {
  const [updates, setUpdates] = useState([])
  const [loading, setLoading] = useState(true)
  const [note, setNote] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState(null)
  const canPost = !readOnly && isEngagementAssignee(item, profile?.id)
  const Composer = embedded ? 'div' : 'form'
  const titleId = embedded ? 'engagement-edit-updates-title' : 'engagement-updates-title'
  useEffect(() => {
    let active = true
    fetchEngagementUpdates(supabase, item.id).then(rows => { if (active) setUpdates(rows) })
      .catch(err => { if (active) setError(err.message) }).finally(() => { if (active) setLoading(false) })
    return () => { active = false }
  }, [item.id])
  const submit = async event => {
    event.preventDefault()
    if (!canPost || disabled || saving || !note.trim()) return
    setSaving(true); setError(null); onPostingChange?.(true)
    try {
      const { data, error: saveError } = await supabase.rpc('post_engagement_update', { p_item_id: item.id, p_note: note.trim() })
      if (saveError) throw saveError
      const update = Array.isArray(data) ? data[0] : data
      setUpdates(previous => [update, ...previous]); setNote('')
    } catch (err) { setError(err.message) } finally { setSaving(false); onPostingChange?.(false) }
  }
  const content = <>
      <div className="mb-4 flex items-start justify-between gap-4"><div><h2 id={titleId} className="flex items-center gap-2 text-lg font-bold text-white"><MessageSquare className="h-5 w-5 text-brand-400" />{embedded ? 'Update notes' : 'Updates'}</h2>{!embedded && <p className="mt-1 text-sm">{item.item_code} - {item.title}</p>}</div>{!embedded && <button type="button" aria-label="Close assignment updates" onClick={onClose}><X className="h-5 w-5" /></button>}</div>
      {error && <p role="alert" className="mb-3 rounded-xl bg-review-surface p-3 text-sm text-review-text">{error}</p>}
      {canPost ? <Composer onSubmit={embedded ? undefined : submit} className="mb-5 space-y-3"><label className="block text-sm">Progress note<textarea required={!embedded} maxLength={10000} disabled={saving || disabled} rows={3} value={note} onChange={event => setNote(event.target.value)} className="mt-1 w-full rounded-xl border border-dark-700 bg-dark-950 p-3 text-sm text-slate-200" placeholder="Share your progress on this item..." /></label><div className="flex justify-end"><button type={embedded ? 'button' : 'submit'} onClick={embedded ? submit : undefined} disabled={saving || disabled || !note.trim()} className="flex items-center gap-2 rounded-xl bg-brand-500 px-4 py-2 text-sm font-semibold text-white disabled:opacity-40">{saving && <Loader className="h-4 w-4 animate-spin" />}Post update</button></div>{embedded && <p className="text-xs text-slate-500">Use Post update to save your note separately from item details.</p>}</Composer> : <p className="mb-5 text-xs text-slate-500">{readOnly ? 'This engagement is archived. Updates are read-only.' : 'Only assigned people can post progress updates.'}</p>}
      {loading ? <div className="flex justify-center py-8"><Loader className="h-6 w-6 animate-spin text-brand-400" /></div> : !updates.length ? <p className="py-6 text-center text-sm text-slate-500">No updates yet.</p> : <div className="space-y-3">{updates.map(update => <article key={update.id} className="rounded-xl border border-dark-800 bg-dark-950 p-4"><div className="mb-2 flex flex-wrap justify-between gap-2 text-xs"><span className="font-semibold text-slate-200">{update.author_name}</span><time dateTime={update.created_at} className="text-slate-500">{new Date(update.created_at).toLocaleString()}</time></div><p className="whitespace-pre-wrap break-words text-sm">{update.note}</p></article>)}</div>}
  </>
  if (embedded) return <section aria-labelledby={titleId} className="rounded-xl border border-dark-700 p-4">{content}</section>
  return <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4">
    <section role="dialog" aria-modal="true" aria-labelledby={titleId} className="max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-2xl border border-dark-700 bg-dark-900 p-6 text-slate-300">{content}</section>
  </div>
}
