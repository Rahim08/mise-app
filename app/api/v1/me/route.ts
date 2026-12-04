import { NextRequest, NextResponse } from 'next/server'
import { authApiKey, admin } from '@/lib/apiKeys'

export async function GET(req: NextRequest) {
  const a = await authApiKey(req)
  if (a instanceof NextResponse) return a
  const { data } = await admin().from('restaurants').select('id, name').eq('id', a.rid).single()
  return NextResponse.json({ restaurant: data, access: 'read-only' })
}
