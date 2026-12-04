// Read-only external API keys. Key format: mise_live_<40 hex>. Only a SHA-256 hash is stored.
import { createHash } from 'crypto'
import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@supabase/supabase-js'
import { checkRateLimit } from '@/lib/rateLimit'

export function admin() {
  return createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!)
}

export const hashKey = (key: string) => createHash('sha256').update(key).digest('hex')

// Returns { rid } on success, or a ready error response.
export async function authApiKey(req: NextRequest): Promise<{ rid: string } | NextResponse> {
  const m = /^Bearer\s+(mise_live_[0-9a-f]{40})$/.exec(req.headers.get('authorization') || '')
  if (!m) return NextResponse.json({ error: 'unauthorized' }, { status: 401 })
  const db = admin()
  const { data } = await db.from('api_keys').select('id, restaurant_id, revoked_at').eq('key_hash', hashKey(m[1])).maybeSingle()
  if (!data || data.revoked_at) return NextResponse.json({ error: 'unauthorized' }, { status: 401 })
  if (!(await checkRateLimit(`apikey:${data.id}`, 60, 60_000))) {
    return NextResponse.json({ error: 'rate_limited', hint: '60 requests per minute' }, { status: 429 })
  }
  void db.from('api_keys').update({ last_used_at: new Date().toISOString() }).eq('id', data.id)
  return { rid: data.restaurant_id }
}
