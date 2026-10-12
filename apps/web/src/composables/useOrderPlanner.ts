/**
 * 军令模式 —— 玩家手动指挥状态机（P1 军令模式）
 *
 * 定位：只持有"待确认草稿"，不是世界态。确认后统一走 executeOrder（唯一指令入口），
 * 全部写库仍经 store.applyEvent，replay 安全。
 *
 * 设计要点（对方案 §3 的落实）：
 * - 7 类指令：attack / move / deploy / retreat / recruit / fortify / rally。
 * - 强制显式填兵（陷阱①）：attack 必须填 deployAmount，杜绝 autoDeploy 掏空驻军；
 *   且 attack 对已存在的同向 (from,to) 战线直接拦截，引导走 deploy。
 * - 目标归属自校验（陷阱②）：move 目标必须己方、attack 目标必须非己方——
 *   store 的 moveTroops reducer 不校验归属，合法目标集只能由本层建立。
 * - 前置校验与 executeOrder 尾端同一套语义（归属/兵力上限），预览原因即确认拦截原因。
 *
 * 模块导出纯函数供 OrderPanel 渲染（不进 store、可单测）。
 */

import { reactive, computed, watch } from 'vue'
import { useGameStore } from '@/stores/game'
import type { BattleInfo } from '@/stores/game'
import type { Owner } from '@/data/owners'
import { executeOrder } from '@/utils/gameOrders'
import type { GameOrder, OrderResult } from '@/utils/gameOrders'
import { marchCost, expeditionFactor, computeActionCost } from '@/utils/economy'
import { distanceBetween } from '@/utils/locationResolver'
import { useToast } from '@/composables/useToast'
import { useAgentKernel } from '@/composables/useAgentKernel'
import { useGameScheduler } from '@/composables/useGameScheduler'

// ─── 类型 ───

export type PlannerCommand =
  | 'attack'
  | 'move'
  | 'deploy'
  | 'retreat'
  | 'recruit'
  | 'fortify'
  | 'rally'

export const PLANNER_COMMANDS: { id: PlannerCommand; label: string; hint: string }[] = [
  { id: 'attack', label: '出征', hint: '点击己方城 → 再点敌/中立城' },
  { id: 'move', label: '调兵', hint: '点击己方出发城 → 再点己方目的地（被攻城=增援前线）' },
  { id: 'deploy', label: '增兵', hint: '点击有前线的己方城，驻军转前线' },
  { id: 'recruit', label: '征兵', hint: '点击己方城，花钱募兵（耗银粮）' },
  { id: 'fortify', label: '筑防', hint: '点击己方城，加筑工事（耗银）' },
  { id: 'rally', label: '整军', hint: '点击己方城，犒军提振士气（耗银）' },
  { id: 'retreat', label: '收兵', hint: '在我方攻势中择线撤退（经裁决）' },
]

/** 需要两城（源→目标）的指令 */
const TWO_CITY: readonly PlannerCommand[] = ['attack', 'move']
/** 单城类（点击的己方城即目标，amount 之后手填） */
const ONE_CITY: readonly PlannerCommand[] = ['deploy', 'recruit', 'fortify', 'rally']

export interface PlannerState {
  active: boolean
  command: PlannerCommand
  /** 出征/调兵=出发城；增兵/征兵/筑防/整军=操作城；收兵=null */
  sourceGb: string | null
  /** 出征=敌/中立城；调兵=己方目的地；其余指令=null */
  targetGb: string | null
  /** 兵力 k / 工事点 / 士气增量 */
  amount: number
  /** 确认执行中（防连点） */
  busy: boolean
}

export interface PreviewLine {
  label: string
  value: string
  tone?: 'ok' | 'warn' | 'muted'
}

export interface OrderPreview {
  ok: boolean
  /** 不可确认时的置灰原因（ok=false 时存在） */
  reason?: string
  lines: PreviewLine[]
}

// ─── 纯函数（供 composable 与面板共用） ───

/** 当前世界是否在推演中（AI 回合 / 指令队列消费中），玩家应停止下军令 */
export function worldBusy(): boolean {
  const kernel = useAgentKernel()
  const sched = useGameScheduler()
  return kernel.loading.value || sched.status.value === 'running'
}

