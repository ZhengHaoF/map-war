/**
 * historicalEvents 纯数据 / 纯函数单测
 * 覆盖：数据完整性（唯一 id、ISO 日期、字段与标签合法）、
 *       getHistoricalEventsUpTo 的边界（九一八前/当日/之后）与新在前排序、
 *       getNextHistoricalEvent 的预告取最早未到条目与末日之后返回 null。
 */
import { describe, it, expect } from 'vitest'
import {
  HISTORICAL_EVENTS,
  getHistoricalEventsUpTo,
  getNextHistoricalEvent,
  type HistoricalEvent,
  type HistoricalEventTag,
} from '@/data/historicalEvents'

const MUKDEN = '1931-09-18'
const MUKDEN_ID = '1931-09-18-mukden'
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/
const TAGS: readonly HistoricalEventTag[] = ['政局', '战事', '民生', '外交']

function idsOf(events: readonly HistoricalEvent[]): string[] {
  return events.map((e) => e.id)
}

describe('HISTORICAL_EVENTS —— 数据完整性', () => {
  it('条目非空且 id 唯一', () => {
    expect(HISTORICAL_EVENTS.length).toBeGreaterThan(0)
    const ids = idsOf(HISTORICAL_EVENTS)
    expect(new Set(ids).size).toBe(ids.length)
  })

  it('date 全部是合法 ISO YYYY-MM-DD（可被 Date 解析且能回读同一天）', () => {
    for (const e of HISTORICAL_EVENTS) {
      expect(e.date).toMatch(ISO_DATE)
      const parsed = new Date(`${e.date}T00:00:00Z`)
      expect(Number.isNaN(parsed.getTime())).toBe(false)
      // 严格校验：'1931-02-31' 这类会被 Date 顺延的假日期必须被拒
      expect(parsed.toISOString().slice(0, 10)).toBe(e.date)
    }
  })

  it('标量字段齐备、tag 属于四类、factions/cityGb 存在时合法', () => {
    for (const e of HISTORICAL_EVENTS) {
      expect(e.title.trim().length).toBeGreaterThan(0)
      expect(e.summary.trim().length).toBeGreaterThan(0)
      expect(TAGS).toContain(e.tag)
      const factionsValid = e.factions === undefined
        || (e.factions.length > 0 && e.factions.every((f) => typeof f === 'string'))
      expect(factionsValid).toBe(true)
      expect(e.cityGb ?? '000000000').toMatch(/^\d{9}$/)
    }
  })

  it('源数据按日期升序（编年陈列的前提）', () => {
    const dates = HISTORICAL_EVENTS.map((e) => e.date)
    expect(dates).toEqual([...dates].sort((a, b) => a.localeCompare(b)))
  })

  it('含九一八（沈阳）条目', () => {
    expect(idsOf(HISTORICAL_EVENTS)).toContain(MUKDEN_ID)
    expect(HISTORICAL_EVENTS.find((e) => e.id === MUKDEN_ID)!.date).toBe(MUKDEN)
  })
})

describe('getHistoricalEventsUpTo —— 边界与新在前', () => {
  it('早于首条电讯时返回空数组', () => {
    expect(getHistoricalEventsUpTo('1931-01-01')).toEqual([])
  })

  it('九一八之前：不含九一八条目', () => {
    const before = getHistoricalEventsUpTo('1931-09-17')
    expect(idsOf(before)).not.toContain(MUKDEN_ID)
    expect(before.length).toBeGreaterThan(0)
    expect(before.every((e) => e.date < MUKDEN)).toBe(true)
  })

  it('九一八当日：含九一八条目（边界为「含当日」）', () => {
    const onDay = getHistoricalEventsUpTo(MUKDEN)
    expect(idsOf(onDay)).toContain(MUKDEN_ID)
    expect(onDay.length).toBe(getHistoricalEventsUpTo('1931-09-17').length + 1)
  })

  it('九一八之后：条目集合只增不减，且与当日结果一样包含九一八', () => {
    const onDay = getHistoricalEventsUpTo(MUKDEN)
    const after = getHistoricalEventsUpTo('1931-09-19')
    expect(after.length).toBe(onDay.length)
    expect(idsOf(after)).toEqual(idsOf(onDay))
  })

  it('晚于最后一条时返回全部条目', () => {
    const all = getHistoricalEventsUpTo('2099-12-31')
    expect(all).toHaveLength(HISTORICAL_EVENTS.length)
    expect(idsOf(all).sort()).toEqual(idsOf(HISTORICAL_EVENTS).sort())
  })

  it('结果新在前（日期严格降序）', () => {
    const events = getHistoricalEventsUpTo('1932-12-31')
    const dates = events.map((e) => e.date)
    expect(dates).toEqual([...dates].sort((a, b) => b.localeCompare(a)))
    // 编年数据会随批次继续向 1933 延展，最新一条按数据推导，避免硬编码日期随批次失效
    const latestUpTo = HISTORICAL_EVENTS.filter((e) => e.date <= '1932-12-31').reduce(
      (max, e) => (e.date > max ? e.date : max),
      '',
    )
    expect(latestUpTo.length).toBeGreaterThan(0)
    expect(events[0].date).toBe(latestUpTo)
  })

  it('返回最新一条且不晚于当前日期', () => {
    const [latest] = getHistoricalEventsUpTo(MUKDEN)
    expect(latest.date).toBe(MUKDEN)
    const [latestInApril] = getHistoricalEventsUpTo('1931-03-01')
    expect(latestInApril).toBeUndefined()
    const [latestLater] = getHistoricalEventsUpTo('1931-10-31')
    expect(latestLater.date).toBe('1931-10-08')
  })

  it('不修改源数组（纯函数）', () => {
    const snapshot = idsOf(HISTORICAL_EVENTS)
    getHistoricalEventsUpTo('1931-10-01')
    expect(idsOf(HISTORICAL_EVENTS)).toEqual(snapshot)
  })
})

describe('getNextHistoricalEvent —— 下一封电报', () => {
  it('开局时预告最早一条', () => {
    const next = getNextHistoricalEvent('1931-01-01')
    expect(next).not.toBeNull()
    expect(next!.id).toBe(HISTORICAL_EVENTS[0].id)
  })

  it('九一八当日预告下一条（不含当日，日期严格大于当前）', () => {
    const next = getNextHistoricalEvent(MUKDEN)
    expect(next).not.toBeNull()
    expect(next!.date).toBe('1931-10-08')
    expect(next!.date > MUKDEN).toBe(true)
  })

  it('始终取「最早的未到条目」，而非源数组中的下一条', () => {
    for (const cut of ['1931-01-01', '1931-06-01', MUKDEN, '1932-01-28']) {
      const next = getNextHistoricalEvent(cut)
      const expected = HISTORICAL_EVENTS.filter((e) => e.date > cut).sort((a, b) =>
        a.date.localeCompare(b.date),
      )[0]
      expect(next?.id ?? null).toBe(expected?.id ?? null)
    }
  })

  it('最后一条之后返回 null', () => {
    const last = HISTORICAL_EVENTS[HISTORICAL_EVENTS.length - 1]
    expect(getNextHistoricalEvent(last.date)).toBeNull()
    expect(getNextHistoricalEvent('2099-12-31')).toBeNull()
  })

  it('前一日返回的正是当日条目', () => {
    expect(getNextHistoricalEvent('1931-09-17')!.id).toBe(MUKDEN_ID)
  })
})
