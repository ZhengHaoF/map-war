/**
 * 多轮静态推演（projectBattleTimeline）的行为边界。
 * 纯函数层测试：不读 Pinia、不写状态，只看基础公式的时间线。
 */
import { describe, expect, it } from 'vitest'
import { BATTLE } from '@/data/gameConfig'
import type { BattleInput } from '@/utils/battleFormula'
import {
  compareBattle,
  projectBattleTimeline,
  projectionText,
  tacticalText,
} from '@/utils/tacticalAssessment'

const base: BattleInput = {
  atkForce: 200,
  defTroops: 100,
  atkMorale: 70,
  defMorale: 70,
  fort: 0,
  terrain: 'PLAIN',
  distanceFactor: 1,
}

describe('projectBattleTimeline · 空城', () => {
  it('空守军立即停止：0 轮、守军第 0 轮归零、不虚构崩溃', () => {
    const projection = projectBattleTimeline({ ...base, defTroops: 0 })
    expect(projection).toMatchObject({
      rounds: 0,
      defenderZeroRound: 0,
      attackerZeroRound: null,
      defenderCollapseRound: null,
      attackerCollapseRound: null,
      finalDefTroops: 0,
      capped: false,
    })
    expect(projection.finalAtkForce).toBe(base.atkForce)
  })

  it('空城文案不编造多轮消耗，且与 compareBattle 一致', () => {
    const empty = compareBattle({
      ...base,
      defTroops: 0,
      defMorale: 0,
      remainingGarrison: 10,
      supplied: true,
      silver: 20,
      food: 15,
    })
    expect(empty.projection?.rounds).toBe(0)
    expect(projectionText(empty.projection!)).toContain('无需多轮推演')
  })
})

describe('projectBattleTimeline · 崩溃先于兵力耗尽', () => {
  it('守方士气先进入崩溃区，兵力仍在', () => {
    const projection = projectBattleTimeline(base)
    expect(projection.rounds).toBeGreaterThan(0)
    expect(projection.defenderCollapseRound).not.toBeNull()
    expect(projection.defenderCollapseRound!).toBeLessThan(BATTLE.collapse.threshold + 40)
    // 崩溃轮早于（或没有）兵力归零轮
    expect(
      projection.defenderZeroRound === null ||
        projection.defenderZeroRound > projection.defenderCollapseRound!,
    ).toBe(true)
    // 崩溃先发生时兵力尚未耗尽
    expect(projection.finalDefTroops).toBeGreaterThanOrEqual(0)
  })

  it('崩溃轮次随士气结算递增，重跑同一输入结果完全一致（确定性）', () => {
    const a = projectBattleTimeline(base)
    const b = projectBattleTimeline(base)
    expect(b).toEqual(a)
    const lowerMorale = projectBattleTimeline({ ...base, defMorale: 30 })
    expect(lowerMorale.defenderCollapseRound!).toBeLessThan(a.defenderCollapseRound!)
  })
})

describe('projectBattleTimeline · 攻方先崩溃', () => {
  it('攻方低士气先进入崩溃区，不会谎报守方先崩', () => {
    const projection = projectBattleTimeline({ ...base, atkForce: 100, atkMorale: 25 })
    expect(projection.attackerCollapseRound).not.toBeNull()
    expect(
      projection.defenderCollapseRound === null ||
        projection.defenderCollapseRound > projection.attackerCollapseRound!,
    ).toBe(true)
  })

  it('攻方兵力先耗尽时记录攻方归零轮', () => {
    const projection = projectBattleTimeline({
      ...base,
      atkForce: 1,
      defTroops: 500,
      atkMorale: 100,
      defMorale: 100,
    })
    expect(projection.attackerZeroRound).not.toBeNull()
    expect(projection.finalAtkForce).toBe(0)
    // 归零即停，不会在停下后继续推演
    expect(projection.rounds).toBe(projection.attackerZeroRound)
  })
})

