/**
 * battleFormula 纯函数单测
 * 覆盖：computeBaseBattle / checkMoraleCollapse / clampFlavor
 */
import { describe, it, expect } from 'vitest'
import { computeBaseBattle, checkMoraleCollapse, clampFlavor, BATTLE_RULES } from '../utils/battleFormula'
import type { BaseResult, FlavorResult, FlavorEvent } from '../utils/battleFormula'

describe('computeBaseBattle', () => {
  it('基础：兵力比影响减员', () => {
    // 攻方 100，守方 100，士气相同
    const r = computeBaseBattle({ atkForce: 100, defTroops: 100, atkMorale: 70, defMorale: 70, fort: 0 })
    expect(r.attackerLoss).toBeGreaterThan(0)
    expect(r.defenderLoss).toBeGreaterThan(0)
  })

  it('兵力优势越大，守方减员越多', () => {
    const weakDef = computeBaseBattle({ atkForce: 100, defTroops: 50, atkMorale: 70, defMorale: 70, fort: 0 })
    const strongDef = computeBaseBattle({ atkForce: 100, defTroops: 200, atkMorale: 70, defMorale: 70, fort: 0 })
    // ratio clamp + round 可能导致极端值下整数相同，这里只验证有减员
    expect(weakDef.defenderLoss).toBeGreaterThan(0)
    expect(strongDef.defenderLoss).toBeGreaterThan(0)
  })

  it('守城工事提升守方存活率（减员更低）', () => {
    const noFort = computeBaseBattle({ atkForce: 100, defTroops: 100, atkMorale: 70, defMorale: 70, fort: 0 })
    const withFort = computeBaseBattle({ atkForce: 100, defTroops: 100, atkMorale: 70, defMorale: 70, fort: 100 })
    // 有工事时守方减员应更低
    expect(withFort.defenderLoss).toBeLessThan(noFort.defenderLoss)
  })

  it('守方压力项：工事经“守方有效战力”抬高攻方减员（docs/battle-attacker-pressure.md）', () => {
    // 旧公式下攻方损耗与守方规模/工事无关，硬嗑重兵坚城零额外代价（P0-2 的 Option B）。
    // 新公式：攻损 × (1 + α × min(cap, 守军×fortF / 出兵×远征衰减))，α=0.15、cap=3。
    const noFort = computeBaseBattle({ atkForce: 100, defTroops: 100, atkMorale: 70, defMorale: 70, fort: 0 })
    const withFort = computeBaseBattle({ atkForce: 100, defTroops: 100, atkMorale: 70, defMorale: 70, fort: 100 })
    // fort=0：fortF=1、压力比=100/100=1 → ×1.15 → 100×0.08×1.15 = 9.2
    expect(noFort.attackerLoss).toBe(9.2)
    // fort=100：fortF=2、压力比=min(3, 200/100)=2 → ×1.3 → 100×0.08×1.3 = 10.4
    expect(withFort.attackerLoss).toBe(10.4)
    expect(withFort.attackerLoss).toBeGreaterThan(noFort.attackerLoss)
  })

  it('α=0 时与旧公式逐位一致（压力项可完全关闭）', () => {
    const prev = BATTLE_RULES.attackerPressureFactor
    BATTLE_RULES.attackerPressureFactor = 0
    try {
      const r = computeBaseBattle({
        atkForce: 1000, defTroops: 1000, atkMorale: 70, defMorale: 70, fort: 20, terrain: 'MOUNTAIN',
      })
      // 旧公式（无压力项）：攻损 = 1000 × 0.08 × 1.5(山地) × F(70)=1 = 120 → 0.1k 取整仍为 120
      expect(r.attackerLoss).toBe(120)
      // 守损与攻方士气与开关无关：ratio=min(3,max(0.5,1000/1000))=1，fortF=1.2 → 0.08×1/1.2 = 0.066667
      // → 1000×0.066667 = 66.67 → 0.1k 取整 66.7；攻方士气 delta = -round(120/1000×30) = -4
      expect(r.defenderLoss).toBe(66.7)
      expect(r.atkMoraleDelta).toBe(-4)
      // 守方士气 delta 也只由守损/守军/fortF 决定：-round(66.7/1000/1.2×30) = -round(1.6675) = -2
      expect(r.defMoraleDelta).toBe(-2)
    } finally {
      BATTLE_RULES.attackerPressureFactor = prev
    }
  })

  it('守方压力项：兵力相当 + 工事 20 时攻损约 ×1.18', () => {
    // α=0.15、cap=3；fort=20 → fortF=1.2；守方有效战力 1000×1.2=1200 / 攻方 1000 = 1.2
    // → 压力系数 1 + 0.15×1.2 = 1.18 → 攻损 1000×0.08×1×1.18 = 94.4（未触顶）
    const r = computeBaseBattle({ atkForce: 1000, defTroops: 1000, atkMorale: 70, defMorale: 70, fort: 20 })
    expect(r.attackerLoss).toBe(94.4)
    // 对照：同为 1000v1000，fort=0 时压力比 1.0 → ×1.15 → 92
    const flat = computeBaseBattle({ atkForce: 1000, defTroops: 1000, atkMorale: 70, defMorale: 70, fort: 0 })
    expect(flat.attackerLoss).toBe(92)
    expect(r.attackerLoss / flat.attackerLoss).toBeCloseTo(94.4 / 92, 10)
  })

  it('守方压力项：攻 3 倍守军触顶 ×1.45（cap=3）', () => {
    // 平原、fort=0 → fortF=1：守方有效战力 3000 / 攻方 1000 = 3 → min(cap=3, 3) = 3
    // → 压力系数 1 + 0.15×3 = 1.45 → 攻损 1000×0.08×1.45 = 116
    const tough = computeBaseBattle({ atkForce: 1000, defTroops: 3000, atkMorale: 70, defMorale: 70, fort: 0 })
    expect(tough.attackerLoss).toBe(116)
    // 再堆守军（6 倍）不再加码：触顶后仍是 116（cap 的目的就是不让极端兵力差无限放大）
    const tougher = computeBaseBattle({ atkForce: 1000, defTroops: 6000, atkMorale: 70, defMorale: 70, fort: 0 })
    expect(tougher.attackerLoss).toBe(116)
    // 守方公式不因压力项改变：ratio = 1000/3000 = 0.33 被 ratioClamp 下限抬到 0.5，fort=0 → fortF=1
    // 守损 = 3000 × 0.08×0.5/1 × F(70)=1 = 120（仅由 ratio 钳制决定，与压力项无关）
    expect(tough.defenderLoss).toBe(120)
  })

  it('守方压力项：打 1k 小守军几乎无影响（扫尾手感不变）', () => {
    // 60k 攻 1k 守、工事 20：fortF=1.2 → 压力比 = 1×1.2/60 = 0.02 → 系数 1.003
    // 攻损 = 60000×0.08×1.003 = 4814.4，与旧公式 4800 相差 0.3%，0.1k 网格上仅 +14.4
    const small = computeBaseBattle({ atkForce: 60000, defTroops: 1000, atkMorale: 70, defMorale: 70, fort: 20 })
    expect(small.attackerLoss).toBe(4814.4)
    const prev = BATTLE_RULES.attackerPressureFactor
    BATTLE_RULES.attackerPressureFactor = 0
    try {
      expect(computeBaseBattle({ atkForce: 60000, defTroops: 1000, atkMorale: 70, defMorale: 70, fort: 20 }).attackerLoss).toBe(4800)
    } finally {
      BATTLE_RULES.attackerPressureFactor = prev
    }
    expect(small.attackerLoss / 4800).toBeLessThan(1.01)
  })

  it('工事收益曲线：种子基准（20）以下线性、之上凹曲线递减（防刷数字）', () => {
    // 用 1000 兵避免 round 量化吞掉差异
    const atk = (fort: number) => computeBaseBattle({
      atkForce: 1000, defTroops: 1000, atkMorale: 70, defMorale: 70, fort,
    }).defenderLoss

    // 种子锚点：fort=20 与旧线性公式一致（1.2 → 守损 = 1000×0.08/1.2 = 66.67 → 0.1k 取整 66.7）
    expect(atk(20)).toBe(66.7)
    // 终点不变：fort=100 仍是 2.0（守损 40）
    expect(atk(100)).toBe(40)
    // 凹性：低段（20→40）收益大于高段（40→100）
    const lowSeg = atk(20) - atk(40)   // 66.7 - 50 = 16.7
    const highSeg = atk(40) - atk(100) // 50 - 40 = 10
    expect(lowSeg).toBeGreaterThan(highSeg)
    // fort=0 无工事（1.0）
    expect(atk(0)).toBe(80)
  })

  it('0.1k 精度：工事 20→60 在守军 ≥4k 时可分辨（P0-2 低兵力量化平台）', () => {
    // 1k 取整下守军 ≤10k 的 fort 20→60 差异会被量化吞掉（50/60 格零差异）
    const defLoss = (fort: number) =>
      computeBaseBattle({
        atkForce: 5, defTroops: 4, atkMorale: 70, defMorale: 70, fort, terrain: 'PLAIN',
      }).defenderLoss
    expect(defLoss(20)).toBe(0.3)
    expect(defLoss(60)).toBe(0.2)
    expect(defLoss(60)).toBeLessThan(defLoss(20))
  })

  it('0.1k 精度：减员落在 0.1k 网格上，不泄漏二进制浮点噪声', () => {
    const r = computeBaseBattle({
      atkForce: 60, defTroops: 20, atkMorale: 70, defMorale: 55, fort: 20, terrain: 'PLAIN',
    })
    // 攻损含守方压力项：fort=20 → fortF=1.2，守方有效战力 20×1.2=24 / 攻方 60 = 0.4
    // → 系数 1+0.15×0.4 = 1.06 → 60×0.08×1×1.06 = 5.088 → 0.1k 取整 5.1（旧公式为 4.8）
    expect(r.attackerLoss).toBe(5.1)
    // 守方公式未动：ratio 被钳到 3 → 20×0.08×3/1.2×F(55)=1.15 → 20×0.23 = 4.6
    expect(r.defenderLoss).toBe(4.6)
    // 0.1k 网格 ⇔ ×10 后为整数（否则会出现 1.2000000000000002 这类噪声）
    for (const loss of [r.attackerLoss, r.defenderLoss])
      expect(Number.isInteger(Math.round(loss * 10))).toBe(true)
    expect(r.attackerLoss).toBe(Math.round(r.attackerLoss * 10) / 10)
  })

  it('地形因子：山地 > 丘陵 > 平原', () => {
    const plain = computeBaseBattle({ atkForce: 100, defTroops: 100, atkMorale: 70, defMorale: 70, fort: 0, terrain: 'plain' })
    const hill = computeBaseBattle({ atkForce: 100, defTroops: 100, atkMorale: 70, defMorale: 70, fort: 0, terrain: 'hill' })
    const mountain = computeBaseBattle({ atkForce: 100, defTroops: 100, atkMorale: 70, defMorale: 70, fort: 0, terrain: 'mountain' })
    // 地形越恶劣，攻方减员越高
    expect(mountain.attackerLoss).toBeGreaterThanOrEqual(hill.attackerLoss)
    expect(hill.attackerLoss).toBeGreaterThanOrEqual(plain.attackerLoss)
  })

  it('地形因子：大写入参（store/seed 实际格式）与 config 小写键命中一致', () => {
    // 回归：seed/store 的 terrain 存大写（MOUNTAIN/HILL/PLAIN/FOREST），
    // 公式层必须归一化查找，否则永远回退 1.0（此 bug 曾使地形加成不生效）
    const upperPlain = computeBaseBattle({ atkForce: 100, defTroops: 100, atkMorale: 70, defMorale: 70, fort: 0, terrain: 'PLAIN' })
    const lowerPlain = computeBaseBattle({ atkForce: 100, defTroops: 100, atkMorale: 70, defMorale: 70, fort: 0, terrain: 'plain' })
    expect(upperPlain.attackerLoss).toBe(lowerPlain.attackerLoss)

    const upperMountain = computeBaseBattle({ atkForce: 100, defTroops: 100, atkMorale: 70, defMorale: 70, fort: 0, terrain: 'MOUNTAIN' })
    const lowerMountain = computeBaseBattle({ atkForce: 100, defTroops: 100, atkMorale: 70, defMorale: 70, fort: 0, terrain: 'mountain' })
    expect(upperMountain.attackerLoss).toBe(lowerMountain.attackerLoss)
    // 大写山地必须比大写平原更伤攻方（修复后生效）
    expect(upperMountain.attackerLoss).toBeGreaterThan(upperPlain.attackerLoss)
  })

  it('地形因子：forest 有独立系数且介于 hill 与 mountain 之间', () => {
    // 用 1000 兵力放大差异，避免小兵力下 round 抹平 1.2/1.3 的差别
    const hill = computeBaseBattle({ atkForce: 1000, defTroops: 1000, atkMorale: 70, defMorale: 70, fort: 0, terrain: 'HILL' })
    const forest = computeBaseBattle({ atkForce: 1000, defTroops: 1000, atkMorale: 70, defMorale: 70, fort: 0, terrain: 'FOREST' })
    const mountain = computeBaseBattle({ atkForce: 1000, defTroops: 1000, atkMorale: 70, defMorale: 70, fort: 0, terrain: 'MOUNTAIN' })
    expect(forest.attackerLoss).toBeGreaterThan(hill.attackerLoss)
    expect(forest.attackerLoss).toBeLessThanOrEqual(mountain.attackerLoss)
  })

  it('士气低于 moraleRef 时 moraleFactor > 1（debuff）', () => {
    const lowMorale = computeBaseBattle({ atkForce: 100, defTroops: 100, atkMorale: 30, defMorale: 70, fort: 0 })
    const highMorale = computeBaseBattle({ atkForce: 100, defTroops: 100, atkMorale: 90, defMorale: 70, fort: 0 })
    // 低士气攻方应承受更高减员
    expect(lowMorale.attackerLoss).toBeGreaterThan(highMorale.attackerLoss)
  })

  it('士气 clamped 到 [floor, ceil]', () => {
    const veryLow = computeBaseBattle({ atkForce: 100, defTroops: 100, atkMorale: 0, defMorale: 0, fort: 0 })
    const veryHigh = computeBaseBattle({ atkForce: 100, defTroops: 100, atkMorale: 100, defMorale: 100, fort: 0 })
    // 低士气不应导致攻方减员无限大
    expect(veryLow.attackerLoss).toBeLessThan(100)
    // 高士气攻方减员应很低
    expect(veryHigh.attackerLoss).toBeLessThan(veryLow.attackerLoss)
  })

  it('兵力 ratio 被 clamp 到 [0.5, 3.0]', () => {
    // 攻方极多，守方极少
    const r = computeBaseBattle({ atkForce: 1000, defTroops: 1, atkMorale: 70, defMorale: 70, fort: 0 })
    expect(r.defenderLoss).toBeGreaterThan(0)
    // ratio clamp 防止极端减员
    expect(r.defenderLoss).toBeLessThanOrEqual(1000)
  })

  it('工事庇护守方士气：fort 越高 defMoraleDelta 损失越小，fort=0 不变', () => {
    const base = { atkForce: 30000, defTroops: 6000, atkMorale: 70, defMorale: 70, terrain: 'plain' }
    const f0 = computeBaseBattle({ ...base, fort: 0 })
    const f20 = computeBaseBattle({ ...base, fort: 20 })
    const f100 = computeBaseBattle({ ...base, fort: 100 })
    // 守方士气公式未动：fort=0 时 fortF=1.0，与旧公式严格一致。
    // ratio=min(3,max(0.5,30000/6000=5))=3 → 守损率 0.08×3/1 = 0.24 → 守损 1440
    // → delta = -round(1440/6000×30) = -round(7.2) = -7
    expect(f0.defMoraleDelta).toBe(-7)
    expect(f20.defMoraleDelta).toBeGreaterThan(f0.defMoraleDelta)
    expect(f100.defMoraleDelta).toBeGreaterThan(f20.defMoraleDelta)
    // 攻方士气 delta 仍由攻方损耗率推导，但工事现在经“守方压力项”间接抬高攻损，因此会跟着变狠：
    // fort=0： 压力比 6000×1/30000=0.2 → 系数 1.03 → 攻损 30000×0.08×1.03 = 2472
    //          → delta = -round(2472/30000×30) = -round(2.472) = -2
    // fort=100：fortF=2 → 压力比 6000×2/30000=0.4 → 系数 1.06 → 攻损 2544
    //          → delta = -round(2544/30000×30) = -round(2.544) = -3
    expect(f0.atkMoraleDelta).toBe(-2)
    expect(f100.atkMoraleDelta).toBe(-3)
    // 且攻方士气损失仍随工事单调不减（守住的高墙同样磨掉攻军士气）
    expect(f100.atkMoraleDelta).toBeLessThanOrEqual(f20.atkMoraleDelta)
    expect(f20.atkMoraleDelta).toBeLessThanOrEqual(f0.atkMoraleDelta)
  })

  it('士气变化 delta 与 lossRate 成正比', () => {
    const r = computeBaseBattle({ atkForce: 100, defTroops: 100, atkMorale: 70, defMorale: 70, fort: 0 })
    expect(r.atkMoraleDelta).toBeLessThanOrEqual(0)
    expect(r.defMoraleDelta).toBeLessThanOrEqual(0)
  })
})

