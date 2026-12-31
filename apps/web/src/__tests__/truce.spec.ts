/**
 * 停战 / 和谈真正生效（W1）规格。
 *
 * 覆盖：
 * - truceUntilFrom：签署日 + TRUCE_DAYS，跨月/跨年，非法日期返回空串
 * - 玩家外交 forceSettle（intent=peace）落 truceUntil；停战期内 checkLiveOrder 拒绝开战，过期放行
 * - AI↔AI peace 落 truceUntil；AI↔AI war 提案在停战期被拒并给出可读叙事
 * - relationChange 改为 war 时 truceUntil 被清除
 * - 战场议和 planFieldPeace：赔款 + 城下之盟关系，任一事件被拒则整批作废（关系不变）
 * - 存档重放：带 truceUntil 的事件一致重建，老事件（无 truceUntil）仍可读
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { setActivePinia, createPinia, getActivePinia } from 'pinia'
import { mount } from '@vue/test-utils'
import { nextTick } from 'vue'
import { useGameStore } from '@/stores/game'
import { useDiplomacyBus } from '@/composables/useDiplomacyBus'
import DiplomacyPanel from '@/components/DiplomacyPanel.vue'
import { Owner } from '@/data/owners'
import { TRUCE_DAYS } from '@/data/gameConfig'
import { checkLiveOrder } from '@/utils/gameplayRules'
import {
  isInTruce,
  planFieldPeace,
  readRelation,
  relationKey,
  truceUntilFrom,
  type DiplomacyIntent,
  type DiplomacyRecord,
} from '@/utils/diplomacy'
import { clearLocations, registerLocations } from '@/utils/locationResolver'
import raw from '@/data/chinaCities.seed.json'

vi.mock('@/utils/aiDiplomacy', () => ({
  invokeDiplomacyRoute: vi.fn<() => Promise<object>>(),
  invokeDiplomacyReply: vi.fn<() => Promise<object>>(),
  invokeDiplomacySettle: vi.fn<() => Promise<object>>().mockResolvedValue({ narrative: '外交交涉告一段落。' }),
}))

function setupWorld() {
  localStorage.clear()
  setActivePinia(createPinia())
  const store = useGameStore()
  store.initWorld()
  store.selectFaction(Owner.SCC)
  useDiplomacyBus().cancelDiplomacy()
  clearLocations()
  registerLocations(raw.filter(c => c.gb).map((c, i) => ({
    type: 'Feature',
    properties: { name: c.name, gb: c.gb },
    geometry: { type: 'Point', coordinates: [100 + i / 1000, 30] },
  })) as unknown as GeoJSON.Feature[], 'gb')
  return store
}

function cityByName(name: string) {
  const store = useGameStore()
  const city = Object.values(store.cities).find(c => c.name === name)
  if (!city) throw new Error(`seed 缺少城市：${name}`)
  return city
}

const TRUCE_REASON = '双方尚在停战期，不能开战'

/** 造一条玩家发起、对方已 accept 的 negotiating 记录，并捞回 session（模拟面板收口前的状态） */
function seedPlayerSession(store: ReturnType<typeof useGameStore>, intent: DiplomacyIntent, target: Owner) {
  const record: DiplomacyRecord = {
    id: `diplo_test_${intent}`,
    playerFaction: store.currentFaction!,
    targetFaction: target,
    initiator: store.currentFaction ?? undefined,
    intent,
    rounds: [{ round: 1, playerMessage: '遣使交涉', stance: 'accept', reply: '对方许之' }],
    status: 'negotiating',
    createdAt: store.currentDate,
  }
  store.upsertDiplomacyRecord(record)
  useDiplomacyBus().recoverSession()
  return record
}

beforeEach(() => {
  setupWorld()
})

describe('truceUntilFrom / TRUCE_DAYS', () => {
  it('停战期为签署日 + TRUCE_DAYS', () => {
    expect(TRUCE_DAYS).toBe(90)
    expect(truceUntilFrom('1931-04-01')).toBe('1931-06-30')
  })

  it('跨月', () => {
    expect(truceUntilFrom('1931-01-15')).toBe('1931-04-15')
    expect(truceUntilFrom('1931-08-31')).toBe('1931-11-29')
  })

  it('跨年', () => {
    // 1932 为闰年：12-01 + 90 日 = 2 月 29 日
    expect(truceUntilFrom('1931-12-01')).toBe('1932-02-29')
    expect(truceUntilFrom('1931-11-15')).toBe('1932-02-13')
  })

  it('闰年二月照常计算', () => {
    expect(truceUntilFrom('1932-02-01')).toBe('1932-05-01')
  })

  it.each(['', 'not-a-date', '1931-4-1', '1931-02-30', '1931-13-01', '1931/04/01'])(
    '非法日期 %s 返回空串且不抛错',
    (bad) => {
      expect(truceUntilFrom(bad)).toBe('')
    },
  )
})

