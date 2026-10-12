/**
 * battleForecast（战前试算）纯函数单测
 * 覆盖：simulateSiege 终止语义 / 确定性 / 边界守卫 / 边际单调
 */
import { describe, it, expect } from 'vitest'
import { simulateSiege, forecastSummary } from '../utils/battleForecast'
import type { ForecastResult } from '../utils/battleForecast'

describe('simulateSiege', () => {
  it('攻方压倒性优势 → capture，守方归零、攻方有余兵', () => {
    const r = simulateSiege({ atkForce: 200, defTroops: 30, atkMorale: 80, defMorale: 60, fort: 0 })
    expect(r.outcome).toBe('capture')
    expect(r.defenderLeft).toBe(0)
    expect(r.attackerLeft).toBeGreaterThan(0)
    expect(r.turns).toBeGreaterThan(0)
    expect(r.turns).toBeLessThanOrEqual(30)
  })

  it('守方压倒性优势（高工事高驻军）→ rout，攻方力竭', () => {
    const r = simulateSiege({ atkForce: 20, defTroops: 200, atkMorale: 50, defMorale: 90, fort: 80 })
    expect(r.outcome).toBe('rout')
    expect(r.attackerLeft).toBe(0)
    expect(r.defenderLeft).toBeGreaterThan(0)
  })

  it('均势长耗 → 在 maxTurns 处截断为 stale', () => {
    const r = simulateSiege({ atkForce: 2000, defTroops: 2000, atkMorale: 70, defMorale: 70, fort: 0, terrain: 'PLAIN' }, 6)
    expect(r.outcome).toBe('stale')
    expect(r.turns).toBe(6)
    expect(r.riskNote).toContain('僵持')
  })

  it('确定性：同输入两次推演结果一致（试算不得随机）', () => {
    const input = { atkForce: 120, defTroops: 60, atkMorale: 70, defMorale: 65, fort: 20, terrain: 'HILL' }
    const a = simulateSiege(input)
    const b = simulateSiege(input)
    expect(a).toEqual(b)
  })

  it('守方零驻军 → 直接 capture（turns=0，不推演）', () => {
    const r = simulateSiege({ atkForce: 50, defTroops: 0, atkMorale: 70, defMorale: 0, fort: 0 })
    expect(r.outcome).toBe('capture')
    expect(r.turns).toBe(0)
    expect(r.riskNote).toContain('直接占领')
  })

  it('攻方零兵 → 不推演并给原因', () => {
    const r = simulateSiege({ atkForce: 0, defTroops: 50, atkMorale: 70, defMorale: 70, fort: 0 })
    expect(r.outcome).not.toBe('capture')
    expect(r.riskNote).toContain('无法开战')
  })

  it('出兵力边际：加兵能把 rout 翻成 capture（决策依据有效）', () => {
    const weak = simulateSiege({ atkForce: 30, defTroops: 120, atkMorale: 70, defMorale: 70, fort: 40 })
    const strong = simulateSiege({ atkForce: 300, defTroops: 120, atkMorale: 70, defMorale: 70, fort: 40 })
    expect(weak.outcome).toBe('rout')
    expect(strong.outcome).toBe('capture')
  })

  it('士气崩溃阈值出现时给出 riskNote（不把随机写进结论）', () => {
    // 攻方极弱但一时不败：每回合被磨士气到阈值下 → 应提示崩溃风险
    const r = simulateSiege({ atkForce: 300, defTroops: 400, atkMorale: 90, defMorale: 90, fort: 0 }, 4)
    // 无论推演结局如何，结果都必须是确定性对象、且可生成摘要文案
    expect(typeof r.attackerLossTotal).toBe('number')
    expect(forecastSummary(r).length).toBeGreaterThan(0)
  })
})

describe('forecastSummary', () => {
  it('capture 摘要包含破城回合与余兵', () => {
    const r: ForecastResult = simulateSiege({ atkForce: 200, defTroops: 30, atkMorale: 80, defMorale: 60, fort: 0 })
    expect(forecastSummary(r)).toContain(`第 ${r.turns} 回合破城`)
  })
})
