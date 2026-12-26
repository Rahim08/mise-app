import { describe, expect, it } from 'vitest'
import { buildSpending, withoutSalary, KEY_NO_REASON, KEY_PAYROLL, KEY_UNSPLIT, parseReason, parseSalaryNote, type SpendInput } from './spending'

const parts = (reason: string | null, sum: number) => parseReason(reason, sum * 100).map(p => [p.label, p.cents / 100])

describe('parseReason', () => {
  // Формы записи — как менеджеры реально пишут причину.
  it.each<[string, number, [string, number][]]>([
    ['Табак', 400, [['Табак', 400]]],
    ['Премия-310/ Табак -400', 710, [['Премия', 310], ['Табак', 400]]],
    ['Табак онлайн -400 Владимир -1015 Артем -300  ', 1715, [['Табак онлайн', 400], ['Владимир', 1015], ['Артем', 300]]],
    ['Коля-50.  Кейтеринг 3.700', 3750, [['Коля', 50], ['Кейтеринг', 3700]]],
    ['Табак 460.   А.Н -1.500', 1960, [['Табак', 460], ['А.Н', 1500]]],
    ['550-Коля/840-табак/500- Самира зп', 1890, [['Коля', 550], ['табак', 840], ['Самира зп', 500]]],
    ['600 табак', 600, [['табак', 600]]],
    ['Табак-440.  Зп,Неля-640.  Алима 100', 1180, [['Табак', 440], ['Неля', 640], ['Алима', 100]]],
    ['Конверт оф. 200', 200, [['Конверт оф', 200]]],
    ['Коля 100, табак', 500, [['Коля', 100], ['табак', 400]]],
    ['Свет 1 300,50', 1300.5, [['Свет', 1300.5]]],
  ])('%s', (reason, sum, expected) => expect(parts(reason, sum)).toEqual(expected))

  it('takes exact amounts from advance tags', () => {
    expect(parts('Коля, Юра аванс €150,00·b22d73f7', 450)).toEqual([['Юра аванс', 150], ['Коля', 300]])
    expect(parts('Юра аванс €150,00·d2fcb9d1/ 350-Коля', 500)).toEqual([['Юра аванс', 150], ['Коля', 350]])
    expect(parts('Виталий аванс €1 300,00·9598fe35', 1300)).toEqual([['Виталий аванс', 1300]])
    expect(parts('Табак, Ера аванс, Ера аванс €100·bc2887d8', 100)).toEqual([['Ера аванс', 100]])
  })

  it('never guesses when the text does not add up', () => {
    expect(parts('Оплата за  3х пол смены ', 1360)).toEqual([['Оплата за 3х пол смены', 1360]])
    expect(parts('Столы 4', 300)).toEqual([['Столы 4', 300]])
    expect(parseReason('Коля, табак', 40000)).toMatchObject([{ cents: 40000, unsplit: true }])
    expect(parseReason('Коля 100 / табак 200', 40000)).toMatchObject([{ cents: 40000, unsplit: true }])
    expect(parts('', 50)).toEqual([['', 50]])
    expect(parts('Табак', 0)).toEqual([])
  })

  it('always keeps the recorded amount', () => {
    for (const reason of ['Табак 1, Коля', '5 5 5', 'a/b/c 10', 'Юра аванс €900,00·abcdef12, Коля', ',,/', 'Коля 100.', null]) {
      for (const cents of [1, 1000, 50000, 90001]) {
        expect(parseReason(reason, cents).reduce((s, p) => s + p.cents, 0), `${reason} ${cents}`).toBe(cents)
      }
    }
  })
})

it('splits the payroll note and keeps an unexplained remainder', () => {
  const note = 'Рената: €270,00; Максим: €1 400,00'
  expect(parseSalaryNote(note, 167000).map(p => [p.label, p.cents])).toEqual([['Рената', 27000], ['Максим', 140000]])
  expect(parseSalaryNote(note, 170000).map(p => p.cents)).toEqual([27000, 140000, 3000])
  expect(parseSalaryNote(note, 1000)).toMatchObject([{ label: '', cents: 1000 }])
})

const ink = (reason: string, expense: number, date = '2026-09-10') => ({ date, reason, expense, salary: 0, salary_note: null })
const cash = (category_name: string, amount: number, employee_id: string | null = null) => ({ date: '2026-09-11', category_name, amount, employee_id, note: null })
const build = (over: Partial<SpendInput>) => buildSpending({
  expenses: [], inks: [], previous: null, categories: ['Табак', 'Коля', 'Ремонт', 'Экстра', 'Артем'], employees: ['Артемий', 'Неля'], aliases: [], ...over,
})
const group = (r: ReturnType<typeof build>, name: string) => r.groups.find(g => g.name === name)

