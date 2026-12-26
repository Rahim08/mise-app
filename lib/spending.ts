// Общий отчёт «Расходы за месяц»: расходы кассы (shift_expenses) + траты из инкассации
// (inkassations.expense/salary) в одних и тех же группах.
//
// Причину траты из инкассации менеджер пишет свободным текстом («550-Коля/840-табак»), поэтому
// её надо разобрать на суммы. Правило: части ВСЕГДА дают ровно записанную сумму. Если текст
// с суммой не сходится, запись не делится, а показывается целиком, без догадок.
//
// Перевод касса → инкассация (inkassations.amount) — не трата, сюда не входит.
// Считает только сервер (/api/analytics/spending): веб и iOS показывают готовый ответ.

export type SpendSource = 'cash' | 'ink'
export type SpendKind = 'expense' | 'salary' | 'advance' | 'extra'
export type SpendSection = 'expense' | 'people'

export type SpendEntry = { date: string; source: SpendSource; kind: SpendKind; label: string; note: string | null; amount: number }
export type SpendMember = { key: string; name: string }
export type SpendGroup = {
  key: string; name: string; section: SpendSection
  total: number; cash: number; ink: number; prev: number | null
  members: SpendMember[]; entries: SpendEntry[]
}
export type SpendReport = {
  total: number; cash: number; ink: number; prev: number | null
  /** Сколько из prev было зарплатой: без этого сравнение «без зарплаты» было бы с полным месяцем. */
  prevSalary: number | null
  groups: SpendGroup[]
  suggestions: { from: SpendMember; to: SpendMember }[]
}

export type SpendExpenseRow = { date: string; category_name: string | null; amount: number | string | null; employee_id: string | null; note: string | null }
export type SpendInkRow = { date: string; expense: number | string | null; reason: string | null; salary: number | string | null; salary_note: string | null }
/** alias_key → target_key. Строка «сама на себя» значит «не объединять». */
export type SpendAlias = { alias_key: string; target_key: string }

// Группы без собственного имени: подпись переводит клиент.
export const KEY_UNSPLIT = 'x:unsplit'
export const KEY_PAYROLL = 'x:payroll'
export const KEY_NO_REASON = 'x:noreason'

const toCents = (v: number | string | null | undefined) => Math.round(Number(v || 0) * 100) || 0
const fromCents = (c: number) => c / 100
/** Аванс — тоже выплаченная зарплата, только раньше срока. «Экстра» зарплатой не считается. */
const isSalary = (kind: SpendKind) => kind === 'salary' || kind === 'advance'

// ── Разбор текста ────────────────────────────────────────────────────────────

const ADVANCE_TAG = /([^,/;·]*?аванс)\s*[^\d·,/;]*(\d[\d\s.,]*)·[0-9a-f]{6,}/giu
const SEPARATOR = /[/;\n+]|,(?!\d)|\.\s+/u
// «1 300,00», «3.700», «400.00», «155». Число, приклеенное к слову («3х»), суммой не считается.
const NUM_SPACED = /(?<![\p{L}\d])\d{1,3}(?:[ .\u00a0\u202f]\d{3})+(?:,\d{1,2})?(?![\p{L}\d])|(?<![\p{L}\d])\d+(?:[.,]\d{1,2})?(?![\p{L}\d])/gu
const NUM_PLAIN = /(?<![\p{L}\d])\d{1,3}(?:\.\d{3})+(?:,\d{1,2})?(?![\p{L}\d])|(?<![\p{L}\d])\d+(?:[.,]\d{1,2})?(?![\p{L}\d])/gu

function numberCents(raw: string): number {
  const m = /^(.*?)(?:[.,](\d{1,2}))?$/.exec(raw.trim())
  return Number((m?.[1] || '').replace(/\D/g, '') || 0) * 100 + Number((m?.[2] || '').padEnd(2, '0') || 0)
}

const cleanLabel = (s: string) => s.replace(/[€$₸₼₺₴£₽]/g, ' ').replace(/\s+/g, ' ').replace(/^[\s\-–—:.,=]+|[\s\-–—:,=]+$/gu, '')

export type ReasonPart = { label: string; cents: number; kind: SpendKind; unsplit?: boolean; payroll?: boolean }

