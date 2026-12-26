import { NextRequest } from 'next/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Caller } from '@/lib/apiAuth'
import { GET, POST } from './route'

const state = vi.hoisted(() => ({
  caller: null as Caller | null, official: true, aliasMissing: false, status: 'active',
  writes: [] as Record<string, unknown>[], urls: [] as URL[],
}))
vi.mock('@/lib/apiAuth', () => ({ resolveCaller: async () => state.caller, isOfficial: async () => state.official }))

const expense = (date: string, amount: number, over = {}) => ({
  shift_id: 'a', category_name: 'Табак', amount, employee_id: null, note: null, is_paid: true, paid_shift_id: null, shift: { date }, ...over,
})
const rows: Record<string, Record<string, unknown>[]> = {
  shift_expenses: [expense('2026-10-05', 280), expense('2026-10-06', 999, { is_paid: false }), expense('2026-10-07', 888, { paid_shift_id: 'b' }), expense('2026-09-07', 100)],
  inkassations: [{ date: '2026-10-09', expense: 500, reason: 'табак 400/Артем 100', salary: 300, salary_note: 'Артемий: €300,00' }],
  expense_categories: [{ name: 'Табак' }], employees: [{ name: 'Артемий' }],
}

// Настоящий построитель запросов Supabase, подменена только сеть.
vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'https://fixture.invalid')
vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'test')
vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(input instanceof Request ? input.url : String(input))
  state.urls.push(url)
  const table = url.pathname.split('/').pop()!
  if (init?.method === 'POST') { state.writes.push(JSON.parse(String(init.body))); return new Response(null, { status: 201 }) }
  if (table === 'restaurants') return Response.json({ currency: '€', subscription_status: state.status })
  if (table === 'spend_aliases') return state.aliasMissing ? Response.json({ code: 'PGRST205', message: 'missing' }, { status: 404 }) : Response.json([])
  const range = url.searchParams.getAll(table === 'shift_expenses' ? 'shift.date' : 'date').map(v => v.slice(4))
  return Response.json(rows[table].filter(r => {
    const date = (r.shift as { date: string } | undefined)?.date ?? r.date
    return !range.length || (String(date) >= range[0] && String(date) <= range[1])
  }))
})

const get = (month = '2026-10') => GET(new NextRequest(`https://fixture.invalid/api?month=${month}`))
const post = (body: unknown) => POST(new NextRequest('https://fixture.invalid/api', { method: 'POST', body: JSON.stringify(body) }))

beforeEach(() => Object.assign(state, { caller: { rid: 'r1', owner: true, apps: [] }, official: true, aliasMissing: false, status: 'active', writes: [], urls: [] }))

describe('GET /api/analytics/spending', () => {
  it('joins both sources and skips unpaid and already settled debts', async () => {
    const { data } = await (await get()).json()
    expect(data).toMatchObject({ month: '2026-10', currency: '€', total: 1080, cash: 280, ink: 800, prev: 100, canMerge: true })
    expect(data.groups[0]).toMatchObject({ name: 'Табак', total: 680, cash: 280, ink: 400 })
    expect(data.suggestions).toHaveLength(1)
  })

  it('reads only the caller’s restaurant', async () => {
    await get()
    const scoped = state.urls.filter(u => !u.pathname.endsWith('/restaurants'))
    expect(scoped.length).toBeGreaterThan(5)
    for (const url of scoped) expect(url.searchParams.get('restaurant_id')).toBe('eq.r1')
  })

  it('works before the alias migration, without merge controls', async () => {
    state.aliasMissing = true
    const res = await get()
    expect(res.status).toBe(200)
    expect((await res.json()).data).toMatchObject({ total: 1080, canMerge: false, suggestions: [] })
  })

  it('checks access, subscription and the month', async () => {
    expect((await get('2026-13')).status).toBe(400)
    state.caller = { rid: 'r1', owner: false, apps: ['people'] }
    expect((await get()).status).toBe(403)
    state.caller = { rid: 'r1', owner: false, apps: ['analytics'] }
    expect((await get()).status).toBe(200)
    state.status = 'canceled'
    expect((await get()).status).toBe(403)
    state.caller = null
    expect((await get()).status).toBe(401)
  })
})

describe('POST /api/analytics/spending', () => {
  it('stores merge and split for the caller’s restaurant', async () => {
    expect((await post({ action: 'merge', from: 'p:артем', to: 'p:артемий', restaurant_id: 'other' })).status).toBe(200)
    expect((await post({ action: 'split', key: 'николай' })).status).toBe(200)
    expect(state.writes).toEqual([
      { restaurant_id: 'r1', alias_key: 'p:артем', target_key: 'p:артемий' },
      { restaurant_id: 'r1', alias_key: 'николай', target_key: 'николай' },
    ])
  })

  it('refuses bad input and staff without a manager role', async () => {
    for (const body of [null, {}, { action: 'merge', from: 'a', to: 'a' }, { action: 'split', key: 'x:payroll' }, { action: 'split', key: 'a'.repeat(201) }]) {
      expect((await post(body)).status).toBe(400)
    }
    state.official = false
    expect((await post({ action: 'split', key: 'a' })).status).toBe(403)
    expect(state.writes).toEqual([])
  })
})
