// Файлы отчётов Аналитики: CSV для Excel и PDF с кириллицей.

// ── CSV EXPORT (Excel-compatible: ';' delimiter + UTF-8 BOM for Cyrillic) ──────
export function downloadCSV(filename: string, rows: (string | number)[][]) {
  const esc = (cell: string | number) => {
    let s = String(cell ?? '')
    if (/^[=+\-@]/.test(s) && !/^-?[\d.,]+$/.test(s)) s = `'${s}` // заметка не должна стать формулой в Excel
    return /[";\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
  }
  const csv = rows.map(r => r.map(esc).join(';')).join('\r\n')
  const blob = new Blob(['﻿' + csv], { type: 'text/csv;charset=utf-8;' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  document.body.removeChild(a)
  URL.revokeObjectURL(url)
}

// ── PDF EXPORT (jsPDF + embedded PT Sans for Cyrillic) ─────────────────────────
export async function makePdfDoc() {
  const { jsPDF } = await import('jspdf')
  const { ptSansBase64 } = await import('@/lib/ptSansFont')
  const doc = new jsPDF({ unit: 'pt', format: 'a4' })
  doc.addFileToVFS('PTSans.ttf', ptSansBase64)
  doc.addFont('PTSans.ttf', 'PTSans', 'normal')
  doc.setFont('PTSans')
  return doc
}

export function pdfTable(doc: Awaited<ReturnType<typeof makePdfDoc>>, title: string, headers: string[], rows: string[][], colX: number[]) {
  doc.setFontSize(15); doc.text(title, 40, 40)
  let y = 64
  doc.setFontSize(9)
  doc.setTextColor(130); headers.forEach((h, i) => doc.text(h, colX[i], y)); doc.setTextColor(20)
  y += 5; doc.setDrawColor(210); doc.line(40, y, 555, y); y += 15
  rows.forEach((r, ri) => {
    if (y > 800) { doc.addPage(); y = 56 }
    if (ri === rows.length - 1) { doc.setDrawColor(210); doc.line(40, y - 11, 555, y - 11) }
    r.forEach((c, i) => doc.text(String(c ?? ''), colX[i], y))
    y += 16
  })
}
