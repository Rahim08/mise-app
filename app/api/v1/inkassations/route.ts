import { NextRequest, NextResponse } from 'next/server'
import { authApiKey, admin, parseRange } from '@/lib/apiKeys'

// GET /api/v1/inkassations?from=&to= — inkassations (incl. salary fields) and balance top-ups.
export async function GET(req: NextRequest) {
  const a = await authApiKey(req)
  if (a instanceof NextResponse) return a
  const r = parseRange(req)
  if (r instanceof NextResponse) return r
  const db = admin()
  const [ink, top] = await Promise.all([
    db.from('inkassations').select('id, shift_id, date, amount, expense, reason, total, salary, salary_note')
      .eq('restaurant_id', a.rid).gte('date', r.from).lte('date', r.to).order('date'),
    db.from('inkassation_topups').select('id, date, amount, reason')
      .eq('restaurant_id', a.rid).gte('date', r.from).lte('date', r.to).order('date'),
  ])
  if (ink.error || top.error) return NextResponse.json({ error: 'query_failed' }, { status: 500 })
  return NextResponse.json({ inkassations: ink.data, topups: top.data })
}
