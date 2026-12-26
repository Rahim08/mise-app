import { round2 } from './shiftForm'

// inkassations.expense/reason — общие для расхода менеджера и авансов (тег «Имя аванс €150,00·1fb7c57c»).
// Форма смены правит только своё: 11.12.2026 поверх аванса вписали другой расход, и аванс пропал.
const ADVANCE_TAG = /·[0-9a-f]{6,}$/i

function tagAmount(tag: string): number {
  const raw = (tag.replace(ADVANCE_TAG, '').split('аванс').pop() || '').replace(/[^\d.,]/g, '')
  const m = /^(.*?)(?:[.,](\d{1,2}))?$/.exec(raw)
  return Number(`${(m?.[1] || '').replace(/\D/g, '') || 0}.${m?.[2] || 0}`) || 0
}

export type InkSplit = { own: number; ownReason: string; advances: string[]; advanceTotal: number }

/** Разделяет строку инкассации на расход менеджера и авансы. own + advanceTotal всегда равно expense. */
export function splitInk(expense: number, reason: string): InkSplit {
  const parts = reason ? reason.split(', ') : []
  const advances = parts.filter(p => ADVANCE_TAG.test(p))
  const advanceTotal = Math.min(Math.max(0, expense), round2(advances.reduce((s, p) => s + tagAmount(p), 0)))
  return { own: round2(expense - advanceTotal), ownReason: parts.filter(p => !ADVANCE_TAG.test(p)).join(', '), advances, advanceTotal }
}

/** Причина для сохранения: текст менеджера + нетронутые теги авансов. Без правки — ровно загруженная строка. */
export function joinInkReason(ownReason: string, loadedReason: string): string {
  const loaded = splitInk(0, loadedReason)
  if (ownReason === loaded.ownReason) return loadedReason
  return [ownReason.trim(), ...loaded.advances].filter(Boolean).join(', ')
}