describe('玩家外交（forceSettle intent=peace）', () => {
  it('停战成立时写入 truceUntil 与 note', async () => {
    const store = useGameStore()
    seedPlayerSession(store, 'peace', Owner.SHX)
    expect(useDiplomacyBus().currentSession.value?.intent).toBe('peace')

    await useDiplomacyBus().forceSettle()

    const rel = readRelation(store.relations, Owner.SCC, Owner.SHX)
    expect(rel.status).toBe('peace')
    expect(rel.truceUntil).toBe(truceUntilFrom(store.currentDate))
    expect(rel.note).toBeTruthy()
    // 停战期内不可再战
    expect(isInTruce(store.relations, Owner.SCC, Owner.SHX, store.currentDate)).toBe(true)
  })

  it('停战期内玩家宣战被拒（不改关系）', async () => {
    const store = useGameStore()
    seedPlayerSession(store, 'peace', Owner.SHX)
    await useDiplomacyBus().forceSettle()
    const before = store.getSnapshot()

    seedPlayerSession(store, 'war', Owner.SHX)
    const res = await useDiplomacyBus().forceSettle()

    expect(res.narrative).toContain('停战期')
    expect(store.getSnapshot().relations).toEqual(before.relations)
  })
})

describe('AI↔AI 外交', () => {
  it('接受 peace 提案即落 truceUntil', () => {
    const store = useGameStore()
    const bus = useDiplomacyBus()
    // 默认 SHX-GXC 为和平，提案 peace 会被确定性策略接受
    const record = bus.startAiDiplomacy(Owner.SHX, Owner.GXC, 'peace', '晋桂两系罢兵')

    expect(record?.finalStance).toBe('accept')
    const rel = readRelation(store.relations, Owner.SHX, Owner.GXC)
    expect(rel.status).toBe('peace')
    expect(rel.truceUntil).toBe(truceUntilFrom(store.currentDate))
  })

  it('停战期内的 war 提案一律被拒，并留一句可读叙事', () => {
    const store = useGameStore()
    const bus = useDiplomacyBus()
    const truceUntil = truceUntilFrom(store.currentDate)
    store.applyEvent({
      type: 'relationChange', a: Owner.SHX, b: Owner.GXC, status: 'peace', truceUntil,
    })

    const record = bus.startAiDiplomacy(Owner.SHX, Owner.GXC, 'war', '晋绥军欲假道入桂')

    expect(record?.finalStance).toBe('reject')
    expect(record?.status).toBe('settled')
    expect(record?.settleNarrative).toContain('停战期')
    expect(record?.settleNarrative).toContain(truceUntil)
    expect(readRelation(store.relations, Owner.SHX, Owner.GXC).status).toBe('peace')
  })
})

describe('checkLiveOrder 停战期校验', () => {
  it('期内拒绝开战，过期当日即放行', () => {
    const store = useGameStore()
    // 成都→资阳→重庆：成都出发、重庆为国民政府所属，路线合法；先补足军费排除银粮干扰
    const home = cityByName('成都市')
    const target = cityByName('重庆市')
    store.applyEvent({ type: 'treasuryChange', faction: Owner.SCC, delta: 3000 })
    store.applyEvent({ type: 'granaryChange', faction: Owner.SCC, delta: 3000 })
    const truceUntil = truceUntilFrom(store.currentDate)
    store.applyEvent({ type: 'relationChange', a: Owner.SCC, b: target.owner, status: 'peace', truceUntil })

    expect(checkLiveOrder({ order: 'battle', from: home.gb, to: target.gb }))
      .toMatchObject({ ok: false, reason: TRUCE_REASON })

    // 推到停战截止日当天：已出停战期
    expect(store.applyEvent({ type: 'dateAdvance', date: truceUntil }).ok).toBe(true)
    expect(isInTruce(store.relations, Owner.SCC, target.owner, store.currentDate)).toBe(false)
    expect(checkLiveOrder({ order: 'battle', from: home.gb, to: target.gb }))
      .toMatchObject({ ok: true, actor: Owner.SCC })
  })
})

describe('relationChange 的 truceUntil 生命周期', () => {
  it('改为 war 时清除 truceUntil 与停战备注', () => {
    const store = useGameStore()
    const key = relationKey(Owner.SCC, Owner.KMT)
    store.applyEvent({
      type: 'relationChange', a: Owner.SCC, b: Owner.KMT, status: 'peace',
      truceUntil: '1931-08-01', note: '城下之盟',
    })
    expect(store.relations[key]).toMatchObject({ status: 'peace', truceUntil: '1931-08-01' })

    store.applyEvent({ type: 'relationChange', a: Owner.SCC, b: Owner.KMT, status: 'war', note: '宣战' })

    expect(store.relations[key]!.status).toBe('war')
    expect(store.relations[key]!.truceUntil).toBeUndefined()
    expect(isInTruce(store.relations, Owner.SCC, Owner.KMT, '1931-04-02')).toBe(false)
  })

  it('同盟同样不带停战期', () => {
    const store = useGameStore()
    const key = relationKey(Owner.SCC, Owner.KMT)
    store.applyEvent({
      type: 'relationChange', a: Owner.SCC, b: Owner.KMT, status: 'peace', truceUntil: '1931-08-01',
    })
    store.applyEvent({ type: 'relationChange', a: Owner.SCC, b: Owner.KMT, status: 'alliance' })
    expect(store.relations[key]!.truceUntil).toBeUndefined()
  })
})

