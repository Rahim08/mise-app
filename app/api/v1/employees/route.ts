import { NextRequest, NextResponse } from 'next/server'
import { authApiKey, admin } from '@/lib/apiKeys'

export async function GET(req: NextRequest) {
  const a = await authApiKey(req)
  if (a instanceof NextResponse) return a
  const { data, error } = await admin().from('employees')
    .select('id, name, salary, deduct_per_absence, card_amount, is_active').eq('restaurant_id', a.rid)
  if (error) return NextResponse.json({ error: 'query_failed' }, { status: 500 })
  return NextResponse.json({ data })
}
