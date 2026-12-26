// GET  /api/analytics/spending?month=YYYY-MM — «Расходы за месяц»: касса + инкассация вместе.
// POST /api/analytics/spending { action: 'merge', from, to } | { action: 'split', key }
// Расчёт — lib/spending.ts; веб и iOS показывают один и тот же ответ.
import { NextRequest, NextResponse } from 'next/server'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { readObject } from '@/app/api/requestBody'
import { withRollup } from '@/app/api/v1/expenses/rollup'
import { isOfficial, resolveCaller, type Caller } from '@/lib/apiAuth'
import { monthBounds } from '@/lib/peopleSalary'
import { isActiveStatus } from '@/lib/plans'
import { buildSpending, type SpendAlias, type SpendExpenseRow, type SpendInkRow } from '@/lib/spending'

export const dynamic = 'force-dynamic'

const PAGE = 1000 // потолок строк PostgREST: без страниц большой месяц молча обрезался бы
const missingTable = (e: { code?: string } | null) => !!e && (e.code === '42P01' || e.code === 'PGRST205')
const serviceClient = () => createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!)

async function authorize(req: NextRequest): Promise<{ caller: Caller; admin: SupabaseClient; currency: string } | NextResponse> {
  const caller = await resolveCaller(req)
  if (!caller) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  if (!caller.owner && !caller.apps.includes('analytics')) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  const admin = serviceClient()
  const { data, error } = await admin.from('restaurants').select('currency, subscription_status').eq('id', caller.rid).single()
  if (error) return NextResponse.json({ error: 'Report could not be loaded' }, { status: 503 })
  // То же правило, что в /api/db: владельца не блокируем, иначе он не дойдёт до оплаты.
  if (!caller.owner && !isActiveStatus(data.subscription_status)) {
    return NextResponse.json({ error: 'Subscription inactive', code: 'subscription_inactive' }, { status: 403 })
  }
  return { caller, admin, currency: data.currency || '€' }
}

type RawExpense = Omit<SpendExpenseRow, 'date'> & { shift_id: string; is_paid: boolean; paid_shift_id: string | null; shift: { date: string } }

async function loadRange(admin: SupabaseClient, rid: string, from: string, to: string) {
  const expenses: SpendExpenseRow[] = []
  for (let at = 0; ; at += PAGE) {
    const { data, error } = await admin.from('shift_expenses')
      .select('shift_id, category_name, amount, employee_id, note, is_paid, paid_shift_id, shift:shifts!shift_expenses_shift_id_fkey!inner(date)')
      .eq('restaurant_id', rid).gte('shift.date', from).lte('shift.date', to).order('id').range(at, at + PAGE - 1).returns<RawExpense[]>()
    if (error) throw error
    for (const row of data) if (withRollup(row).counts_in_rollup) expenses.push({ ...row, date: row.shift.date })
    if (data.length < PAGE) break
  }
  const { data: inks, error } = await admin.from('inkassations').select('date, expense, reason, salary, salary_note')
    .eq('restaurant_id', rid).gte('date', from).lte('date', to).order('date').returns<SpendInkRow[]>()
  if (error) throw error
  return { expenses, inks }
}

const iso = (d: Date) => d.toISOString().slice(0, 10)

export async function GET(req: NextRequest) {
  const auth = await authorize(req)
  if (auth instanceof NextResponse) return auth
  const { caller, admin, currency } = auth
  const bounds = monthBounds(req.nextUrl.searchParams.get('month') || '')
  if (!bounds) return NextResponse.json({ error: 'Invalid month' }, { status: 400 })
  const { monthStart, monthEnd } = bounds
  const prevEnd = new Date(`${monthStart}T00:00:00Z`); prevEnd.setUTCDate(0)
  const prevStart = `${iso(prevEnd).slice(0, 7)}-01`

  try {
    const [current, before, cats, emps, aliases, official] = await Promise.all([
      loadRange(admin, caller.rid, monthStart, monthEnd),
      loadRange(admin, caller.rid, prevStart, iso(prevEnd)),
      admin.from('expense_categories').select('name').eq('restaurant_id', caller.rid),
      admin.from('employees').select('name').eq('restaurant_id', caller.rid),
      admin.from('spend_aliases').select('alias_key, target_key').eq('restaurant_id', caller.rid).returns<SpendAlias[]>(),
      isOfficial(admin, caller),
    ])
    const failed = cats.error || emps.error || (missingTable(aliases.error) ? null : aliases.error)
    if (failed) throw failed

    // Незаконченный месяц сравниваем с теми же днями прошлого, а не с целым.
    const dates = [...current.expenses, ...current.inks].map(r => r.date.slice(8, 10))
    const through = iso(new Date()) <= monthEnd && dates.length ? dates.reduce((a, b) => a > b ? a : b) : null
    const comparable = <T extends { date: string }>(rows: T[]) => through ? rows.filter(r => r.date.slice(8, 10) <= through) : rows
    const hasPrevious = before.expenses.length + before.inks.length > 0

    const report = buildSpending({
      ...current,
      previous: hasPrevious ? { expenses: comparable(before.expenses), inks: comparable(before.inks) } : null,
      categories: (cats.data || []).map(c => c.name || ''), employees: (emps.data || []).map(e => e.name || ''),
      aliases: aliases.data || [],
    })
    const canMerge = !aliases.error && official
    return NextResponse.json({ data: {
      month: monthStart.slice(0, 7), currency, ...report, suggestions: canMerge ? report.suggestions : [],
      prevThrough: hasPrevious && through ? Number(through) : null, canMerge,
    } })
  } catch (e) {
    console.error('[api/analytics/spending] query failed', e)
    return NextResponse.json({ error: 'Report could not be loaded' }, { status: 503 })
  }
}

const validKey = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= 200 && !v.startsWith('x:')

export async function POST(req: NextRequest) {
  const auth = await authorize(req)
  if (auth instanceof NextResponse) return auth
  const { caller, admin } = auth
  if (!await isOfficial(admin, caller)) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  const body = await readObject(req)
  const table = admin.from('spend_aliases')

  let error: { code?: string } | null
  if (body?.action === 'merge' && validKey(body.from) && validKey(body.to) && body.from !== body.to) {
    // to — ключ существующей группы, он уже разрешён до конца, поэтому петли не возникает.
    error = (await table.upsert({ restaurant_id: caller.rid, alias_key: body.from, target_key: body.to }, { onConflict: 'restaurant_id,alias_key' })).error
  } else if (body?.action === 'split' && validKey(body.key)) {
    error = (await table.upsert({ restaurant_id: caller.rid, alias_key: body.key, target_key: body.key }, { onConflict: 'restaurant_id,alias_key' })).error
  } else return NextResponse.json({ error: 'Bad request' }, { status: 400 })

  if (error) {
    console.error('[api/analytics/spending] alias write failed', error)
    return NextResponse.json({ error: 'Could not save' }, { status: missingTable(error) ? 409 : 503 })
  }
  return NextResponse.json({ ok: true })
}
