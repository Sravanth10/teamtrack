import { getEngagementAssignees, groupEngagementItems } from './engagements.js'
import { toExcelDate } from './reports.js'

// All reads use the signed-in client and existing engagement RLS. Check staff
// access before collecting any export data, including an across-engagement export.
export async function fetchEngagementReport(client, { teamId, allEngagements = false }) {
  if (!teamId) throw new Error('Choose an engagement to export.')
  const permission = await client.rpc('can_access_engagement', { p_team_id: teamId, p_manage: true })
  if (permission.error) throw permission.error
  if (!permission.data) throw new Error('Only supervisors and lead admins can export engagement reports.')
  let query = client.from('engagement_items').select(`*,
    assignee:users!engagement_items_assignee_id_fkey(id,name,email,employee_id),
    assignments:engagement_item_assignees(user_id,user:users!engagement_item_assignees_user_id_fkey(id,name,email,employee_id)),
    engagement:teams!engagement_items_team_id_fkey(id,name,category,is_active,lab:labs(id,name))
  `).order('item_number', { ascending: false })
  if (!allEngagements) query = query.eq('team_id', teamId)
  const items = []
  while (true) {
    const { data, error } = await query.range(items.length, items.length + 499)
    if (error) throw error
    items.push(...(data || []))
    if (!data || data.length < 500) break
  }
  const updates = []
  for (let start = 0; start < items.length; start += 100) {
    const ids = items.slice(start, start + 100).map(item => item.id)
    let offset = 0
    while (true) {
      const { data, error } = await client.from('engagement_item_updates').select('*').in('item_id', ids)
        .order('created_at', { ascending: false }).order('id').range(offset, offset + 499)
      if (error) throw error
      updates.push(...(data || []))
      if (!data || data.length < 500) break
      offset += data.length
    }
  }
  return getEngagementReportData(items, updates)
}

export function getEngagementReportData(items, updates) {
  const byId = new Map(items.map(item => [item.id, item]))
  const dateOnly = value => toExcelDate(value ? new Date(`${value}T12:00:00`) : null)
  const code = id => byId.get(id)?.item_code || 'Unavailable item'
  const groups = new Map()
  for (const item of items) {
    if (!groups.has(item.team_id)) groups.set(item.team_id, [])
    groups.get(item.team_id).push(item)
  }
  const ordered = [...groups.values()].flatMap(rows => groupEngagementItems(rows).flatMap(group => [group.item, ...group.children]))
  return { sheets: [
    {
      sheetName: 'Tasks and Features',
      headers: ['Build Team', 'Engagement', 'Engagement Status', 'Item ID', 'Type', 'Parent ID', 'Parent Name', 'Name', 'Details', 'Status', 'Assignees', 'Employee IDs', 'Assignee Emails', 'Creation Date', 'Target Date', 'Priority', 'Severity', 'Dependent Features', 'Technical Skills', 'Additional Info', 'Created At', 'Last Edited At'],
      rows: ordered.map(item => {
        const people = getEngagementAssignees(item)
        return [item.engagement?.lab?.name || '', item.engagement?.name || '', item.engagement?.is_active === false ? 'Archived' : 'Active',
          item.item_code, item.item_type, item.parent_id ? code(item.parent_id) : '', byId.get(item.parent_id)?.title || '',
          item.title, item.details, item.status, people.map(person => person.name || person.email).join('\n'),
          people.map(person => person.employee_id || '').join('\n'), people.map(person => person.email || '').join('\n'),
          dateOnly(item.creation_date), dateOnly(item.target_date), item.priority || '', item.severity || '',
          (item.dependency_ids || []).map(code).join('\n'), (item.tech_skills || []).map(skill => `${skill.category}: ${skill.skill}`).join('\n'),
          item.additional_info || '', toExcelDate(item.created_at, true), toExcelDate(item.updated_at, true)]
      }),
      columnFormats: { 14: 'dd mmm yyyy', 15: 'dd mmm yyyy', 21: 'dd mmm yyyy hh:mm', 22: 'dd mmm yyyy hh:mm' }
    },
    {
      sheetName: 'Update Notes',
      headers: ['Build Team', 'Engagement', 'Item ID', 'Type', 'Item Name', 'Author', 'Update Date', 'Progress Note'],
      rows: [...updates].filter(update => byId.has(update.item_id))
        .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)) || String(a.id).localeCompare(String(b.id)))
        .map(update => {
          const item = byId.get(update.item_id)
          return [item.engagement?.lab?.name || '', item.engagement?.name || '', item.item_code, item.item_type, item.title, update.author_name, toExcelDate(update.created_at, true), update.note]
        }),
      columnFormats: { 7: 'dd mmm yyyy hh:mm' }
    }
  ] }
}
