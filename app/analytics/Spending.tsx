'use client'
// «Расходы за месяц»: расходы кассы и траты из инкассации в одних группах.
// Считает сервер (/api/analytics/spending, lib/spending.ts), здесь только показ и выгрузка.
import { useEffect, useState } from 'react'
import type { useTheme } from '@/hooks/useTheme'
import { useI18n } from '@/lib/i18n'
import { dd, fv } from '@/lib/format'
import { KEY_NO_REASON, KEY_PAYROLL, KEY_UNSPLIT, withoutSalary, type SpendEntry, type SpendGroup, type SpendReport, type SpendSource } from '@/lib/spending'
import { downloadCSV, makePdfDoc } from './exportFile'

type Theme = ReturnType<typeof useTheme>
type Tr = ReturnType<typeof useI18n>['t']
type Report = SpendReport & { month: string; currency: string; prevThrough: number | null; canMerge: boolean }
type Filter = 'all' | SpendSource
type Action = { action: 'merge'; from: string; to: string } | { action: 'split'; key: string }
export type SpendingState = { data: Report | null; failed: boolean; reload: () => void; act: (a: Action) => Promise<boolean> }

export function useSpending(restaurantId: string, month: string): SpendingState {
  const [attempt, setAttempt] = useState(0)
  const [result, setResult] = useState<{ scope: string; attempt: number; data: Report | null } | null>(null)
  const scope = `${restaurantId}:${month}`

  useEffect(() => {
    if (!restaurantId) return
    const request = new AbortController()
    fetch(`/api/analytics/spending?month=${month}`, { signal: request.signal, cache: 'no-store' })
      .then(async r => { if (!r.ok) throw new Error(String(r.status)); return (await r.json() as { data: Report }).data })
      .catch(() => null)
      .then(data => { if (!request.signal.aborted) setResult({ scope: `${restaurantId}:${month}`, attempt, data }) })
    return () => request.abort()
  }, [restaurantId, month, attempt])

  // После «Объединить» старые цифры остаются на экране, пока не придут новые; чужой месяц — нет.
  const current = result?.scope === scope ? result : null
  const reload = () => setAttempt(n => n + 1)
  return {
    data: current?.data ?? null, failed: !!current && !current.data && current.attempt === attempt, reload,
    act: async body => {
      try {
        const r = await fetch('/api/analytics/spending', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
        if (!r.ok) return false
        reload()
        return true
      } catch { return false }
    },
  }
}

const groupName = (g: { key: string; name: string }, tr: Tr) =>
  g.key === KEY_UNSPLIT ? tr('an.sp.unsplit') : g.key === KEY_PAYROLL ? tr('an.sp.payroll') : g.key === KEY_NO_REASON ? tr('an.sp.noReason') : g.name
const kindName = (e: SpendEntry, tr: Tr) =>
  e.kind === 'salary' ? tr('an.sp.kSalary') : e.kind === 'advance' ? tr('an.sp.kAdvance') : e.kind === 'extra' ? tr('an.sp.kExtra') : ''
const amountOf = (g: { total: number; cash: number; ink: number }, f: Filter) => f === 'all' ? g.total : g[f]
const cents = (n: number) => Math.round(n * 100) / 100

function SplitBar({ cash, ink, scale = 1, height, t }: { cash: number; ink: number; scale?: number; height: number; t: Theme }) {
  const total = cash + ink
  if (total <= 0) return <div style={{ height }} />
  return (
    <div aria-hidden style={{ height, borderRadius: height / 2, background: t.fill2, overflow: 'hidden' }}>
      <div style={{ display: 'flex', gap: cash > 0 && ink > 0 ? 2 : 0, height, width: `${Math.max(2, scale * 100)}%`, borderRadius: height / 2, overflow: 'hidden', transition: 'width .3s ease' }}>
        {cash > 0 && <div style={{ flex: cash, background: t.green }} />}
        {ink > 0 && <div style={{ flex: ink, background: t.orange }} />}
      </div>
    </div>
  )
}

function Legend({ data, t, tr }: { data: Report; t: Theme; tr: Tr }) {
  return (
    <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', gap: '6px 16px', marginTop: 10, fontSize: 13 }}>
      {([['an.sp.cash', data.cash, t.green], ['an.sp.ink', data.ink, t.orange]] as const).map(([key, value, color]) => (
        <span key={key} style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <span aria-hidden style={{ width: 8, height: 8, borderRadius: '50%', background: color }} />
          <span style={{ color: t.text2 }}>{tr(key)}</span>
          <span style={{ fontWeight: 700, color: t.text, fontVariantNumeric: 'tabular-nums' }}>{data.currency}{fv(value)}</span>
        </span>
      ))}
    </div>
  )
}

function LoadError({ state, t, tr }: { state: SpendingState; t: Theme; tr: Tr }) {
  return (
    <div role="alert" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, background: t.surface, borderRadius: 16, padding: '14px 16px', marginBottom: 16, boxShadow: t.sh }}>
      <span style={{ fontSize: 14, color: t.text2 }}>{tr('an.sp.error')}</span>
      <button onClick={state.reload} style={{ minHeight: 44, border: 'none', background: 'transparent', color: t.blue, font: 'inherit', fontSize: 14, fontWeight: 600, cursor: 'pointer' }}>{tr('an.sp.retry')}</button>
    </div>
  )
}

