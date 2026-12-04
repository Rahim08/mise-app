import { NextRequest, NextResponse } from 'next/server'
import { authApiKey, admin, parseRange } from '@/lib/apiKeys'

// GET /api/v1/shifts?from=YYYY-MM-DD&to=YYYY-MM-DD
// Shifts with their expenses and inkassations. Salary data: see /salary and /inkassations.
export async function GET(req: NextRequest) {
  const a = await authApiKey(req)
  if (a instanceof NextResponse) return a
  const r = parseRange(req)
  if (r instanceof NextResponse) return r
  const { from, to } = r
  const db = admin()
  const { data: shifts, error } = await db.from('shifts').select('*')
    .eq('restaurant_id', a.rid).gte('date', from).lte('date', to).order('opened_at', { ascending: true })
  if (error) return NextResponse.json({ error: 'query_failed' }, { status: 500 })
  const ids = (shifts || []).map(s => s.id)
  if (!ids.length) return NextResponse.json({ data: [] })
  const [ex, ink] = await Promise.all([
    db.from('shift_expenses').select('shift_id, category_name, amount, note, employee_id, is_paid').in('shift_id', ids),
    db.from('inkassations').select('shift_id, amount, expense, reason, salary, salary_note').in('shift_id', ids),
  ])
  if (ex.error || ink.error) return NextResponse.json({ error: 'query_failed' }, { status: 500 })
  const data = (shifts || []).map(s => ({
    ...s,
    expenses: (ex.data || []).filter(e => e.shift_id === s.id),
    inkassations: (ink.data || []).filter(i => i.shift_id === s.id),
  }))
  return NextResponse.json({ data })
}
