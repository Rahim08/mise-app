import { NextRequest, NextResponse } from 'next/server'
import { authApiKey, admin, parseRange } from '@/lib/apiKeys'

// GET /api/v1/expenses?from=&to= — all shift expenses (incl. salary-related, employee_id set) with shift date.
export async function GET(req: NextRequest) {
  const a = await authApiKey(req)
  if (a instanceof NextResponse) return a
  const r = parseRange(req)
  if (r instanceof NextResponse) return r
  const db = admin()
  const { data: shifts, error } = await db.from('shifts').select('id, date')
    .eq('restaurant_id', a.rid).gte('date', r.from).lte('date', r.to)
  if (error) return NextResponse.json({ error: 'query_failed' }, { status: 500 })
  const dates = new Map((shifts || []).map(s => [s.id, s.date]))
  if (!dates.size) return NextResponse.json({ data: [] })
  const { data, error: e2 } = await db.from('shift_expenses')
    .select('id, shift_id, category_name, amount, note, employee_id, is_paid, paid_at, is_custom')
    .eq('restaurant_id', a.rid).in('shift_id', [...dates.keys()])
  if (e2) return NextResponse.json({ error: 'query_failed' }, { status: 500 })
  return NextResponse.json({ data: (data || []).map(e => ({ ...e, date: dates.get(e.shift_id) })) })
}
