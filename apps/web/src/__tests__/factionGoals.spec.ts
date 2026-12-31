import { beforeEach, describe, expect, it } from 'vitest'
import { useGameStore, type CityState } from '@/stores/game'
import { Owner } from '@/data/owners'
import { FACTION_GOALS, factionGoalId, goalResolutionKey } from '@/data/factionGoals'
import { evaluateFactionGoals, type FactionGoalEvaluation } from '@/utils/factionGoals'

const PLAYABLE_FACTIONS: Owner[] = [
  Owner.KMT,
  Owner.CCP,
  Owner.JPN,
  Owner.NEA,
  Owner.SHX,
  Owner.GXC,
  Owner.SCC,
  Owner.MA,
  Owner.XJ,
  Owner.TIB,
  Owner.YUN,
  Owner.GUI,
]

const NUMERIC_KINDS = [
  'totalTroops',
  'avgMorale',
  'cityCount',
  'totalIndustry',
  'treasury',
  'suppliedCities',
]

function cloneCities(source: Record<string, CityState>): Record<string, CityState> {
  return Object.fromEntries(
    Object.entries(source).map(([gb, city]) => [gb, { ...city }]),
  ) as Record<string, CityState>
}

function assign(
  cities: Record<string, CityState>,
  gb: string,
  patch: Partial<CityState>,
): void {
  cities[gb] = { ...cities[gb]!, ...patch }
}

function neutraliseAll(cities: Record<string, CityState>): void {
  for (const city of Object.values(cities)) city.owner = Owner.NEUTRAL
}

function stepById(result: FactionGoalEvaluation, id: string) {
  return result.steps.find((step) => step.id === id)!
}

beforeEach(() => {
  const store = useGameStore()
  store.initWorld()
})

describe('FACTION_GOALS catalog', () => {
  it('covers all 12 playable factions with tailored three-step defs', () => {
    expect(Object.keys(FACTION_GOALS)).toHaveLength(12)
    expect(FACTION_GOALS[Owner.NEUTRAL]).toBeUndefined()
    for (const faction of PLAYABLE_FACTIONS) {
      const def = FACTION_GOALS[faction]!
      expect(def.faction).toBe(faction)
      expect(def.title.length).toBeGreaterThan(0)
      expect(def.subtitle.length).toBeGreaterThan(0)
      expect(def.steps).toHaveLength(3)
    }
    const ids = PLAYABLE_FACTIONS.flatMap((faction) =>
      FACTION_GOALS[faction]!.steps.map((step) => step.id),
    )
    expect(ids).toHaveLength(36)
    expect(new Set(ids).size).toBe(ids.length)
  })

  it('gives every faction a deadline and default reward/penalty (small factions get longer deadlines)', () => {
    for (const faction of PLAYABLE_FACTIONS) {
      const def = FACTION_GOALS[faction]!
      expect(Number.isInteger(def.deadlineTurn)).toBe(true)
      expect(def.deadlineTurn!).toBeGreaterThanOrEqual(18)
      expect(def.deadlineTurn!).toBeLessThanOrEqual(26)
      expect(def.reward?.treasury).toBeGreaterThan(0)
      expect(def.reward?.morale).toBeGreaterThan(0)
      expect(def.penalty?.treasury).toBeGreaterThan(0)
      expect(def.penalty?.morale).toBeGreaterThan(0)
    }
    // 国府 20；小势力期限更长（赣南苏区 / 川军 / 马家军 / 新疆 / 西藏 / 滇系 / 黔系）
    expect(FACTION_GOALS[Owner.KMT]!.deadlineTurn).toBe(20)
    for (const faction of [Owner.CCP, Owner.SCC, Owner.MA, Owner.XJ, Owner.TIB, Owner.YUN, Owner.GUI]) {
      expect(FACTION_GOALS[faction]!.deadlineTurn!).toBeGreaterThan(FACTION_GOALS[Owner.KMT]!.deadlineTurn!)
    }
  })

  it('gives every step the typed params its kind requires', () => {
    const problems: string[] = []
    for (const faction of PLAYABLE_FACTIONS) {
      for (const step of FACTION_GOALS[faction]!.steps) {
        if (step.kind === 'holdCity' && !step.gb) problems.push(`${step.id}:missing-gb`)
        if (step.kind === 'holdAnyCity' && (!step.gbs || step.gbs.length === 0)) {
          problems.push(`${step.id}:missing-gbs`)
        }
        if (NUMERIC_KINDS.includes(step.kind) && (!step.target || step.target <= 0)) {
          problems.push(`${step.id}:missing-target`)
        }
        if (step.label.length === 0) problems.push(`${step.id}:missing-label`)
        if (step.description.length === 0) problems.push(`${step.id}:missing-description`)
      }
    }
    expect(problems).toEqual([])
  })

  it('references only gb codes that exist in the live city table', () => {
    const store = useGameStore()
    const referenced: string[] = []
    for (const faction of PLAYABLE_FACTIONS) {
      for (const step of FACTION_GOALS[faction]!.steps) {
        if (step.kind === 'holdCity') referenced.push(step.gb!)
        if (step.kind === 'holdAnyCity') referenced.push(...(step.gbs ?? []))
      }
    }
    expect(referenced.length).toBeGreaterThan(0)
    const missing = referenced.filter((gb) => store.cities[gb] === undefined)
    expect(missing).toEqual([])
  })
})