describe('projectBattleTimeline · 僵持与被封顶', () => {
  it('20 轮内双方都未崩溃或归零时 capped=true', () => {
    const projection = projectBattleTimeline({
      ...base,
      atkForce: 200,
      defTroops: 200,
      atkMorale: 100,
      defMorale: 100,
    })
    expect(projection.rounds).toBe(20)
    expect(projection.capped).toBe(true)
    expect(projection.defenderZeroRound).toBeNull()
    expect(projection.attackerZeroRound).toBeNull()
    expect(projection.defenderCollapseRound).toBeNull()
    expect(projection.attackerCollapseRound).toBeNull()
    expect(projection.finalAtkForce).toBeGreaterThan(0)
    expect(projection.finalDefTroops).toBeGreaterThan(0)
  })

  it('maxRounds 可配置，封顶轮数与配置一致', () => {
    const projection = projectBattleTimeline(
      { ...base, atkForce: 200, defTroops: 200, atkMorale: 100, defMorale: 100 },
      5,
    )
    expect(projection.rounds).toBe(5)
    expect(projection.capped).toBe(true)
  })
})

describe('projectBattleTimeline · 崩溃判定关闭', () => {
  it('collapse.enabled=false 时不记录崩溃轮，但兵力归零仍然推演', () => {
    const original = BATTLE.collapse.enabled
    BATTLE.collapse.enabled = false
    try {
      const projection = projectBattleTimeline({ ...base, defMorale: 10, atkMorale: 10 })
      expect(projection.defenderCollapseRound).toBeNull()
      expect(projection.attackerCollapseRound).toBeNull()
      expect(projection.rounds).toBeGreaterThan(0)
      expect(projection.finalDefMorale).toBeLessThanOrEqual(100)
      expect(projection.finalAtkMorale).toBeGreaterThanOrEqual(0)

      const lowAttack = projectBattleTimeline({
        ...base,
        atkForce: 1,
        defTroops: 500,
        atkMorale: 100,
        defMorale: 100,
      })
      expect(lowAttack.attackerZeroRound).not.toBeNull()
      expect(lowAttack.attackerCollapseRound).toBeNull()
    } finally {
      BATTLE.collapse.enabled = original
    }
  })

  it('士气钳制在 [0,100]，不会越界', () => {
    const projection = projectBattleTimeline({ ...base, atkMorale: 0, defMorale: 0 })
    expect(projection.finalAtkMorale).toBeGreaterThanOrEqual(0)
    expect(projection.finalAtkMorale).toBeLessThanOrEqual(100)
    expect(projection.finalDefMorale).toBeGreaterThanOrEqual(0)
    expect(projection.finalDefMorale).toBeLessThanOrEqual(100)
  })
})

describe('compareBattle / tacticalText 集成', () => {
  const full = { ...base, remainingGarrison: 10, supplied: true, silver: 20, food: 15 }

  it('compareBattle 填充 projection，且不复写原有语义', () => {
    const value = compareBattle(full)
    expect(value.projection).toBeDefined()
    expect(value.projection!.rounds).toBeGreaterThan(0)
    expect(value.risk).toBe('favorable')
    expect(value.label).toBe('相对有利')
    expect(value.attackerLoss).toBeGreaterThan(0)
    expect(value.defenderLoss).toBeGreaterThan(0)
  })

  it('tacticalText 追加一轮静态推演，并保留诚实免责声明', () => {
    const text = tacticalText(compareBattle(full))
    expect(text).toContain('静态推演')
    expect(text).toContain('崩溃判定区')
    expect(text).toContain('不是胜率或胜利保证')
    expect(text).toContain('随机崩溃判定')
  })

  it('崩溃但推演封顶时不叠加“未崩溃”矛盾说法', () => {
    const text = projectionText(
      projectBattleTimeline({ ...base, atkForce: 100, atkMorale: 25 }),
    )
    expect(text).toContain('攻方士气预计第')
    expect(text).not.toContain('均未崩溃')
  })

  it('僵持时 tacticalText 说明未崩溃，不夸大为必胜', () => {
    const text = tacticalText(
      compareBattle({
        ...full,
        atkForce: 200,
        defTroops: 200,
        atkMorale: 100,
        defMorale: 100,
      }),
    )
    expect(text).toContain('长期僵持')
    expect(text).not.toContain('必胜')
  })
})
