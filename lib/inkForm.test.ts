import { describe, expect, it } from 'vitest'
import { joinInkReason, splitInk } from './inkForm'

const yura = 'Юра аванс €150,00·b22d73f7'

describe('splitInk', () => {
  it('отделяет аванс от расхода менеджера', () => {
    expect(splitInk(450, `Коля, ${yura}`)).toEqual({ own: 300, ownReason: 'Коля', advances: [yura], advanceTotal: 150 })
    expect(splitInk(300, 'Коля, такси')).toEqual({ own: 300, ownReason: 'Коля, такси', advances: [], advanceTotal: 0 })
    expect(splitInk(0, '')).toEqual({ own: 0, ownReason: '', advances: [], advanceTotal: 0 })
  })
  it('понимает форматы сумм веба и iOS', () => {
    for (const [tag, sum] of [['€1.500', 1500], ['€1 500,00', 1500], ['€95,6', 95.6], ['€100', 100]] as const) {
      expect(splitInk(2000, `Анна аванс ${tag}·e05bd41d`).advanceTotal).toBe(sum)
    }
  })
  it('сумма не расходится с базой, даже если тег без суммы или округлён', () => {
    expect(splitInk(80, 'Анна аванс·e05bd41d').own).toBe(80)
    expect(splitInk(99.6, 'Анна аванс €100·e05bd41d')).toMatchObject({ own: 0, advanceTotal: 99.6 })
  })
})

describe('joinInkReason', () => {
  it('правка причины не стирает аванс', () => {
    expect(joinInkReason('Коля', yura)).toBe(`Коля, ${yura}`)
    expect(joinInkReason('', `Коля, ${yura}`)).toBe(yura)
  })
  it('без правки возвращает строку как была', () => {
    expect(joinInkReason('Коля', `${yura}, Коля`)).toBe(`${yura}, Коля`)
  })
})

describe('аванс после правки суммы', () => {
  it('точная сумма в метке не попадает в расход менеджера', () => {
    for (const [n, text] of [[150, '€150'], [250.5, '€250,50'], [1200, '€1.200'], [1200.55, '€1.200,55']] as const) {
      const s = splitInk(2000 + n, `Коля - 2000, Акежан аванс ${text}·f7a1f54f`)
      expect([s.own, s.advanceTotal, s.ownReason]).toEqual([2000, n, 'Коля - 2000'])
    }
  })
})
