import { NextRequest, NextResponse } from 'next/server'
import { authApiKey, admin } from '@/lib/apiKeys'

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/
const MAX_DAYS = 92

// GET /api/v1/shifts?from=YYYY-MM-DD&to=YYYY-MM-DD
// Shifts with their expenses and inkassations. Salary data (employee rows, salary fields) is excluded.
export async function GET(req: NextRequest) {
  const a = await authApiKey(req)
  if (a instanceof NextResponse) return a
  const from = req.nextUrl.searchParams.get('from') || ''
  const to = req.nextUrl.searchParams.get('to') || ''
  if (!DATE_RE.test(from) || !DATE_RE.test(to) || from > to) {
    return NextResponse.json({ error: 'bad_range', hint: 'from and to as YYYY-MM-DD, from <= to' }, { status: 400 })
  }
  if ((Date.parse(to) - Date.parse(from)) / 86_400_000 > MAX_DAYS) {
    return NextResponse.json({ error: 'range_too_long', hint: `max ${MAX_DAYS} days` }, { status: 400 })
  }
  const db = admin()
  const { data: shifts, error } = await db.from('shifts').select('*')
    .eq('restaurant_id', a.rid).gte('date', from).lte('date', to).order('opened_at', { ascending: true })
  if (error) return NextResponse.json({ error: 'query_failed' }, { status: 500 })
  const ids = (shifts || []).map(s => s.id)
  if (!ids.length) return NextResponse.json({ data: [] })
  const [ex, ink] = await Promise.all([
    db.from('shift_expenses').select('shift_id, category_name, amount, note, is_paid').in('shift_id', ids).is('employee_id', null),
    db.from('inkassations').select('shift_id, amount, expense, reason').in('shift_id', ids),
  ])
  if (ex.error || ink.error) return NextResponse.json({ error: 'query_failed' }, { status: 500 })
  const data = (shifts || []).map(s => ({
    ...s,
    expenses: (ex.data || []).filter(e => e.shift_id === s.id),
    inkassations: (ink.data || []).filter(i => i.shift_id === s.id),
  }))
  return NextResponse.json({ data })
}