function pieceParts(piece: string, re: RegExp): { label: string; cents: number | null }[] {
  const nums = [...piece.matchAll(re)]
  if (!nums.length) return cleanLabel(piece) ? [{ label: cleanLabel(piece), cents: null }] : []
  const end = (i: number) => nums[i].index + nums[i][0].length
  const numberFirst = !cleanLabel(piece.slice(0, nums[0].index))
  return nums.map((n, i) => ({
    cents: numberCents(n[0]),
    label: cleanLabel(numberFirst
      ? piece.slice(end(i), nums[i + 1]?.index ?? piece.length)
      : piece.slice(i ? end(i - 1) : 0, n.index) + (i === nums.length - 1 ? ' ' + piece.slice(end(i)) : '')),
  }))
}

/** Разбирает причину траты из инкассации. Сумма частей всегда равна expenseCents. */
export function parseReason(reason: string | null, expenseCents: number): ReasonPart[] {
  if (expenseCents <= 0) return []
  const parts: ReasonPart[] = []
  let left = expenseCents
  // Авансы пишет само приложение: у них точная сумма в теге.
  const rest = (reason || '').replace(ADVANCE_TAG, (_, label: string, sum: string) => {
    const cents = Math.min(left, numberCents(sum.replace(/[\s,.]+$/, '')))
    if (cents > 0) parts.push({ label: cleanLabel(label), cents, kind: 'advance' })
    left -= cents
    return ' / '
  })
  if (left <= 0) return parts

  const whole = cleanLabel(rest.replace(/^[\s/,]+|[\s/,]+$/g, ''))
  if (!whole) return [...parts, { label: '', cents: left, kind: 'expense' }]
  const kindOf = (label: string): SpendKind => /аванс/iu.test(label) ? 'advance' : isPayrollText(label) ? 'salary' : 'expense'

  for (const re of [NUM_SPACED, NUM_PLAIN]) {
    const found: { label: string; cents: number | null }[] = []
    for (const p of rest.split(SEPARATOR).flatMap(piece => pieceParts(piece, re))) {
      const last = found[found.length - 1]
      // «Конверт оф. 200»: сумма без подписи относится к предыдущей части.
      if (!p.label && last && last.cents === null) last.cents = p.cents
      else found.push(p)
    }
    if (found.some(p => !p.label)) continue
    const known = found.reduce((s, p) => s + (p.cents || 0), 0)
    const open = found.filter(p => p.cents === null)
    if (known !== left) {
      // Сумма не указана ровно у одной части — ей достаётся остаток.
      if (known > left || open.length !== 1) continue
      open[0].cents = left - known
    }
    // «Зп,Неля-640»: пометка без суммы относится к следующей части (если это человек, решает buildSpending).
    const marked = (i: number) => i > 0 && !found[i - 1].cents && isPayrollText(found[i - 1].label) && !norm(found[i - 1].label.replace(PAYROLL, ' '))
    return [...parts, ...found.flatMap((p, i): ReasonPart[] => p.cents
      ? [{ label: p.label, cents: p.cents, kind: kindOf(p.label), ...(marked(i) ? { payroll: true } : {}) }] : [])]
  }
  const several = rest.split(SEPARATOR).filter(p => cleanLabel(p)).length > 1
  return [...parts, { label: whole, cents: left, kind: kindOf(whole), ...(several ? { unsplit: true } : {}) }]
}

/** «Рената: €270,00; Максим: €1 400,00». Не сошлось с суммой — остаток идёт без имени. */
export function parseSalaryNote(note: string | null, salaryCents: number): ReasonPart[] {
  if (salaryCents <= 0) return []
  const rows = (note || '').split(';').flatMap(s => {
    const m = /^\s*(.+?)\s*:\s*[^\d]*(\d[\d\s.,]*)$/u.exec(s)
    return m ? [{ label: m[1], cents: numberCents(m[2]), kind: 'salary' as const }] : []
  })
  const sum = rows.reduce((s, r) => s + r.cents, 0)
  if (sum > salaryCents) return [{ label: '', cents: salaryCents, kind: 'salary' }]
  return sum < salaryCents ? [...rows, { label: '', cents: salaryCents - sum, kind: 'salary' }] : rows
}

// ── Кто это / что это ────────────────────────────────────────────────────────