/** 出征/调兵等两城指令草稿 → GameOrder（未选齐时返回 null） */
export function draftOrder(s: PlannerState): GameOrder | null {
  const me = useGameStore().currentFaction
  if (!me) return null
  switch (s.command) {
    case 'attack':
      return s.sourceGb && s.targetGb && s.amount > 0
        ? { order: 'battle', from: s.sourceGb, to: s.targetGb, deployAmount: s.amount }
        : null
    case 'move':
      return s.sourceGb && s.targetGb && s.amount > 0
        ? { order: 'moveTroops', from: s.sourceGb, to: s.targetGb, amount: s.amount }
        : null
    case 'deploy':
      return s.sourceGb && s.amount > 0 ? { order: 'deploy', from: s.sourceGb, amount: s.amount } : null
    case 'recruit':
      return s.sourceGb && s.amount > 0 ? { order: 'recruit', gb: s.sourceGb, amount: s.amount } : null
    case 'fortify':
      return s.sourceGb && s.amount > 0 ? { order: 'fortify', gb: s.sourceGb, amount: s.amount } : null
    case 'rally':
      return s.sourceGb && s.amount > 0 ? { order: 'rally', gb: s.sourceGb, amount: s.amount } : null
    case 'retreat':
      return null // 收兵走列表按钮（onRetreat），不经统一 confirm
  }
}

/** 距离与远征衰减（distanceBetween=null 时引擎静默放行不扣费 → dist=null） */
export function marchInfo(a: string, b: string): { dist: number | null; factor: number } {
  const dist = distanceBetween(a, b)
  const factor = dist !== null ? expeditionFactor(dist) : 1
  return { dist, factor }
}

/** 是否有我方 active 战线从 from 打 to（防同向重复立线） */
export function hasLineBetween(store: ReturnType<typeof useGameStore>, from: string, to: string, me: Owner): boolean {
  return store.battles.some((b) => b.active && b.from === from && b.to === to && b.attacker === me)
}

/** 单城指令的合理兵力上限（不写库，仅作滑杆上限） */
export function amountMax(s: PlannerState): number {
  const store = useGameStore()
  const c = s.sourceGb ? store.cities[s.sourceGb] : undefined
  if (!c) return 1
  switch (s.command) {
    case 'attack':
    case 'move':
    case 'deploy':
      return Math.max(1, Math.floor(c.troops))
    case 'recruit':
      // 与 preview 的征兵量上限一致（驻军 + 200k 兜底，防一次性爆兵）
      return Math.max(1, Math.floor(c.troops) + 200)
    case 'fortify':
      return Math.max(1, 100 - (c.fort ?? 0))
    case 'rally':
      return Math.max(1, 100 - c.morale)
    default:
      return 1
  }
}

/** 指令默认数量（选齐/换指令后重置用） */
export function amountDefault(s: PlannerState): number {
  switch (s.command) {
    case 'attack':
    case 'move':
    case 'deploy':
    case 'recruit':
      return Math.min(10, amountMax(s))
    case 'fortify':
      return Math.min(5, amountMax(s))
    case 'rally':
      return Math.min(10, amountMax(s))
    default:
      return 1
  }
}