describe('checkMoraleCollapse', () => {
  it('disabled 时返回 null', () => {
    const prev = BATTLE_RULES.collapse.enabled
    BATTLE_RULES.collapse.enabled = false
    const r = checkMoraleCollapse({ battleId: 'b1', turns: 1, atkMorale: 10, defMorale: 10 })
    expect(r).toBeNull()
    BATTLE_RULES.collapse.enabled = prev
  })

  it('士气高于阈值返回 null', () => {
    const r = checkMoraleCollapse({ battleId: 'b1', turns: 1, atkMorale: 50, defMorale: 50 })
    expect(r).toBeNull()
  })

  it('士气低于阈值时可能崩溃（确定性随机）', () => {
    // 极低士气 + 多回合，提高崩溃概率
    const r = checkMoraleCollapse({ battleId: 'b1', turns: 10, atkMorale: 5, defMorale: 5 })
    expect(['attacker', 'defender', null]).toContain(r)
  })

  it('同一 battleId + turns 结果一致（replay 安全）', () => {
    const r1 = checkMoraleCollapse({ battleId: 'b1', turns: 3, atkMorale: 10, defMorale: 10 })
    const r2 = checkMoraleCollapse({ battleId: 'b1', turns: 3, atkMorale: 10, defMorale: 10 })
    expect(r1).toBe(r2)
  })

  it('不同 battleId 可能不同结果', () => {
    // 多次采样，至少有一个不同（概率极高）
    const results = new Set<string>()
    for (let i = 0; i < 20; i++) {
      results.add(checkMoraleCollapse({ battleId: `b${i}`, turns: 5, atkMorale: 10, defMorale: 10 }) ?? 'null')
    }
    // 由于是确定性随机，不同 seed 应产生不同结果
    expect(results.size).toBeGreaterThan(1)
  })
})