function GroupRow({ g, filter, max, whole, state, t, tr, onError }: {
  g: SpendGroup; filter: Filter; max: number; whole: number; state: SpendingState; t: Theme; tr: Tr; onError: () => void
}) {
  const [open, setOpen] = useState(false)
  const data = state.data!
  const value = amountOf(g, filter)
  const share = whole > 0 ? value / whole * 100 : 0
  const entries = g.entries.filter(e => filter === 'all' || e.source === filter)
  const name = groupName(g, tr)
  const money = (n: number) => `${data.currency}${fv(n)}`
  return (
    <div style={{ borderTop: `0.5px solid ${t.sep2}` }}>
      <button onClick={() => setOpen(o => !o)} aria-expanded={open} style={{ display: 'block', width: '100%', textAlign: 'left', font: 'inherit', color: t.text, background: 'transparent', border: 'none', padding: '12px 16px', cursor: 'pointer' }}>
        <span style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 12 }}>
          <span style={{ fontSize: 15, fontWeight: 600, minWidth: 0, overflowWrap: 'anywhere' }}>{name}</span>
          <span style={{ display: 'flex', alignItems: 'baseline', gap: 8, whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' }}>
            <span style={{ fontSize: 12, color: t.text2 }}>{share < 1 ? '<1' : Math.round(share)}%</span>
            <span style={{ fontSize: 15, fontWeight: 700 }}>{money(value)}</span>
          </span>
        </span>
        <span style={{ display: 'block', margin: '8px 0 0' }}>
          <SplitBar cash={filter === 'ink' ? 0 : g.cash} ink={filter === 'cash' ? 0 : g.ink} scale={value / max} height={6} t={t} />
        </span>
        {filter === 'all' && g.cash > 0 && g.ink > 0 && (
          <span style={{ display: 'block', fontSize: 12, color: t.text2, marginTop: 6, fontVariantNumeric: 'tabular-nums' }}>
            {tr('an.sp.cash')} {money(g.cash)} · {tr('an.sp.ink')} {money(g.ink)}
          </span>
        )}
      </button>
      {open && (
        <div style={{ padding: '0 16px 12px' }}>
          {g.key === KEY_UNSPLIT && <p style={{ margin: '0 0 8px', fontSize: 12.5, lineHeight: 1.45, color: t.text2 }}>{tr('an.sp.unsplitHint')}</p>}
          {entries.map((e, i) => {
            const about = [kindName(e, tr), e.note || (e.label.toLowerCase() !== name.toLowerCase() ? e.label : '')].filter(Boolean).join(' · ')
            return (
              <div key={i} style={{ display: 'grid', gridTemplateColumns: '44px 1fr auto', gap: 10, alignItems: 'baseline', padding: '7px 0', fontSize: 13, borderTop: i ? `0.5px solid ${t.sep2}` : 'none' }}>
                <span style={{ color: t.text2, fontVariantNumeric: 'tabular-nums' }}>{dd(e.date)}</span>
                <span style={{ minWidth: 0, overflowWrap: 'anywhere' }}>
                  <span aria-hidden style={{ display: 'inline-block', width: 7, height: 7, borderRadius: '50%', background: e.source === 'cash' ? t.green : t.orange, marginRight: 6 }} />
                  {tr(e.source === 'cash' ? 'an.sp.cash' : 'an.sp.ink')}
                  {about && <span style={{ display: 'block', color: t.text2, fontSize: 12, marginTop: 2 }}>{about}</span>}
                </span>
                <span style={{ fontWeight: 600, fontVariantNumeric: 'tabular-nums' }}>{money(e.amount)}</span>
              </div>
            )
          })}
          {g.members.length > 1 && (
            <div style={{ marginTop: 8, padding: '10px 12px', background: t.fill2, borderRadius: 12 }}>
              <div style={{ fontSize: 12, fontWeight: 600, color: t.text2 }}>{tr('an.sp.merged')}</div>
              {g.members.map((m, i) => (
                <div key={m.key} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, minHeight: 36, fontSize: 14 }}>
                  <span style={{ overflowWrap: 'anywhere' }}>{m.name}</span>
                  {i > 0 && data.canMerge && (
                    <button onClick={async () => { if (!await state.act({ action: 'split', key: m.key })) onError() }} style={{ minHeight: 36, border: 'none', background: 'transparent', color: t.blue, font: 'inherit', fontSize: 13, fontWeight: 600, cursor: 'pointer' }}>{tr('an.sp.split')}</button>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  )
}

export function SpendingReport({ state, t, wide, title, fileTag, canExport, onBack }: {
  state: SpendingState; t: Theme; wide: boolean; title: string; fileTag: string; canExport: boolean; onBack: () => void
}) {
  const { t: tr } = useI18n()
  const [filter, setFilter] = useState<Filter>('all')
  const [salary, setSalary] = useState(true)
  const [saveFailed, setSaveFailed] = useState(false)
  const [busy, setBusy] = useState(false)
  const full = state.data
  const bare = full && withoutSalary(full)
  const data = salary ? full : bare
  const paidSalary = full && bare ? cents(full.total - bare.total) : 0
  const heading = [title, tr('an.sp.sub'), salary ? '' : tr('an.sp.noSalary')].filter(Boolean).join(' · ')
  const whole = data ? amountOf(data, filter) : 0
  const sections = data ? (['expense', 'people'] as const).map(section => {
    const groups = data.groups.filter(g => g.section === section && amountOf(g, filter) > 0).sort((a, b) => amountOf(b, filter) - amountOf(a, filter))
    return { section, groups, total: cents(groups.reduce((s, g) => s + amountOf(g, filter), 0)) }
  }).filter(s => s.groups.length) : []
  const max = Math.max(1, ...sections.flatMap(s => s.groups.map(g => amountOf(g, filter))))
  const delta = data?.prev ? Math.round((data.total - data.prev) / data.prev * 100) : null

  const act = async (a: Action) => {
    setBusy(true); setSaveFailed(false)
    if (!await state.act(a)) setSaveFailed(true)
    setBusy(false)
  }

  // Фильтр «Касса/Инкассация» — только для просмотра. «Без зарплаты» действует и на выгрузку, с пометкой в заголовке.
  const file = `rashody_${fileTag}${salary ? '' : '_bez_zarplaty'}`
  const sectionName = (g: SpendGroup) => tr(g.section === 'expense' ? 'an.sp.expenses' : 'an.sp.people')
  const ordered = data ? [...data.groups].sort((a, b) => a.section === b.section ? b.total - a.total : a.section === 'expense' ? -1 : 1) : []
  const operations = ordered.flatMap(g => g.entries.map(e => ({ g, e }))).sort((a, b) => a.e.date.localeCompare(b.e.date))
  const describe = (g: SpendGroup, e: SpendEntry) => [kindName(e, tr), e.note || (e.label.toLowerCase() !== groupName(g, tr).toLowerCase() ? e.label : '')].filter(Boolean).join(' · ')
  const source = (e: SpendEntry) => tr(e.source === 'cash' ? 'an.sp.cash' : 'an.sp.ink')

  const exportCSV = () => {
    if (!data) return
    const n = (v: number) => v.toFixed(2).replace('.', ',') // с «;» Excel ждёт запятую, иначе сумма станет текстом
    downloadCSV(`${file}.csv`, [
      [tr('an.sp.title'), heading], [],
      ['', tr('an.sp.what'), tr('an.sp.cash'), tr('an.sp.ink'), tr('an.csvTotal')],
      ...ordered.map(g => [sectionName(g), groupName(g, tr), n(g.cash), n(g.ink), n(g.total)]),
      ['', tr('an.csvTotal'), n(data.cash), n(data.ink), n(data.total)], [],
      [tr('an.csvDate'), tr('an.sp.what'), tr('an.sp.from'), tr('an.csvAmount'), ''],
      ...operations.map(({ g, e }) => [e.date, groupName(g, tr), source(e), n(e.amount), describe(g, e)]),
    ])
  }

  const exportPDF = async () => {
    if (!data) return
    const doc = await makePdfDoc()
    const money = (v: number) => (data.currency === '₸' ? 'KZT ' : data.currency) + fv(v) // ₸ нет во встроенном шрифте
    const GREEN = [52, 199, 89] as const, ORANGE = [255, 149, 0] as const
    let y = 48
    const room = (need: number) => { if (y + need > 800) { doc.addPage(); y = 48 } }
    const right = (s: string, x: number) => doc.text(s, x, y, { align: 'right' })
    const fit = (s: string, width: number) => {
      const lines: string[] = doc.splitTextToSize(s, width)
      return lines.length > 1 ? lines[0].trimEnd() + '…' : s
    }
    const bar = (cash: number, ink: number, x: number, width: number, height: number) => {
      const c = width * cash / Math.max(cash + ink, 0.01)
      if (cash > 0) { doc.setFillColor(...GREEN); doc.rect(x, y, c, height, 'F') }
      if (ink > 0) { doc.setFillColor(...ORANGE); doc.rect(x + c, y, width - c, height, 'F') }
    }
    doc.setTextColor(20); doc.setFontSize(20); doc.text(tr('an.sp.title'), 40, y); y += 18
    doc.setFontSize(11); doc.setTextColor(120); doc.text(heading, 40, y); y += 34
    doc.setFontSize(26); doc.setTextColor(20); doc.text(money(data.total), 40, y); y += 12
    bar(data.cash, data.ink, 40, 515, 8); y += 24
    doc.setFontSize(10); doc.setTextColor(...GREEN); doc.text(`${tr('an.sp.cash')} ${money(data.cash)}`, 40, y)
    doc.setTextColor(...ORANGE); right(`${tr('an.sp.ink')} ${money(data.ink)}`, 555); y += 16
    doc.setFontSize(8.5); doc.setTextColor(140)
    for (const line of doc.splitTextToSize(tr('an.sp.note'), 515) as string[]) { doc.text(line, 40, y); y += 11 }
    y += 16

    for (const section of ['expense', 'people'] as const) {
      const rows = ordered.filter(g => g.section === section)
      if (!rows.length) continue
      room(70)
      doc.setFontSize(13); doc.setTextColor(20); doc.text(sectionName(rows[0]), 40, y)
      right(money(cents(rows.reduce((s, g) => s + g.total, 0))), 555); y += 16
      doc.setFontSize(8.5); doc.setTextColor(140); right(tr('an.sp.cash'), 385); right(tr('an.sp.ink'), 470); right(tr('an.csvTotal'), 555); y += 5
      doc.setDrawColor(215); doc.line(40, y, 555, y); y += 14
      const top = rows[0].total
      for (const g of rows) {
        room(20)
        doc.setFontSize(9.5); doc.setTextColor(20); doc.text(fit(groupName(g, tr), 150), 40, y)
        doc.setTextColor(110); right(g.cash ? money(g.cash) : '—', 385); right(g.ink ? money(g.ink) : '—', 470)
        doc.setTextColor(20); right(money(g.total), 555)
        y -= 6; bar(g.cash, g.ink, 200, Math.max(2, 105 * g.total / top), 5); y += 23
      }
      y += 14
    }

    doc.addPage(); y = 48
    const head = () => {
      doc.setFontSize(8.5); doc.setTextColor(140)
      doc.text(tr('an.csvDate'), 40, y); doc.text(tr('an.sp.what'), 85, y); doc.text(tr('an.sp.from'), 210, y); right(tr('an.csvAmount'), 555)
      y += 5; doc.setDrawColor(215); doc.line(40, y, 555, y); y += 14
    }
    head()
    for (const { g, e } of operations) {
      if (y > 795) { doc.addPage(); y = 48; head() }
      doc.setFontSize(9); doc.setTextColor(110); doc.text(dd(e.date), 40, y)
      doc.setTextColor(20); doc.text(fit(groupName(g, tr), 118), 85, y); right(money(e.amount), 555)
      if (e.source === 'cash') doc.setTextColor(...GREEN); else doc.setTextColor(...ORANGE)
      doc.text(source(e), 210, y)
      doc.setTextColor(130); doc.text(fit(describe(g, e), 190), 285, y); y += 16
    }
    doc.save(`${file}.pdf`)
  }

  const pill = { minHeight: 36, padding: '0 14px', borderRadius: 18, border: 'none', font: 'inherit', fontSize: 13, fontWeight: 600, cursor: 'pointer' } as const
  const card = { background: t.surface, borderRadius: 16, boxShadow: t.sh, marginBottom: 16, overflow: 'hidden' } as const

  return (
    <div>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 14 }}>
        <button onClick={onBack} aria-label={tr('an.back')} style={{ width: 44, height: 44, marginLeft: -8, border: 'none', background: 'transparent', color: t.text, cursor: 'pointer', display: 'grid', placeItems: 'center', flex: 'none' }}>
          <svg aria-hidden width="10" height="18" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" viewBox="0 0 10 18"><path d="M8 1L1 9l7 8" /></svg>
        </button>
        <div style={{ flex: 1, minWidth: 0 }}>
          <h2 style={{ margin: 0, fontSize: wide ? 20 : 17, lineHeight: 1.25, fontWeight: 700, letterSpacing: -0.3, color: t.text }}>{tr('an.sp.title')}</h2>
          <div style={{ fontSize: 13, color: t.text2 }}>{title} · {tr('an.sp.sub')}</div>
        </div>
        {canExport && !!data?.groups.length && <>
          <button onClick={exportCSV} style={{ ...pill, background: t.fill, color: t.text }}>Excel</button>
          <button onClick={() => void exportPDF()} style={{ ...pill, background: t.fill, color: t.text }}>PDF</button>
        </>}
      </div>

      {state.failed && <LoadError state={state} t={t} tr={tr} />}
      {!data && !state.failed && <div aria-busy style={{ ...card, height: 150 }} />}
      {full && !full.groups.length && <div style={{ ...card, padding: 32, textAlign: 'center', color: t.text2 }}>{tr('an.sp.empty')}</div>}

      {data && !!full?.groups.length && <>
        <div style={{ ...card, padding: 18 }}>
          <div style={{ fontSize: 13, color: t.text2 }}>{tr('an.sp.total')}</div>
          <div style={{ fontSize: 32, fontWeight: 700, letterSpacing: -0.8, color: t.text, fontVariantNumeric: 'tabular-nums' }}>{data.currency}{fv(data.total)}</div>
          {delta !== null && <div style={{ fontSize: 13, color: t.text2, marginTop: 2 }}>
            {delta > 0 ? '+' : delta < 0 ? '−' : ''}{Math.abs(delta)}% {data.prevThrough ? tr('an.sp.vsPrevDays', { n: data.prevThrough }) : tr('an.sp.vsPrev')}
          </div>}
          <div style={{ marginTop: 14 }}><SplitBar cash={data.cash} ink={data.ink} height={12} t={t} /></div>
          <Legend data={data} t={t} tr={tr} />
          {paidSalary > 0 && (
            <button role="switch" aria-checked={salary} onClick={() => setSalary(v => !v)} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 16, width: '100%', minHeight: 44, margin: '14px 0 0', padding: '12px 0 0', textAlign: 'left', font: 'inherit', color: t.text, background: 'transparent', border: 'none', borderTop: `0.5px solid ${t.sep2}`, cursor: 'pointer' }}>
              <span>
                <span style={{ display: 'block', fontSize: 15, fontWeight: 600 }}>{tr('an.sp.withSalary')}</span>
                <span style={{ display: 'block', fontSize: 12.5, color: t.text2, marginTop: 2, fontVariantNumeric: 'tabular-nums' }}>{tr('an.sp.paid', { n: `${data.currency}${fv(paidSalary)}` })}</span>
              </span>
              <span aria-hidden style={{ flex: 'none', width: 51, height: 31, borderRadius: 16, padding: 2, boxSizing: 'border-box', background: salary ? t.green : t.fill, transition: 'background .2s ease' }}>
                <span style={{ display: 'block', width: 27, height: 27, borderRadius: '50%', background: '#fff', boxShadow: '0 2px 6px rgba(0,0,0,.2)', transform: salary ? 'translateX(20px)' : 'none', transition: 'transform .2s ease' }} />
              </span>
            </button>
          )}
        </div>

        {data.suggestions.map(({ from, to }) => (
          <div key={from.key + to.key} style={{ ...card, padding: '12px 16px', display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: '8px 16px' }}>
            <span style={{ fontSize: 14, color: t.text }}>{tr('an.sp.same', { a: to.name, b: from.name })}</span>
            <span style={{ display: 'flex', gap: 8 }}>
              <button disabled={busy} onClick={() => void act({ action: 'split', key: from.key })} style={{ ...pill, background: t.fill, color: t.text }}>{tr('an.sp.different')}</button>
              <button disabled={busy} onClick={() => void act({ action: 'merge', from: from.key, to: to.key })} style={{ ...pill, background: t.blue, color: '#fff' }}>{tr('an.sp.merge')}</button>
            </span>
          </div>
        ))}
        {saveFailed && <p role="alert" style={{ margin: '0 4px 12px', fontSize: 13, color: t.red }}>{tr('an.sp.saveError')}</p>}

        <div role="group" className={wide ? 'analytics-web-mode' : undefined} style={{ display: 'flex', gap: 2, padding: 3, marginBottom: 16, background: t.fill, borderRadius: 12 }}>
          {([['all', 'an.sp.all'], ['cash', 'an.sp.cash'], ['ink', 'an.sp.ink']] as const).map(([id, key]) => (
            <button key={id} aria-pressed={filter === id} onClick={() => setFilter(id)} style={{ flex: 1, minHeight: 36, padding: '0 12px', borderRadius: 10, border: 'none', font: 'inherit', fontSize: 13, fontWeight: filter === id ? 700 : 500, cursor: 'pointer', background: filter === id ? t.surface : 'transparent', color: filter === id ? t.text : t.text2, boxShadow: filter === id ? t.sh2 : 'none' }}>{tr(key)}</button>
          ))}
        </div>

        <div className={wide && sections.length > 1 ? 'analytics-web-spend-columns' : undefined}>
          {sections.map(s => (
            <section key={s.section} style={card}>
              <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 12, padding: '14px 16px 12px' }}>
                <h3 style={{ margin: 0, fontSize: 17, fontWeight: 700, color: t.text }}>{tr(s.section === 'expense' ? 'an.sp.expenses' : 'an.sp.people')}</h3>
                <span style={{ fontSize: 15, fontWeight: 700, color: t.text2, fontVariantNumeric: 'tabular-nums' }}>{data.currency}{fv(s.total)}</span>
              </div>
              {s.groups.map(g => <GroupRow key={g.key} g={g} filter={filter} max={max} whole={whole} state={state} t={t} tr={tr} onError={() => setSaveFailed(true)} />)}
            </section>
          ))}
        </div>
        <p style={{ margin: '0 4px', fontSize: 12.5, lineHeight: 1.45, color: t.text2 }}>{tr('an.sp.note')}</p>
      </>}
    </div>
  )
}