const norm = (s: string) => s.toLowerCase().replace(/ё/g, 'е').replace(/\([^)]*\)/g, ' ').replace(/[«»"'`]/g, '')
  .replace(/\s+/g, ' ').replace(/^[\s\-–—:.,]+|[\s\-–—:.,]+$/gu, '')

const PAYROLL = /(?<!\p{L})(?:з\/?п|зарплат\p{L}*|аванс\p{L}*|экстра|salary|payroll|stipendi\p{L}*)(?!\p{L})/giu
const isPayrollText = (s: string) => /(?<!\p{L})(?:з\/?п|зарплат\p{L}*|salary|payroll|stipendi\p{L}*)(?!\p{L})/iu.test(s)

// Полное имя → как его пишут коротко. Объединяем сами только однозначные пары; спорные
// (Артём / Артемий) уходят в подсказки, решает человек.
const NAMES: Record<string, string> = {
  николай: 'коля', владимир: 'вова володя', александр: 'саша саня', алексей: 'леша алеша', дмитрий: 'дима', сергей: 'сережа серега',
  андрей: 'андрюша', михаил: 'миша', иван: 'ваня', евгений: 'женя', максим: 'макс', павел: 'паша', антон: 'тоха антоха', юрий: 'юра',
  виталий: 'виталик', виктор: 'витя', константин: 'костя', григорий: 'гриша', роман: 'рома', артем: 'тема', артемий: '', олег: '',
  игорь: '', денис: '', никита: '', кирилл: '', илья: '', егор: '', тимур: '', руслан: '', рустам: '', рахим: '', ракиб: '', ера: '',
  дарья: 'даша', екатерина: 'катя', мария: 'маша', анна: 'аня', ольга: 'оля', татьяна: 'таня', наталья: 'наташа', анастасия: 'настя',
  елена: 'лена', ирина: 'ира', юлия: 'юля', светлана: 'света', ксения: 'ксюша', оксана: '', алина: '', алима: '', самира: '', рената: '',
  виктория: 'вика', полина: '', марина: '', карина: '', диана: '', эмилия: '',
}
const NAME_KEY = new Map(Object.entries(NAMES).flatMap(([full, short]) => [full, ...short.split(' ')].filter(Boolean).map(n => [n, `p:${full}`] as const)))
const THINGS = new Map([
  ...['табак', 'табака', 'табаки', 'tobacco', 'tabacco'].map(w => [w, 'c:табак'] as const),
  ...['dj', 'диджей'].map(w => [w, 'c:dj'] as const),
  ...['премия', 'премии'].map(w => [w, 'c:премия'] as const),
])

type Identity = { raw: string; base: string; name: string; person: boolean }

function makeIdentify(categories: string[], employees: string[]) {
  const staff = new Set(employees.map(norm).filter(Boolean))
  // Длинные названия раньше: «Ремонт пк» должен выиграть у «Ремонт», если есть обе категории.
  const known = [...new Set([...categories, ...employees].map(c => c.trim()).filter(c => norm(c)))]
    .sort((a, b) => norm(b).length - norm(a).length)
  const base = (raw: string) => NAME_KEY.get(raw) || THINGS.get(raw) || raw
  const make = (raw: string, name: string): Identity => {
    const b = base(raw)
    return { raw, base: b, name: name.charAt(0).toUpperCase() + name.slice(1), person: staff.has(raw) || b.startsWith('p:') || b === 'c:премия' }
  }
  return (label: string): Identity => {
    const full = norm(label)
    const text = norm(full.replace(PAYROLL, ' ')) || ''
    if (!text) {
      // «Экстра» и «Зарплата» сами по себе: заведённая категория остаётся собой.
      const own = known.find(k => norm(k) === full)
      return own ? make(full, own) : { raw: KEY_PAYROLL, base: KEY_PAYROLL, name: '', person: true }
    }
    const match = known.find(k => text === norm(k) || text.startsWith(norm(k) + ' '))
    if (match) return make(norm(match), match)
    const first = text.split(' ')[0]
    if (NAME_KEY.has(first) || THINGS.has(first)) return make(first, first)
    if (isPayrollText(full) && /^(?:расход\p{L}*|остат\p{L}*|на|за)(?:\s|$)/u.test(text)) return { raw: KEY_PAYROLL, base: KEY_PAYROLL, name: '', person: true }
    return make(text, cleanLabel(label.replace(/\([^)]*\)/g, ' ')).replace(/\.+$/, ''))
  }
}

function distance(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i)
  for (let i = 1; i <= a.length; i++) {
    const next = [i]
    for (let j = 1; j <= b.length; j++) next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1))
    row = next
  }
  return row[b.length]
}
/** «Артем»/«Артемий», «Електрик»/«Электрик»: похоже, но не наверняка. */
function looksSame(a: string, b: string): boolean {
  const [s, l] = a.length <= b.length ? [a, b] : [b, a]
  if (s.length < 5 || /\d/.test(s + l)) return false
  return (l.startsWith(s) && l.length - s.length <= 3) || (l.length >= 6 && distance(s, l) === 1)
}

