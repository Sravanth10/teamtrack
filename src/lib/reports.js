// Excel stores dates without a timezone. Preserve the local calendar date/time
// displayed in TeamTrack when converting it to Excel's date representation.
export const toExcelDate = (value, includeTime = false) => {
  if (!value) return null
  const date = value instanceof Date ? value : new Date(value)
  if (Number.isNaN(date.getTime())) return null
  return new Date(Date.UTC(
    date.getFullYear(), date.getMonth(), date.getDate(),
    includeTime ? date.getHours() : 0,
    includeTime ? date.getMinutes() : 0,
    includeTime ? date.getSeconds() : 0
  ))
}

export const getLabReportData = (tasks) => {
  const headers = [
    'Member Name', 'Team Name', 'Team Description', 'Task Name',
    'Task Description', 'Task Date', 'Deadline', 'Status of Task',
    'Progress Note', 'Note Date'
  ]
  const rows = tasks.flatMap(task => {
    const notes = task.task_updates?.length
      ? [...task.task_updates].sort((a, b) => new Date(a.created_at) - new Date(b.created_at))
      : [null]
    return notes.map(note => [
      task.users?.name || task.users?.email || 'Unassigned',
      task.teams?.name || 'N/A',
      task.teams?.description || '',
      task.title || '',
      task.description || '',
      toExcelDate(task.created_at),
      toExcelDate(task.deadline),
      task.title === 'Leave' ? 'Leave' : task.status,
      note?.note || '',
      toExcelDate(note?.created_at, true)
    ])
  })
  return {
    headers, rows,
    columnFormats: { 6: 'dd mmm yyyy', 7: 'dd mmm yyyy', 10: 'dd mmm yyyy hh:mm' }
  }
}

export const buildExcelReport = async (report) => {
  // Load the workbook library only when an export is requested.
  const { default: ExcelJS } = await import('exceljs')
  const workbook = new ExcelJS.Workbook()
  workbook.creator = 'TeamTrack'
  const sheets = report.sheets || [report]
  sheets.forEach(({ sheetName, headers, rows, columnFormats = {} }, sheetIndex) => {
    const sheet = workbook.addWorksheet(sheetName, {
      views: [{ state: 'frozen', ySplit: 1 }],
      properties: { defaultRowHeight: 30 }
    })
    sheet.addTable({
      name: sheetIndex ? `TeamTrackReport${sheetIndex + 1}` : 'TeamTrackReport', ref: 'A1', headerRow: true, totalsRow: false,
      style: { theme: 'TableStyleMedium2', showRowStripes: true },
      columns: headers.map(name => ({ name, filterButton: true })),
      rows
    })
    sheet.columns.forEach((column, index) => {
      let width = headers[index].length + 3
      column.eachCell(cell => {
        const length = cell.value instanceof Date ? 20 : String(cell.value ?? '')
          .split(/\r?\n/).reduce((longest, line) => Math.max(longest, line.length), 0)
        width = Math.max(width, length + 2)
      })
      column.width = Math.min(60, Math.max(16, width))
      column.alignment = { vertical: 'top', wrapText: true }
      if (columnFormats[index + 1]) column.numFmt = columnFormats[index + 1]
    })
    const header = sheet.getRow(1)
    header.height = 32
    header.font = { bold: true, color: { argb: 'FFFFFFFF' } }
    header.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1E3A5F' } }
  })
  return workbook.xlsx.writeBuffer()
}

export const downloadExcelReport = async ({ filename, ...report }) => {
  const buffer = await buildExcelReport(report)
  const blob = new Blob([buffer], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
  })
  const url = URL.createObjectURL(blob)
  let link
  try {
    link = document.createElement('a')
    link.href = url
    link.download = filename
    document.body.appendChild(link)
    link.click()
  } finally {
    link?.remove()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  }
}