describe('evaluateFactionGoals', () => {
  it('returns null for NEUTRAL and for an empty city table', () => {
    const store = useGameStore()
    expect(evaluateFactionGoals(Owner.NEUTRAL, store.cities, store.turnCount)).toBeNull()
    expect(evaluateFactionGoals(Owner.SCC, {}, 0)).toBeNull()
  })

  it('evaluates every playable faction on the initial world without error', () => {
    const store = useGameStore()
    for (const faction of PLAYABLE_FACTIONS) {
      const result = evaluateFactionGoals(
        faction,
        store.cities,
        store.turnCount,
        store.getTreasury(faction),
      )!
      expect(result.def.faction).toBe(faction)
      expect(result.totalSteps).toBe(3)
      expect(result.steps).toHaveLength(3)
      expect(result.progressPct).toBeGreaterThanOrEqual(0)
      expect(result.progressPct).toBeLessThanOrEqual(100)
      expect(result.completedCount).toBe(result.steps.filter((s) => s.done).length)
      expect(result.completedCount).toBeLessThanOrEqual(1)
      expect(result.completed).toBe(result.completedCount === result.totalSteps)
      for (const step of result.steps) {
        expect(step.progressText.length).toBeGreaterThan(0)
        expect(step.label.length).toBeGreaterThan(0)
      }
    }
  })

  it('flips holdCity, totalTroops and holdAnyCity steps for CCP as conditions are met', () => {
    const store = useGameStore()
    const cities = cloneCities(store.cities)
    neutraliseAll(cities)
    assign(cities, '156360700', { owner: Owner.CCP, troops: 30, fieldForce: 0 })
    assign(cities, '156430100', { owner: Owner.KMT })
    assign(cities, '156350100', { owner: Owner.KMT })

    const before = evaluateFactionGoals(Owner.CCP, cities, 0)!
    expect(stepById(before, 'ccp-hold-ganzhou').done).toBe(true)
    expect(stepById(before, 'ccp-hold-ganzhou').progressText).toContain('赣州市')
    expect(stepById(before, 'ccp-total-troops').done).toBe(false)
    expect(stepById(before, 'ccp-hold-hunan-fujian').done).toBe(false)
    expect(before.progressPct).toBe(33)

    assign(cities, '156360700', { troops: 70 })
    const troopsMet = evaluateFactionGoals(Owner.CCP, cities, 0)!
    expect(stepById(troopsMet, 'ccp-total-troops').done).toBe(true)
    expect(stepById(troopsMet, 'ccp-hold-hunan-fujian').done).toBe(false)

    assign(cities, '156350100', { owner: Owner.CCP })
    const allMet = evaluateFactionGoals(Owner.CCP, cities, 0)!
    expect(stepById(allMet, 'ccp-hold-hunan-fujian').done).toBe(true)
    expect(stepById(allMet, 'ccp-hold-hunan-fujian').progressText).toContain('福州市')
    expect(allMet.completedCount).toBe(3)
    expect(allMet.completed).toBe(true)
    expect(allMet.progressPct).toBe(100)
  })

  it('flips totalIndustry and avgMorale steps for NEA and reports 33% then 100%', () => {
    const store = useGameStore()
    const cities = cloneCities(store.cities)
    neutraliseAll(cities)
    assign(cities, '156210100', {
      owner: Owner.NEA,
      industry: 10,
      morale: 10,
      troops: 5,
      fieldForce: 0,
    })
    assign(cities, '156220100', {
      owner: Owner.NEA,
      industry: 0,
      morale: 10,
      troops: 5,
      fieldForce: 0,
    })

    const before = evaluateFactionGoals(Owner.NEA, cities, 0)!
    expect(stepById(before, 'nea-hold-shenyang').done).toBe(true)
    expect(stepById(before, 'nea-total-industry').done).toBe(false)
    expect(stepById(before, 'nea-avg-morale').done).toBe(false)
    expect(before.progressPct).toBe(33)

    assign(cities, '156210100', { industry: 600, morale: 90 })
    assign(cities, '156220100', { morale: 90 })
    const after = evaluateFactionGoals(Owner.NEA, cities, 0)!
    expect(stepById(after, 'nea-total-industry').done).toBe(true)
    expect(stepById(after, 'nea-avg-morale').done).toBe(true)
    expect(stepById(after, 'nea-avg-morale').progressText).toContain('90')
    expect(after.progressPct).toBe(100)
    expect(after.completed).toBe(true)
  })

  it('flips cityCount and treasury steps for KMT, accepting treasury as number or record', () => {
    const store = useGameStore()
    const cities = cloneCities(store.cities)
    neutraliseAll(cities)
    assign(cities, '156320100', { owner: Owner.KMT })

    const before = evaluateFactionGoals(Owner.KMT, cities, 0, 100)!
    expect(stepById(before, 'kmt-hold-nanjing').done).toBe(true)
    expect(stepById(before, 'kmt-city-count').done).toBe(false)
    expect(stepById(before, 'kmt-treasury').done).toBe(false)
    expect(stepById(before, 'kmt-treasury').progressText).toContain('8500')

    for (const gb of Object.keys(cities).slice(0, 205)) assign(cities, gb, { owner: Owner.KMT })
    assign(cities, '156320100', { owner: Owner.KMT })

    const byNumber = evaluateFactionGoals(Owner.KMT, cities, 0, 9000)!
    expect(stepById(byNumber, 'kmt-city-count').done).toBe(true)
    expect(stepById(byNumber, 'kmt-treasury').done).toBe(true)
    expect(byNumber.progressPct).toBe(100)

    const byRecord = evaluateFactionGoals(Owner.KMT, cities, 0, { [Owner.KMT]: 9000 })!
    expect(stepById(byRecord, 'kmt-treasury').done).toBe(true)

    const byObject = evaluateFactionGoals(Owner.KMT, cities, 0, { treasury: 9000 })!
    expect(stepById(byObject, 'kmt-treasury').done).toBe(true)

    const withoutTreasury = evaluateFactionGoals(Owner.KMT, cities, 0)!
    expect(stepById(withoutTreasury, 'kmt-city-count').done).toBe(true)
    expect(stepById(withoutTreasury, 'kmt-treasury').done).toBe(false)
  })

  it('flips the suppliedCities step for SCC once enough cities connect to a hub', () => {
    const store = useGameStore()
    const cities = cloneCities(store.cities)
    neutraliseAll(cities)
    assign(cities, '156510100', { owner: Owner.SCC, cityLevel: 4 })

    const before = evaluateFactionGoals(Owner.SCC, cities, 0)!
    expect(stepById(before, 'scc-supplied-cities').done).toBe(false)
    expect(stepById(before, 'scc-hold-chongqing').done).toBe(false)

    for (const city of Object.values(cities)) city.owner = Owner.SCC
    const after = evaluateFactionGoals(Owner.SCC, cities, 0)!
    expect(stepById(after, 'scc-supplied-cities').done).toBe(true)
    expect(stepById(after, 'scc-hold-chongqing').done).toBe(true)
    expect(stepById(after, 'scc-supplied-cities').progressText).toContain('补给通畅')
  })

  const TIB_CAPITAL = '156540100'
  const tibDeadline = FACTION_GOALS[Owner.TIB]!.deadlineTurn!

  function tibCapitalOnly(): Record<string, CityState> {
    const store = useGameStore()
    const cities = cloneCities(store.cities)
    neutraliseAll(cities)
    assign(cities, TIB_CAPITAL, { owner: Owner.TIB, cityLevel: 5, morale: 70, troops: 5, fieldForce: 0 })
    return cities
  }

  function completedTibCities(): Record<string, CityState> {
    const cities = tibCapitalOnly()
    const extra = ['156540200', '156540300', '156540400', '156540500', '156540600', '156542500', '156510100', '156500000']
    for (const gb of extra) {
      assign(cities, gb, { owner: Owner.TIB, cityLevel: 2, morale: 70, troops: 5, fieldForce: 0 })
    }
    return cities
  }

  it('reports deadlineTurn / remainingTurns / expired for pending, due and completed goals', () => {
    // 未到期：期限 24，回合 0 → 剩余 24，未过期
    const pending = evaluateFactionGoals(Owner.TIB, tibCapitalOnly(), 0)!
    expect(pending.deadlineTurn).toBe(tibDeadline)
    expect(pending.remainingTurns).toBe(tibDeadline)
    expect(pending.completed).toBe(false)
    expect(pending.expired).toBe(false)

    // 期限当回合：剩余 0，仍未过期（当前回合 > deadline 才过期）
    const due = evaluateFactionGoals(Owner.TIB, tibCapitalOnly(), tibDeadline)!
    expect(due.remainingTurns).toBe(0)
    expect(due.expired).toBe(false)

    // 超期一回合：剩余 -1，过期
    const expired = evaluateFactionGoals(Owner.TIB, tibCapitalOnly(), tibDeadline + 1)!
    expect(expired.remainingTurns).toBe(-1)
    expect(expired.expired).toBe(true)
    expect(expired.completed).toBe(false)

    // 已完成：即使已过期限也不算过期
    const completed = evaluateFactionGoals(Owner.TIB, completedTibCities(), tibDeadline + 1)!
    expect(completed.completed).toBe(true)
    expect(completed.expired).toBe(false)
    expect(completed.remainingTurns).toBe(-1)
  })

  it('marks resolved only when the resolutions record contains this faction goal', () => {
    const cities = completedTibCities()
    const key = goalResolutionKey(Owner.TIB, factionGoalId(Owner.TIB))
    const unresolved = evaluateFactionGoals(Owner.TIB, cities, 0)!
    expect(unresolved.resolved).toBe(false)
    expect(unresolved.resolution).toBeUndefined()

    const resolved = evaluateFactionGoals(Owner.TIB, cities, 0, undefined, {
      [key]: { outcome: 'completed', turn: 3, date: '1931-04-22' },
    })!
    expect(resolved.resolved).toBe(true)
    expect(resolved.resolution).toEqual({ outcome: 'completed', turn: 3, date: '1931-04-22' })
  })

  it('is read-only: neither the city table nor the store snapshot/eventLog change', () => {
    const store = useGameStore()
    const cities = cloneCities(store.cities)
    const citiesBefore = JSON.stringify(cities)
    const snapshotBefore = store.getSnapshot()
    const logBefore = [...store.eventLog]

    for (const faction of PLAYABLE_FACTIONS) {
      evaluateFactionGoals(faction, cities, store.turnCount, store.getTreasury(faction))
    }

    expect(JSON.stringify(cities)).toBe(citiesBefore)
    expect(store.getSnapshot()).toEqual(snapshotBefore)
    expect(store.eventLog).toEqual(logBefore)
  })
})