describe('战场议和（城下之盟）', () => {
  it('赔款与停战关系一次落库', () => {
    const store = useGameStore()
    const me = store.currentFaction!
    const foe = Owner.KMT
    // 议和前双方在交战
    store.applyEvent({ type: 'relationChange', a: me, b: foe, status: 'war', note: '战端已开' })
    const beforeMine = store.getTreasury(me)
    const beforeFoe = store.getTreasury(foe)

    const plan = planFieldPeace(me, foe, 20, store.currentDate)
    expect(plan.truceUntil).toBe(truceUntilFrom(store.currentDate))
    expect(store.applyEvents(plan.events).ok).toBe(true)

    const rel = readRelation(store.relations, me, foe)
    expect(rel.status).toBe('peace')
    expect(rel.truceUntil).toBe(plan.truceUntil)
    expect(rel.note).toBe('城下之盟')
    expect(store.getTreasury(me)).toBe(beforeMine - 20)
    expect(store.getTreasury(foe)).toBe(beforeFoe + 20)
    // 议和后当期不可再进攻
    expect(isInTruce(store.relations, me, foe, store.currentDate)).toBe(true)
  })

  it('互不赔款时只落关系', () => {
    const store = useGameStore()
    const me = store.currentFaction!
    store.applyEvent({ type: 'relationChange', a: me, b: Owner.KMT, status: 'war' })
    const beforeMine = store.getTreasury(me)
    const plan = planFieldPeace(me, Owner.KMT, 0, store.currentDate)
    expect(plan.events).toHaveLength(1)
    expect(store.applyEvents(plan.events).ok).toBe(true)
    expect(store.getTreasury(me)).toBe(beforeMine)
    expect(readRelation(store.relations, me, Owner.KMT).status).toBe('peace')
  })

  it('同批任一事件被拒 → 赔款与关系都不落地（仍是 war）', () => {
    const store = useGameStore()
    const me = store.currentFaction!
    store.applyEvent({ type: 'relationChange', a: me, b: Owner.KMT, status: 'war' })
    const before = store.getSnapshot()
    const plan = planFieldPeace(me, Owner.KMT, 30, store.currentDate)
    const events = [...plan.events, { type: 'deploy', fromGb: 'missing-city', amount: 5 }]

    expect(store.applyEvents(events as never).ok).toBe(false)

    expect(store.getSnapshot()).toEqual(before)
    expect(readRelation(store.relations, me, Owner.KMT).status).toBe('war')
  })
})

describe('存档重放', () => {
  it('带 truceUntil 的事件重放后关系一致，老事件（无 truceUntil）仍可读', () => {
    const store = useGameStore()
    store.applyEvent({
      type: 'relationChange', a: Owner.SCC, b: Owner.KMT, status: 'peace',
      truceUntil: '1931-07-30', note: '城下之盟',
    })
    // 老存档里可能存在的「无 truceUntil」停战事件
    store.applyEvent({ type: 'relationChange', a: Owner.SCC, b: Owner.SHX, status: 'peace' })

    expect(store.save('truce_replay')).toBe(true)
    expect(store.load('truce_replay')).toBe(true)

    expect(readRelation(store.relations, Owner.SCC, Owner.KMT)).toMatchObject({
      status: 'peace', truceUntil: '1931-07-30', note: '城下之盟',
    })
    const legacy = readRelation(store.relations, Owner.SCC, Owner.SHX)
    expect(legacy.status).toBe('peace')
    expect(legacy.truceUntil).toBeUndefined()
  })
})

describe('外交面板停战展示', () => {
  it('停战期内把「和平」显示为「停战至 yyyy-mm-dd」', async () => {
    const store = useGameStore()
    const truceUntil = truceUntilFrom(store.currentDate)
    store.applyEvent({ type: 'relationChange', a: Owner.SCC, b: Owner.SHX, status: 'peace', truceUntil })

    const wrapper = mount(DiplomacyPanel, {
      props: { visible: true },
      global: { plugins: [getActivePinia()!] },
      attachTo: document.body,
    })
    await nextTick()
    // GameModal 用 Teleport 挂到 body，故读 body 文本
    expect(document.body.textContent).toContain(`停战至 ${truceUntil}`)
    wrapper.unmount()
  })
})
