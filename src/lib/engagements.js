export const ASSIGNMENT_TABS = ['Summary', 'Appreciations', 'Solution / AI interventions', 'Features & tasks', 'Technical details', 'Agent details', 'Timeline & RAG', 'Progress log']
export const ITEM_TYPES = ['Feature', 'Task', 'Sub-Task']
export const ITEM_STATUSES = ['New', 'In-Progress', 'On-Hold', 'Completed', 'In-Testing', 'Rejected', 'Closed']
export const ITEM_PRIORITIES = ['P1', 'P2', 'P3', 'P4']
export const ITEM_SEVERITIES = ['Simple', 'Medium', 'Complex']
export const ENGAGEMENT_SKILLS = {
  'AI Platform & Runtime': ['Agent Runtime', 'Cloud Run', 'Gemini Enterprise Agent Platform'],
  Backend: ['Drools', 'FastAPI', 'Flask', 'Google Cloud functions', 'Microservices', 'Python', 'Rest API'],
  'Data & Databases': ['BigQuery', 'cloudSQL', 'CosmosDB', 'Fire Store', 'Neo4j', 'NoSQL', 'PosGresSQL', 'SQL Lite'],
  Frontend: ['CSS', 'HTML', 'React', 'React Native', 'React.js', 'Streamlit', 'Tailwind']
}

export const isEngagementSpace = team => Boolean(team?.lab_id || team?.labs?.id) && Boolean(team?.category?.trim()) && team.category.trim().toLowerCase() !== 'general'

// Keep matching Sub-Tasks attached to their parent even when a filter hides
// the parent itself. Only matching children are included in filtered results.
export function groupEngagementItems(items, matchingItems = items) {
  const byId = new Map(items.map(item => [item.id, item]))
  const matchingIds = new Set(matchingItems.map(item => item.id))
  const children = new Map()
  const roots = []
  for (const item of items) {
    const parent = byId.get(item.parent_id)
    if (item.item_type === 'Sub-Task' && parent && parent.id !== item.id && parent.item_type !== 'Sub-Task') {
      if (!children.has(parent.id)) children.set(parent.id, [])
      children.get(parent.id).push(item)
    } else roots.push(item)
  }
  return roots.flatMap(item => {
    const allChildren = children.get(item.id) || []
    const matchingChildren = allChildren.filter(child => matchingIds.has(child.id))
    if (!matchingIds.has(item.id) && !matchingChildren.length) return []
    return [{ item, children: matchingChildren, totalChildren: allChildren.length, isContext: !matchingIds.has(item.id) }]
  })
}

export function getEngagementAssigneeIds(item) {
  const ids = Array.isArray(item?.assignee_ids) ? item.assignee_ids
    : Array.isArray(item?.assignments) ? item.assignments.map(assignment => assignment.user_id)
      : item?.assignee_id ? [item.assignee_id] : []
  return [...new Set(ids.filter(Boolean))]
}
export function getEngagementAssignees(item) {
  const people = [...(item.assignees || []), ...(item.assignments || []).map(assignment => assignment.user),
    ...(item.assignee ? [{ ...item.assignee, id: item.assignee_id }] : [])].filter(Boolean)
  return getEngagementAssigneeIds(item).map(id => people.find(person => person.id === id) || { id, name: 'Assigned member' })
}
export const isEngagementAssignee = (item, userId) => getEngagementAssigneeIds(item).includes(userId)

export const emptyEngagementItem = () => ({ item_type: 'Feature', title: '', details: '', creation_date: localDate(), target_date: '', assignee_ids: [], status: 'New', priority: '', severity: '', parent_id: '', dependency_ids: [], tech_skills: [], additional_info: '' })
const localDate = () => {
  const date = new Date()
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}
const editableFields = ['item_type', 'title', 'details', 'creation_date', 'target_date', 'assignee_ids', 'status', 'priority', 'severity', 'parent_id', 'dependency_ids', 'tech_skills', 'additional_info']
export const validateEngagementItem = fields => {
  if (!ITEM_TYPES.includes(fields.item_type)) return 'Choose an item type.'
  if (!fields.title?.trim() || !fields.details?.trim()) return 'Name and details are required.'
  if (!fields.creation_date || !fields.target_date || fields.target_date < fields.creation_date) return 'Choose valid creation and target dates; the target cannot precede creation.'
  if (!ITEM_STATUSES.includes(fields.status)) return 'Choose a valid status.'
  if (fields.item_type === 'Sub-Task' && !fields.parent_id) return 'A Sub-Task requires a parent Feature or Task.'
  return null
}
export async function saveEngagementItem(client, teamId, fields, existing = null, { manageAssignments = true } = {}) {
  const error = validateEngagementItem(fields)
  if (error) throw new Error(error)
  const changes = Object.fromEntries(editableFields.map(key => [key, fields[key]]))
  for (const key of ['title', 'details', 'additional_info']) changes[key] = changes[key]?.trim() || ''
  for (const key of ['priority', 'severity']) changes[key] ||= null
  changes.assignee_ids = getEngagementAssigneeIds(fields)
  if (!manageAssignments) delete changes.assignee_ids
  changes.parent_id = fields.item_type === 'Sub-Task' ? fields.parent_id : null
  const result = await client.rpc('save_engagement_item', { p_team_id: teamId, p_id: existing?.id || null, p_expected_version: existing?.version || null, p_changes: changes })
  if (result.error) throw result.error
  return result.data
}
export async function fetchEngagementItems(client, teamId) {
  const query = client.from('engagement_items').select('*, assignee:users!engagement_items_assignee_id_fkey(id,name,email,employee_id), assignments:engagement_item_assignees(user_id,user:users!engagement_item_assignees_user_id_fkey(id,name,email,employee_id))').eq('team_id', teamId).order('item_number', { ascending: false })
  const rows = []
  while (true) {
    const { data, error } = await query.range(rows.length, rows.length + 499)
    if (error) throw error
    rows.push(...(data || []))
    if (!data || data.length < 500) return rows.map(row => ({ ...row, assignee_ids: getEngagementAssigneeIds(row), assignees: getEngagementAssignees(row) }))
  }
}
export async function fetchEngagementUpdates(client, itemId) {
  const rows = []
  while (true) {
    const { data, error } = await client.from('engagement_item_updates').select('*').eq('item_id', itemId)
      .order('created_at', { ascending: false }).order('id').range(rows.length, rows.length + 499)
    if (error) throw error
    rows.push(...(data || []))
    if (!data || data.length < 500) return rows
  }
}