/** 实时预览：置灰原因 + 展示行（纯函数，可单测；store 为只读输入） */
export function orderPreview(s: PlannerState): OrderPreview {
  const store = useGameStore()
  const me = store.currentFaction
  const lines: PreviewLine[] = []

  if (!me) return { ok: false, reason: '尚未选择势力', lines }
  if (store.gameOver?.ended) return { ok: false, reason: '本局已结束', lines }

  const fromC = s.sourceGb ? store.cities[s.sourceGb] : undefined
  const toC = s.targetGb ? store.cities[s.targetGb] : undefined

  // 出征：source 己方、target 非己方、填兵、无同向战线、钱粮够
  if (s.command === 'attack') {
    if (!fromC) return { ok: false, reason: '先点击己方城为出发地', lines }
    if (fromC.owner !== me) return { ok: false, reason: '出发地须为己方城', lines }
    if (!toC) return { ok: false, reason: '再点击目标城（敌方/中立）', lines }
    if (toC.owner === me) return { ok: false, reason: '不能攻打己方城', lines }
    if (hasLineBetween(store, s.sourceGb!, s.targetGb!, me)) {
      return { ok: false, reason: '该战线已存在，请改用「增兵」补兵', lines }
    }
    if (!(s.amount > 0)) return { ok: false, reason: '请填写出兵兵力', lines }
    if (s.amount > fromC.troops) {
      return { ok: false, reason: `出兵量超过驻军（剩 ${fromC.troops}k）`, lines }
    }
    const info = marchInfo(s.sourceGb!, s.targetGb!)
    const march = info.dist !== null ? marchCost(info.dist, s.amount) : null
    const silver = march?.silver ?? 0
    const food = march?.food ?? 0
    const left = fromC.troops - s.amount
    lines.push(
      { label: '出战兵力', value: `${s.amount}k`, tone: 'ok' },
      { label: '留守驻军', value: `${left}k` },
    )
    if (info && info.dist !== null) {
      lines.push({ label: '路程', value: `${Math.round(info.dist)} km` })
      lines.push({ label: '远征损耗', value: info.factor < 0.99 ? `战力 ×${info.factor.toFixed(2)}（长途折损）` : '无（近程）', tone: info.factor < 0.99 ? 'warn' : 'muted' })
    } else {
      lines.push({ label: '路程', value: '无法测距', tone: 'muted' })
    }
    if (silver > 0 || food > 0) lines.push({ label: '行军消耗', value: `${silver}万银 / ${food}万石`, tone: 'muted' })
    const tre = store.getTreasury(me)
    const gra = store.getGranary(me)
    if (silver > tre) return { ok: false, reason: `饷银不足（需 ${silver}万，余 ${tre}万）`, lines }
    if (food > gra) return { ok: false, reason: `粮草不足（需 ${food}万石，余 ${gra}万石）`, lines }
    lines.push({ label: '敌方守军', value: `约 ${toC.troops}k`, tone: 'warn' })
    lines.push({ label: '城防 / 地形', value: `工事 ${toC.fort ?? 0} · ${terrainLabel(toC.terrain)}`, tone: 'muted' })
    lines.push({ label: '目标士气', value: `${toC.morale}`, tone: toC.morale <= 20 ? 'warn' : 'muted' })
    return { ok: true, lines }
  }

  // 调兵：source/target 均己方、填兵、钱粮够；target 正被攻 → 标注增援
  if (s.command === 'move') {
    if (!fromC) return { ok: false, reason: '先点击己方出发城', lines }
    if (fromC.owner !== me) return { ok: false, reason: '出发城须为己方城', lines }
    if (!toC) return { ok: false, reason: '再点击目的地（己方城）', lines }
    if (toC.owner !== me) return { ok: false, reason: '调兵目的地必须是己方城', lines }
    if (!(s.amount > 0)) return { ok: false, reason: '请填写调兵数量', lines }
    if (s.amount > fromC.troops) {
      return { ok: false, reason: `调出量超过驻军（剩 ${fromC.troops}k）`, lines }
    }
    const info = marchInfo(s.sourceGb!, s.targetGb!)
    const march = info.dist !== null ? marchCost(info.dist, s.amount) : null
    const silver = march?.silver ?? 0
    const food = march?.food ?? 0
    lines.push(
      { label: '调出', value: `${s.amount}k`, tone: 'ok' },
      { label: '出发城留守', value: `${fromC.troops - s.amount}k` },
    )
    if (info && info.dist !== null) {
      lines.push({ label: '路程', value: `${Math.round(info.dist)} km` })
      if (silver > 0 || food > 0) lines.push({ label: '行军消耗', value: `${silver}万银 / ${food}万石`, tone: 'muted' })
    }
    const underAttack = store.battles.some((b) => b.active && b.to === s.targetGb && b.defender === me)
    if (underAttack) lines.push({ label: '增援前线', value: '该城正被围攻', tone: 'warn' })
    const tre = store.getTreasury(me)
    const gra = store.getGranary(me)
    if (silver > tre) return { ok: false, reason: `饷银不足（需 ${silver}万，余 ${tre}万）`, lines }
    if (food > gra) return { ok: false, reason: `粮草不足（需 ${food}万石，余 ${gra}万石）`, lines }
    return { ok: true, lines }
  }

  // 增兵（deploy）：选有前线的己方城；引擎不收行军费
  if (s.command === 'deploy') {
    if (!fromC) return { ok: false, reason: '先点击有前线的己方城', lines }
    if (fromC.owner !== me) return { ok: false, reason: '操作城须为己方', lines }
    const linesHere = store.battles.filter((b) => b.active && b.from === s.sourceGb && b.attacker === me)
    if (!linesHere.length) {
      return { ok: false, reason: `${fromC.name} 没有我方前线（先「出征」立线）`, lines }
    }
    if (!(s.amount > 0)) return { ok: false, reason: '请填写增兵数量', lines }
    if (s.amount > fromC.troops) {
      return { ok: false, reason: `增兵量超过驻军（剩 ${fromC.troops}k）`, lines }
    }
    lines.push(
      { label: '驻军 → 前线', value: `${s.amount}k`, tone: 'ok' },
      { label: '留守', value: `${fromC.troops - s.amount}k` },
      { label: '现有前线', value: linesHere.map((b) => b.toName).join('、'), tone: 'warn' },
      { label: '行军消耗', value: '增兵免行军费（引擎现状）', tone: 'muted' },
    )
    return { ok: true, lines }
  }

  // 内政单城类：征兵 / 筑防 / 整军
  if (s.command === 'recruit' || s.command === 'fortify' || s.command === 'rally') {
    if (!fromC) return { ok: false, reason: '先点击己方城', lines }
    if (fromC.owner !== me) return { ok: false, reason: '操作城须为己方', lines }
    if (!(s.amount > 0)) return { ok: false, reason: '请填写数量', lines }
    const cost = computeActionCost(s.command, s.amount)
    if (s.command === 'recruit') {
      if (s.amount > fromC.troops + 200) return { ok: false, reason: '征兵量过大（请≤驻军+200k）', lines }
      lines.push({ label: '募兵', value: `+${s.amount}k（现驻军 ${fromC.troops}k）`, tone: 'ok' })
    } else if (s.command === 'fortify') {
      const cap = 100 - (fromC.fort ?? 0)
      if (s.amount > cap) return { ok: false, reason: `工事将满（现 ${fromC.fort ?? 0}，最多再加 ${cap}）`, lines }
      lines.push({ label: '筑防', value: `工事 ${fromC.fort ?? 0} → ${(fromC.fort ?? 0) + s.amount}`, tone: 'ok' })
    } else {
      const cap = 100 - fromC.morale
      if (s.amount > cap) return { ok: false, reason: `士气将满（现 ${fromC.morale}，最多再加 ${cap}）`, lines }
      lines.push({ label: '整军', value: `士气 ${fromC.morale} → ${fromC.morale + s.amount}`, tone: 'ok' })
    }
    lines.push({ label: '内政消耗', value: `${cost.silver}万银${cost.food ? ` / ${cost.food}万石` : ''}`, tone: 'muted' })
    const tre = store.getTreasury(me)
    const gra = store.getGranary(me)
    if (cost.silver > tre) return { ok: false, reason: `饷银不足（需 ${cost.silver}万，余 ${tre}万）`, lines }
    if (cost.food > 0 && cost.food > gra) {
      return { ok: false, reason: `粮草不足（需 ${cost.food}万石，余 ${gra}万石）`, lines }
    }
    return { ok: true, lines }
  }

  // 收兵：列表交互，无统一 confirm
  return { ok: false, reason: '收兵请从下方战线列表操作', lines }
}