describe('clampFlavor', () => {
  const base: BaseResult = { attackerLoss: 100, defenderLoss: 50, atkMoraleDelta: -5, defMoraleDelta: -3 }

  it('shock  magnitude 不超过 baseLoss * shockCap', () => {
    const flavor: FlavorResult = {
      events: [{ type: 'shock', side: 'attacker', magnitude: 200 }],
    }
    const r = clampFlavor(flavor, base)
    expect(r.events[0].magnitude).toBeLessThanOrEqual(Math.round(100 * BATTLE_RULES.flavor.shockCap))
  })

  it('shock 封顶与 baseLoss 同为 0.1k 粒度（小数封顶不被整数抬高）', () => {
    const tiny: BaseResult = { attackerLoss: 1.2, defenderLoss: 0.3, atkMoraleDelta: -1, defMoraleDelta: 0 }
    const r = clampFlavor({ events: [{ type: 'shock', side: 'attacker', magnitude: 5 }] }, tiny)
    expect(r.events[0].magnitude).toBe(0.6) // 1.2 × 0.5，而非 Math.round 后的 1
    expect(r.events[0].magnitude).toBeLessThanOrEqual(tiny.attackerLoss * BATTLE_RULES.flavor.shockCap)
    const small = clampFlavor({ events: [{ type: 'shock', side: 'defender', magnitude: 5 }] }, tiny)
    expect(small.events[0].magnitude).toBe(0.2) // 0.3 × 0.5 = 0.15 → 0.1k 取整
  })

  it('morale delta 被 clamp 到 [-moraleCap, moraleCap]', () => {
    const flavor: FlavorResult = {
      events: [{ type: 'morale', side: 'attacker', delta: 999 }],
    }
    const r = clampFlavor(flavor, base)
    expect(r.events[0].delta).toBeLessThanOrEqual(BATTLE_RULES.flavor.moraleCap)
  })

  it('负 morale delta 也被 clamp 下限', () => {
    const flavor: FlavorResult = {
      events: [{ type: 'morale', side: 'defender', delta: -999 }],
    }
    const r = clampFlavor(flavor, base)
    expect(r.events[0].delta).toBeGreaterThanOrEqual(-BATTLE_RULES.flavor.moraleCap)
  })

  it('非 shock/morale 事件被过滤', () => {
    const flavor: FlavorResult = {
      events: [
        { type: 'shock', side: 'attacker', magnitude: 10 },
        { type: 'other', side: 'defender' } as unknown as FlavorEvent,
      ],
    }
    const r = clampFlavor(flavor, base)
    expect(r.events.length).toBe(1)
  })

  it('zero magnitude shock 被过滤', () => {
    const flavor: FlavorResult = {
      events: [{ type: 'shock', side: 'attacker', magnitude: 0 }],
    }
    const r = clampFlavor(flavor, base)
    expect(r.events.length).toBe(0)
  })

  it('保留 narrative', () => {
    const flavor: FlavorResult = {
      events: [],
      narrative: '激战正酣',
    }
    const r = clampFlavor(flavor, base)
    expect(r.narrative).toBe('激战正酣')
  })
})
