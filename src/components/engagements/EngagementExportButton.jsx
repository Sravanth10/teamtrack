import React, { useEffect, useRef, useState } from 'react'
import { Download, Loader } from 'lucide-react'
import { supabase } from '../../lib/supabaseClient'
import { fetchEngagementReport } from '../../lib/engagementReports'
import { downloadExcelReport } from '../../lib/reports'
import { toDateKey } from '../../lib/utils'

export default function EngagementExportButton({ team, disabled = false }) {
  const [open, setOpen] = useState(false)
  const [exporting, setExporting] = useState(false)
  const [error, setError] = useState(null)
  const containerRef = useRef(null)
  const buttonRef = useRef(null)
  useEffect(() => {
    if (!open) return
    const outside = event => { if (!containerRef.current?.contains(event.target)) setOpen(false) }
    const escape = event => { if (event.key === 'Escape') { setOpen(false); buttonRef.current?.focus() } }
    document.addEventListener('pointerdown', outside)
    document.addEventListener('keydown', escape)
    return () => { document.removeEventListener('pointerdown', outside); document.removeEventListener('keydown', escape) }
  }, [open])
  const download = async allEngagements => {
    if (disabled || exporting) return
    setExporting(true); setError(null)
    try {
      const report = await fetchEngagementReport(supabase, { teamId: team.id, allEngagements })
      const name = allEngagements ? 'all_engagements' : (team.name || 'engagement').replace(/[^a-zA-Z0-9_-]+/g, '_').slice(0, 80)
      await downloadExcelReport({ ...report, filename: `teamtrack_tasks_features_${name}_${toDateKey(new Date())}.xlsx` })
      setOpen(false); buttonRef.current?.focus()
    } catch (err) { setError(`Unable to export: ${err.message}`); setOpen(true) }
    finally { setExporting(false) }
  }
  return <div ref={containerRef} className="relative">
    <button ref={buttonRef} type="button" disabled={disabled || exporting} aria-label="Download tasks and features Excel" title="Download Excel report" aria-expanded={open} aria-controls="engagement-export-options" onClick={() => { setOpen(previous => !previous); setError(null) }} className="rounded-xl border border-dark-700 bg-dark-900 p-2.5 text-slate-400 hover:bg-dark-800 disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500">
      {exporting ? <Loader className="h-4 w-4 animate-spin" /> : <Download className="h-4 w-4" />}
    </button>
    {open && <div id="engagement-export-options" role="group" aria-label="Excel export options" className="absolute right-0 top-full z-30 mt-2 w-72 max-w-[calc(100vw-2rem)] space-y-2 rounded-2xl border border-dark-700 bg-dark-900 p-3 shadow-xl">
      <p className="px-2 py-1 text-sm font-semibold text-white">Download Excel</p>
      <button autoFocus type="button" disabled={exporting} onClick={() => download(false)} className="w-full rounded-xl px-3 py-2.5 text-left text-sm text-slate-200 hover:bg-dark-800 disabled:opacity-40">Current engagement</button>
      <button type="button" disabled={exporting} onClick={() => download(true)} className="w-full rounded-xl px-3 py-2.5 text-left text-sm text-slate-200 hover:bg-dark-800 disabled:opacity-40">Across all engagements</button>
      <p className="px-2 text-xs text-slate-500">Includes all items in the selected scope, regardless of search filters. Your Build Team access applies.</p>
      {exporting && <p role="status" className="px-2 text-xs text-brand-400">Preparing Excel report...</p>}
      {error && <p role="alert" className="px-2 text-xs text-review-text">{error}</p>}
    </div>}
  </div>
}