describe('buildSpending', () => {
  it('adds cash and collection spending of one category', () => {
    const r = build({ expenses: [cash('Табак', 280)], inks: [ink('табак 400/Коля 100', 500), ink('Табак онлайн', 820)] })
    expect(group(r, 'Табак')).toMatchObject({ total: 1500, cash: 280, ink: 1220, section: 'expense' })
    expect(r).toMatchObject({ total: 1600, cash: 280, ink: 1320 })
  })

  it('joins short and full names, extras, advances and salary of one person', () => {
    const r = build({
      expenses: [cash('Коля', 40), cash('Неля (экстра)', 20, 'n')],
      inks: [ink('Николай ', 120), ink('Зп,Неля-640', 640), { ...ink('Неля аванс €100,00·f663b338', 100), salary: 860, salary_note: 'Неля: €860,00' }],
    })
    expect(group(r, 'Коля')).toMatchObject({ total: 160, section: 'people', members: [{ name: 'Коля' }, { name: 'Николай' }] })
    expect(group(r, 'Неля')).toMatchObject({ total: 1620, cash: 20, ink: 1600 })
    expect(group(r, 'Неля')!.entries.map(e => e.kind).sort()).toEqual(['advance', 'extra', 'salary', 'salary'])
  })

  it('recounts the report without paid salary and advances', () => {
    const r = build({
      expenses: [cash('Табак', 280), cash('Неля (экстра)', 20, 'n')],
      inks: [ink('Зп,Неля-640', 640), ink('табак 400/Коля 100', 500), { ...ink('Неля аванс €100,00·f663b338', 100), salary: 860, salary_note: 'Неля: €860,00' }],
      previous: { expenses: [cash('Табак', 200)], inks: [{ ...ink('', 0), salary: 300, salary_note: 'Неля: €300,00' }] },
    })
    expect(r).toMatchObject({ total: 2400, prev: 500, prevSalary: 300 })
    const bare = withoutSalary(r)
    expect(bare).toMatchObject({ total: 800, cash: 300, ink: 500, prev: 200 })
    expect(bare.groups.map(g => [g.name, g.total])).toEqual([['Табак', 680], ['Коля', 100], ['Неля', 20]])
    expect(r.total).toBe(2400)
  })

  it('does not treat a payroll mark before a purchase as salary', () => {
    const r = build({ inks: [ink('Зп,Табак-440', 440)] })
    expect(withoutSalary(r).total).toBe(440)
  })

  it('only suggests merging uncertain names and obeys the answer', () => {
    const inks = [ink('Артем', 200), ink('Артемий', 300)]
    const asked = build({ inks })
    expect(asked.groups).toHaveLength(2)
    expect(asked.suggestions).toHaveLength(1)
    const { from, to } = asked.suggestions[0]
    const merged = build({ inks, aliases: [{ alias_key: from.key, target_key: to.key }] })
    expect(merged.groups).toMatchObject([{ name: 'Артемий', total: 500 }])
    // Экран присылает ровно один ключ — from.key; в другом месяце порядок сумм может быть обратным.
    const aliases = [{ alias_key: from.key, target_key: from.key }]
    for (const rows of [inks, [ink('Артем', 900), ink('Артемий', 300)]]) {
      const refused = build({ inks: rows, aliases })
      expect(refused.groups).toHaveLength(2)
      expect(refused.suggestions).toEqual([])
    }
  })

  it('splits an automatic merge and survives an alias loop', () => {
    const inks = [ink('Коля', 100), ink('Николай', 50)]
    expect(build({ inks, aliases: [{ alias_key: 'николай', target_key: 'николай' }] }).groups).toHaveLength(2)
    const loop = build({ inks: [ink('Свет', 10), ink('Окна', 20)], aliases: [{ alias_key: 'свет', target_key: 'окна' }, { alias_key: 'окна', target_key: 'свет' }] })
    expect(loop.total).toBe(30)
  })

  it('keeps unnamed money visible under its own keys', () => {
    const r = build({ inks: [ink('Коля, свет', 100), ink('', 5), ink(' Расходы на зарплаты', 70)] })
    expect(r.groups.map(g => [g.key, g.total])).toEqual([[KEY_UNSPLIT, 100], [KEY_PAYROLL, 70], [KEY_NO_REASON, 5]])
  })

  it('keeps an «Экстра» category separate from payroll', () => {
    expect(build({ expenses: [cash('Экстра', 60)] }).groups).toMatchObject([{ name: 'Экстра', section: 'expense' }])
  })

  it('compares each group with the previous month', () => {
    const r = build({ inks: [ink('Табак', 400)], previous: { expenses: [cash('Табак', 100)], inks: [ink('Свет', 50)] } })
    expect(r.prev).toBe(150)
    expect(r.groups[0].prev).toBe(100)
  })
})

it('keeps inkassation text out of the entries, except for records that could not be split', () => {
  const r = buildSpending({
    expenses: [{ ...cash('Табак', 140), note: 'Darkside' }],
    inks: [ink('Табак 1040/Артем 500', 1540), ink('Акежан аванс €200,00/ Коля - 2000', 2200), ink('Ремонт 100/Лампы 50', 900)],
    previous: null, categories: ['Табак'], employees: [], aliases: [],
  })
  const entries = (key: string) => r.groups.find(g => g.key === key)!.entries.map(e => [e.source, e.amount, e.label, e.note])
  expect(entries('c:табак')).toEqual([['cash', 140, 'Табак', 'Darkside'], ['ink', 1040, '', null]])
  expect(entries('p:николай')).toEqual([['ink', 2000, '', null]])
  expect(entries('x:unsplit')).toEqual([['ink', 900, 'Ремонт 100/Лампы 50', null]])
})
