// Usage: node --env-file=.env.local scripts/create-api-key.mjs <restaurant_id> "<key name>"
// Prints the key ONCE. Requires docs/migrations/api-keys-2026-12-04.sql applied.
import { createClient } from '@supabase/supabase-js'
import { createHash, randomBytes } from 'crypto'

const [rid, name] = process.argv.slice(2)
if (!rid || !name) { console.error('usage: create-api-key.mjs <restaurant_id> "<name>"'); process.exit(1) }
const key = `mise_live_${randomBytes(20).toString('hex')}`
const db = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY)
const { error } = await db.from('api_keys').insert({
  restaurant_id: rid, name,
  key_hash: createHash('sha256').update(key).digest('hex'),
  key_prefix: key.slice(0, 18),
})
if (error) { console.error(error.message); process.exit(1) }
console.log(key)