function terrainLabel(t: string | undefined): string {
  const map: Record<string, string> = { PLAIN: '平原', HILL: '丘陵', MOUNTAIN: '山地', FOREST: '森林', CITY: '城市' }
  return map[(t ?? '').toUpperCase()] || '平原'
}

// ─── composable ───

export type UseOrderPlanner = ReturnType<typeof useOrderPlanner>

export function useOrderPlanner() {
  const store = useGameStore()
  const { push: pushToast } = useToast()

  const s = reactive<PlannerState>({
    active: false,
    command: 'attack',
    sourceGb: null,
    targetGb: null,
    amount: 0,
    busy: false,
  })

  /** 我方可收兵战线（仅我方为攻方且 active） */
  const myAttackLines = computed<BattleInfo[]>(() => {
    const me = store.currentFaction
    if (!me) return []
    return store.battles.filter((b) => b.active && b.attacker === me)
  })

  /** 各指令实时预览（面板展示 + 确认置灰共用） */
  const preview = computed<OrderPreview>(() => orderPreview(s))

  /** 预览中的可用上限（滑杆用） */
  const max = computed(() => (s.sourceGb ? amountMax(s) : 1))
  const amount = computed({
    get: () => s.amount,
    set: (v: number) => {
      const n = Math.max(0, Math.floor(v) || 0)
      s.amount = Math.min(max.value, n)
    },
  })

  function setCommand(c: PlannerCommand): void {
    if (s.command === c) return
    s.command = c
    // 换指令清目标与数量，源城尽量保留（若不再属于己方由 preview 拦截）
    s.targetGb = null
    s.amount = 0
  }

  /** 地图拾取入口（LeafletMap.onClick 军令分支调用）。gb 需在 store 中存在。 */
  function onCityClick(gb: string): void {
    if (worldBusy()) {
      pushToast({ icon: 'route', tone: 'neutral', title: '军令', text: '世界推演中，请稍候再下达军令' })
      return
    }
    const me = store.currentFaction
    const c = store.cities[gb]
    if (!me) {
      pushToast({ icon: 'route', tone: 'neutral', title: '军令', text: '尚未选择势力' })
      return
    }
    if (!c) {
      pushToast({ icon: 'route', tone: 'neutral', title: '军令', text: '该地不可下达军令' })
      return
    }
    const isOwn = c.owner === me

    if (s.command === 'retreat') {
      pushToast({ icon: 'route', tone: 'neutral', title: '收兵', text: '请从下方战线列表选择撤退' })
      return
    }

    // 单城类：点己方城即定位
    if (ONE_CITY.includes(s.command)) {
      if (!isOwn) {
        pushToast({ icon: 'route', tone: 'neutral', title: '军令', text: `${c.name} 不是己方城，请点击己方城` })
        return
      }
      s.sourceGb = gb
      s.targetGb = null
      s.amount = 0
      return
    }

    // 两城类：attack / move
    if (s.command === 'attack') {
      if (isOwn) {
        if (s.targetGb === gb) return
        s.sourceGb = gb
        s.targetGb = null
        s.amount = 0
      } else {
        if (!s.sourceGb) {
          pushToast({ icon: 'route', tone: 'neutral', title: '出征', text: '请先点击己方城作为出发地' })
          return
        }
        if (gb === s.sourceGb) return
        s.targetGb = gb
        s.amount = 0
      }
      return
    }

    if (s.command === 'move') {
      if (!isOwn) {
        pushToast({ icon: 'route', tone: 'neutral', title: '调兵', text: '调兵目的地必须是己方城' })
        return
      }
      if (!s.sourceGb || s.sourceGb === gb) {
        s.sourceGb = gb
        s.targetGb = null
        s.amount = 0
      } else {
        s.targetGb = gb
        s.amount = 0
      }
    }
  }

  /** 执行确认：预览不通过则拒绝；通过则经 executeOrder 落库 */
  async function confirm(): Promise<OrderResult> {
    if (worldBusy()) {
      return { ok: false, reason: '世界推演中，请稍候' }
    }
    if (!preview.value.ok) {
      return { ok: false, reason: preview.value.reason }
    }
    const order = draftOrder(s)
    if (!order) return { ok: false, reason: '军令未选齐' }
    s.busy = true
    try {
      const r = await executeOrder(order)
      if (r.ok) {
        // 成功：清目标、保留兵力值与军令模式（同源城同指令可连发；数值按新上限收敛）
        s.targetGb = null
        s.amount = Math.min(s.amount, amountMax(s))
      }
      return r as OrderResult
    } finally {
      s.busy = false
    }
  }

  /** 开/关军令模式（清草稿） */
  function setActive(v: boolean): void {
    if (v === s.active) return
    s.active = v
    if (!v) reset()
  }

  function reset(): void {
    s.command = 'attack'
    s.sourceGb = null
    s.targetGb = null
    s.amount = 0
  }

  // 世界回合开始（loading 由关→开）时自动清草稿，避免过期军令
  const kernel = useAgentKernel()
  watch(
    () => kernel.loading.value,
    (on) => {
      if (on) reset()
    },
  )

  return {
    state: s,
    preview,
    amount,
    max,
    myAttackLines,
    setCommand,
    onCityClick,
    confirm,
    reset,
    setActive,
  }
}
