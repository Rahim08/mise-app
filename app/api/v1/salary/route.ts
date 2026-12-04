import { NextRequest, NextResponse } from 'next/server'
import { authApiKey, admin, parseRange } from '@/lib/apiKeys'

// GET /api/v1/salary?from=&to= — salary payments, advances, absences for the range, monthly card amounts.
export async function GET(req: NextRequest) {
  const a = await authApiKey(req)
  if (a instanceof NextResponse) return a
  const r = parseRange(req)
  if (r instanceof NextResponse) return r
  const db = admin()
  const [pay, adv, abs, card] = await Promise.all([
    db.from('salary_payments').select('employee_id, period, amount, method, paid_at, note')
      .eq('restaurant_id', a.rid).gte('created_at', r.from).lte('created_at', `${r.to}T23:59:59Z`),
    db.from('salary_advances').select('employee_id, amount, date, note, period')
      .eq('restaurant_id', a.rid).gte('date', r.from).lte('date', r.to),
    db.from('shift_absences').select('employee_id, date, source, auto_reason')
      .eq('restaurant_id', a.rid).gte('date', r.from).lte('date', r.to),
    db.from('monthly_card_amounts').select('employee_id, month, card_amount')
      .eq('restaurant_id', a.rid).gte('month', r.from.slice(0, 7)).lte('month', r.to.slice(0, 7)),
  ])
  if (pay.error || adv.error || abs.error || card.error) return NextResponse.json({ error: 'query_failed' }, { status: 500 })
  return NextResponse.json({ payments: pay.data, advances: adv.data, absences: abs.data, card_amounts: card.data })
}