// ── Сборка отчёта ────────────────────────────────────────────────────────────

type Item = { id: Identity; date: string; source: SpendSource; kind: SpendKind; label: string; note: string | null; cents: number }

export type SpendInput = {
  expenses: SpendExpenseRow[]; inks: SpendInkRow[]
  /** Прошлый месяц, уже обрезанный до сопоставимых дней. null — не с чем сравнивать. */
  previous: { expenses: SpendExpenseRow[]; inks: SpendInkRow[] } | null
  categories: string[]; employees: string[]; aliases: SpendAlias[]
}

export function buildSpending(input: SpendInput): SpendReport {
  const identify = makeIdentify(input.categories, input.employees)
  const alias = new Map(input.aliases.map(a => [a.alias_key, a.target_key]))

  const items = (expenses: SpendExpenseRow[], inks: SpendInkRow[]): Item[] => [
    ...expenses.flatMap((e): Item[] => {
      const cents = toCents(e.amount)
      if (!cents) return []
      const label = (e.category_name || '').trim()
      const kind: SpendKind = !e.employee_id ? 'expense' : isPayrollText(label) ? 'salary' : 'extra'
      const id = label ? identify(label) : { raw: KEY_NO_REASON, base: KEY_NO_REASON, name: '', person: false }
      return [{ id, date: e.date, source: 'cash', kind, label, note: e.note && !/^[A-Z]+:/.test(e.note) ? e.note : null, cents }]
    }),
    ...inks.flatMap((i): Item[] => {
      const parts = parseReason(i.reason, toCents(i.expense))
      return [
        ...parts.map((p): Item => {
          const id = p.unsplit ? { raw: KEY_UNSPLIT, base: KEY_UNSPLIT, name: '', person: false }
            : p.label ? identify(p.label) : { raw: KEY_NO_REASON, base: KEY_NO_REASON, name: '', person: false }
          const kind = p.payroll && id.person && p.kind === 'expense' ? 'salary' : p.kind
          // Текст инкассации в отчёте не показываем (просьба SO): только дата и сумма. Исключение —
          // «Без разбивки»: там без текста не понять, что это за трата.
          return { id, date: i.date, source: 'ink', kind, label: p.unsplit ? p.label : '', note: null, cents: p.cents }
        }),
        ...parseSalaryNote(i.salary_note, toCents(i.salary)).map((p): Item => ({
          id: p.label ? identify(p.label) : { raw: KEY_PAYROLL, base: KEY_PAYROLL, name: '', person: true },
          date: i.date, source: 'ink', kind: 'salary', label: '', note: null, cents: p.cents,
        })),
      ]
    }),
  ]

  // Решение человека важнее словаря; цепочку A→B→C проходим до конца, петлю обрываем.
  const resolve = (id: Identity): string => {
    let key = alias.has(id.raw) ? id.raw : id.base
    for (const seen = new Set<string>(); alias.has(key) && !seen.has(key);) { seen.add(key); key = alias.get(key)! }
    return key
  }

  const byKey = new Map<string, Item[]>()
  for (const it of items(input.expenses, input.inks)) {
    const key = resolve(it.id)
    byKey.set(key, [...(byKey.get(key) || []), it])
  }
  const prevByKey = new Map<string, number>()
  let prevTotal = 0, prevSalary = 0
  if (input.previous) for (const it of items(input.previous.expenses, input.previous.inks)) {
    const key = resolve(it.id)
    prevByKey.set(key, (prevByKey.get(key) || 0) + it.cents)
    prevTotal += it.cents
    if (isSalary(it.kind)) prevSalary += it.cents
  }

  const categoryKeys = new Set(input.categories.map(norm))
  const sum = (rows: Item[], source?: SpendSource) => rows.reduce((s, r) => s + (!source || r.source === source ? r.cents : 0), 0)
  const groups = [...byKey].map(([key, rows]): SpendGroup => {
    const members = new Map<string, { name: string; cents: number; own: boolean }>()
    for (const r of rows) {
      const m = members.get(r.id.raw)
      // Имя группе даёт та запись, к которой объединяли, а среди них — заведённая категория.
      members.set(r.id.raw, { name: m?.name || r.id.name, cents: (m?.cents || 0) + r.cents, own: r.id.base === key || r.id.raw === key })
    }
    const ranked = [...members].sort(([ka, a], [kb, b]) =>
      Number(b.own) - Number(a.own) || Number(categoryKeys.has(kb)) - Number(categoryKeys.has(ka)) || b.cents - a.cents)
    return {
      key, name: ranked[0][1].name,
      section: rows.some(r => r.id.person || r.kind !== 'expense') ? 'people' : 'expense',
      total: fromCents(sum(rows)), cash: fromCents(sum(rows, 'cash')), ink: fromCents(sum(rows, 'ink')),
      prev: input.previous ? fromCents(prevByKey.get(key) || 0) : null,
      members: ranked.map(([k, m]) => ({ key: k, name: m.name })),
      entries: rows.map(r => ({ date: r.date, source: r.source, kind: r.kind, label: r.label, note: r.note, amount: fromCents(r.cents) }))
        .sort((a, b) => b.date.localeCompare(a.date) || b.amount - a.amount),
    }
  }).sort((a, b) => b.total - a.total || a.key.localeCompare(b.key))

  const suggestions: SpendReport['suggestions'] = []
  const refused = (key: string) => alias.get(key) === key
  const open = groups.filter(g => !g.key.startsWith('x:'))
  for (let i = 0; i < open.length; i++) for (let j = i + 1; j < open.length; j++) {
    const [to, from] = [open[i], open[j]]
    // Человек уже сказал «это разные» — больше не спрашиваем.
    // Ответ записан на ключ группы, «Отделить» — на ключ отдельного написания: проверяем оба.
    if (refused(to.key) || refused(from.key)) continue
    const pair = to.members.some(a => from.members.some(b => looksSame(a.key, b.key) && !refused(a.key) && !refused(b.key)))
    if (pair) suggestions.push({ from: { key: from.key, name: from.name }, to: { key: to.key, name: to.name } })
  }

  const all = [...byKey.values()].flat()
  return {
    total: fromCents(sum(all)), cash: fromCents(sum(all, 'cash')), ink: fromCents(sum(all, 'ink')),
    prev: input.previous ? fromCents(prevTotal) : null, prevSalary: input.previous ? fromCents(prevSalary) : null, groups, suggestions,
  }
}

/** Тот же отчёт без выплаченной зарплаты и авансов (переключатель «Учитывать зарплату»). iOS: SpendReport.withoutSalary. */
export function withoutSalary<R extends SpendReport>(r: R): R {
  const sum = (entries: SpendEntry[], source?: SpendSource) =>
    fromCents(entries.reduce((s, e) => s + (!source || e.source === source ? toCents(e.amount) : 0), 0))
  const totals = (entries: SpendEntry[]) => ({ total: sum(entries), cash: sum(entries, 'cash'), ink: sum(entries, 'ink') })
  const groups = r.groups.map(g => ({ ...g, entries: g.entries.filter(e => !isSalary(e.kind)) })).filter(g => g.entries.length)
    .map(g => ({ ...g, ...totals(g.entries), prev: null })).sort((a, b) => b.total - a.total || a.key.localeCompare(b.key))
  const keys = new Set(groups.map(g => g.key))
  return {
    ...r, ...totals(groups.flatMap(g => g.entries)), groups,
    prev: r.prev === null || r.prevSalary === null ? null : fromCents(toCents(r.prev) - toCents(r.prevSalary)),
    suggestions: r.suggestions.filter(s => keys.has(s.from.key) && keys.has(s.to.key)),
  }
}
