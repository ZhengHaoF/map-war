# 2027-01-01 玩法迭代记录

本轮把评审清单（[gameplay-review.md](gameplay-review.md)）与实机发现的问题整理成七项可核对的改动：常驻状态栏与结束回合、战斗公式补「守方压力项」、停战／和谈真正生效、模型失败时的规则兜底、全势力中期目标加期限与奖惩、界面修复，以及回归断言的重新钉定。

本文与 [未修改的问题.md](未修改的问题.md) 的「2027-01-01 玩法迭代记录」一节互补：那里按「问题是否仍开放」归档，这里按「改了什么、怎么验的」展开。所有数字都来自实际运行或既有已核对记录，采集时间与命令逐处写明；真实模型长局与真人试玩未做，见文末清单。

## 背景

**评审清单**（[gameplay-review.md](gameplay-review.md)，2026-10-12）里与本轮直接相关的是：

- **P0-1** 敌方行动完全依赖远程模型，没有规则底座；某势力模型失败时该势力本轮没有新指令，对抗强度系于网络。
- **P0-2** 低兵力区间战斗分辨率不足：单轮整千取整、攻方损耗不含守方兵力。其中「攻方损耗加入守方规模项」被 [battle-rounding-experiment.md](battle-rounding-experiment.md) 列为 **Option B**，并要求单独做对照实验后再落地。
- **P1-1** 中期目标只覆盖川军；川军目标第一步只需打 1k 守军，完成后没有奖励、没有风险。
- **P1-5** 调试面板没有门控，作弊入口暴露在正式工具栏。

**实机／代码发现**：

- 地图底部没有常驻的资源与行动点视图，回合结束必须先打开指挥面板（界面修复项）。
- `truceUntil` 在运行时从未被写入，外交「议和」与战场「议和」都不会真正改关系，停战形同虚设。
- 择势弹窗在缺名字时只把按钮置灰，没有缺项提示；游戏内「读取 → 另起新局」没有二次确认；工具栏有重复的「前线」按钮；展开态图例与新增的状态栏可能重叠。
- `tests/livePlayRegression.spec.ts` 里有一条本来就在失败的陈旧断言（按旧战斗公式钉死），公式改动后必须先把它修好，回归才有意义。

## 验证环境与命令

命令在 `apps/web` 下运行，下面一组数字是**最终门禁（2027-01-01）**，采集于本机 **2027-01-01 01:21–01:23**；轮次中途（00:56–00:57）采过一份 **948 passed / 10 skipped** 的快照，已被下列最终值取代。战斗对照脚本重跑于 **2027-01-01 01:00:32**。

```sh
cd apps/web
npx vue-tsc --noEmit            # exit 0，无输出（0 错误）
npx eslint .                    # exit 0，无输出（0 错误）
npx oxlint .                    # Found 0 warnings and 31 errors. (215 files, 129 rules)
npx vitest run --pool=threads   # Test Files 79 passed | 5 skipped (84)
                                #      Tests 958 passed | 10 skipped (968)
cd ..
node scripts/report-attacker-pressure.mjs   # exit 0，镜像自检通过，打印 Table 0–6 与汇总
```

| 命令 | 结果 | 备注 |
| --- | --- | --- |
| `npx vue-tsc --noEmit` | **通过（exit 0，无输出，0 错误）** | 只统计类型检查，不含构建 |
| `npx eslint .` | **通过（exit 0，0 错误）** | 最终门禁新增项，与 `oxlint` 并行使用 |
| `npx vitest run --pool=threads` | **958 passed / 10 skipped（968）**，**79 passed / 5 skipped（84）** 个测试文件 | 跳过的是真实模型用例，不计作通过 |
| `npx oxlint .` | **0 warnings / 31 errors** | 31 个 error 全在既有测试文件（`no-unused-vars`、`vitest/expect-expect` 等），本轮新增 `src` 运行代码无新增 lint 错 |
| `node scripts/report-attacker-pressure.mjs` | **exit 0** | 纯 ESM、零依赖、7200 次模拟，开跑前镜像自检（α=0 复现旧公式、α=0.15 复现测试向量） |

## 七项改动

### 1. 常驻状态栏与结束回合

- 新增 `apps/web/src/components/StatusBar.vue`：势力名 · 银库+净银 · 粮仓+净粮 · 行动点 `n/6` · 「结束回合」；在 `LeafletMap.vue` 以 `v-if="!introSession"` 挂载，开场演出期间不渲染，并随 `.map-ui` 在开场／云雾演出时隐藏。
- 新增 `apps/web/src/composables/useEndTurn.ts`：导出唯一的 `endPlayerTurn()` 与忙碌／加载判据（`loading` / `busy` / `progress`）。状态栏与指挥面板共用同一实现与判据；`busy` 同时看世界推演、调度器状态与在途 AI 请求，行动点为 0 仍可结束回合（既有设计）。
- **验证**：`src/__tests__/statusBar.spec.ts`（实际执行 **7** 例）+ `vue-tsc`。

### 2. 战斗公式补「守方压力项」（Option B）

- `apps/web/src/utils/battleFormula.ts`：攻方损耗率乘上
  `pressureF = 1 + α × min(cap, 守方有效战力 / 攻方有效战力)`，其中守方有效战力 = `defTroops × fortF`，攻方有效战力 = `atkForce × distanceFactor`。
- `apps/web/src/data/gameConfig.ts`（仅 `BATTLE` 段）：`attackerPressureFactor = 0.15`（α）、`attackerPressureCap = 3`。α=0 时 `pressureF` 恒为 1，逐位回到旧公式，回滚只改一个数。守方公式、减员下限、士气推导均未动。
- 对照实验脚本 `scripts/report-attacker-pressure.mjs`（7200 次模拟、镜像自检）；完整方法、Table 0–6 与结论见 **[battle-attacker-pressure.md](battle-attacker-pressure.md)**。
- **验证数据**（本机重跑脚本输出）：中位回合 **10 → 9**、平均回合 **11.67 → 10.11**；攻方胜率 **44.6% → 40.6%**；胜负翻转 **58/1440（4.0%，全部单向）**；攻方累计损失均值 **+2.2%**（中位 +1.9%）；30 回合封顶 0 → 0；扫尾区间（守/攻 < 0.5）翻转仅 **6/720（0.8%）**。
- **验证**：`src/__tests__/battleFormula.spec.ts` 新增用例并重钉向量；`tests/tacticalAssessment.spec.ts`、`tests/livePlayRegression.spec.ts` 受影响期望重钉。

### 3. 停战／和谈真正生效

- 此前 `truceUntil` 在运行时从未被写入，战场「议和」只关弹窗、不改关系。
- `apps/web/src/data/gameConfig.ts` 新增 `TRUCE_DAYS = 90`；`utils/diplomacy.ts` 新增 `truceUntilFrom(currentDate)`（签署日 + 90 天，ISO `yyyy-mm-dd`）与 `planFieldPeace(...)`（赔款双向转移 + `war → peace` 带停战期，纯函数只描述事件）。
- 三处落点都写 `truceUntil`：玩家外交（`useDiplomacyBus.ts`）、AI↔AI 停战（`useDiplomacyBus.ts`）、战场议和（`LeafletMap.vue`）。AI 的 `war` 提案在停战期内被拒；外交关系列表把「和平」显示为「**停战至 yyyy-mm-dd**」；议和弹窗注明「议和后双方停战 90 日（期内不得再开战）」。
- **验证**：新增 `src/__tests__/truce.spec.ts`（实际执行 **22** 例，含 `it.each` 展开）。

### 4. 模型失败时的规则兜底（可开关，有意收窄旧约束）

- `apps/web/src/data/gameConfig.ts` 新增 `LLM_FAILURE_RULE_FALLBACK = true`。
- **只在模型侧失败时介入**：`needsRuleFallback` 只认 `request` / `format` / `timeout` / `missing` 四种结果；合法空计划、部分指令被预检拒绝、玩家主动「停止等待」均不介入。
- **量很小**：用 `buildFactionInitiative` 的示例（`fallbackOrdersFor`）或 `decideRuleMinorFactions` 补发；每势力 ≤2 条、battle ≤1、全回合合计 ≤ `RULE_AI_MAX_ORDERS_PER_TURN`（3）；每条都再经 `checkLiveOrder` 预检。
- **仍然算降级**：`aiStatus` 新增 `fallback` / `fallbackLabels` 并改写文案；进度横幅新增「模型失败，本地规则补发」任务行；回合摘要在有兜底时不再说「不能视为敌方主动不行动」。
- **验证**：`src/__tests__/ruleFallback.spec.ts`（实际执行 **11** 例）+ `src/__tests__/ruleFallbackOff.spec.ts`（**1** 例，关闭开关后不介入）。
- 这条是对 [ai-fallback-and-load-boundary.md](ai-fallback-and-load-boundary.md)「不新增规则型敌方 AI」的**有意收窄**，理由与边界见该文档新增的「2027-01-01 修订」小节。

### 5. 全势力中期目标加期限与奖惩

- `apps/web/src/data/factionGoals.ts`：每个势力补 `deadlineTurn`（KMT/JPN **20**、NEA/SHX/GXC **22**、其余 **24**）与奖惩；缺省奖惩来自 `gameConfig.ts`（完成 +120 万银、首都士气 +8；过期 -60 万银、首都士气 -6）。
- `apps/web/src/utils/factionGoals.ts` 的评估结果新增 `deadlineTurn` / `remainingTurns` / `expired` 并与既有 `resolved` 一起返回。
- kernel（`useAgentKernel.ts`）在每回合 tick 阶段结算：以 `goalResolutions`（key = `${faction}:${goalId}`）为唯一判据，奖惩经 `treasuryChange` / `moraleChange` / `goalResolved` 事件落 `eventLog`；记录随存档保存、读档只重放不重判，因此不重复发放；势力 AI 上下文注入目标进度与剩余回合。
- **验证**：新增 `src/__tests__/factionGoalLifecycle.spec.ts`（**8** 例）；`src/__tests__/factionGoals.spec.ts`（本文件实际执行 **13** 例，含本轮扩展）。

### 6. 界面修复

| 项 | 位置 | 说明 |
| --- | --- | --- |
| 择势缺项提示 + 自动聚焦名字 | `OnboardingView.vue` | 选了势力却没填名字时给出缺项提示，并在进入择势时聚焦名字框；`onboardingHint.spec.ts`（**4** 例） |
| 「切换玩家操控」开发态门控 | `FactionDebugPanel.vue` | `isDev = import.meta.env.DEV`，与地图调试按钮同一判据，正式环境不渲染 |
| 「读取 → 另起新局」二次确认 | `LeafletMap.vue` 弹窗 → `useSaveGame.ts` | 先弹二次确认（说明未保存进度会丢），确认后走 `startNewGame` 复用重开路径，把舞台交回择势；`newGameRestart.spec.ts`（**6** 例） |
| 战役面板出兵量默认全部可出战兵力 | `CampaignPanel.vue` | 驻军 + 已部署 fieldForce，再受本城驻军上限约束 |
| 移除重复的「前线」按钮 | `LeafletMap.vue` | 工具栏只保留「进攻」/「调兵」（A / M） |
| 展开态图例上移 | `ui/LegendPanel.vue` | 展开态 `bottom: 90px`，窄屏 118px，避开底部状态栏 |
| 陈旧回归断言重钉 | `tests/livePlayRegression.spec.ts` | 按新公式逐回合手算后重钉：守军残 **0.3k** / 士气 **40**（原 0.2k / 38） |

## 评审清单状态核对

| 编号 | 本轮实际进展（只写代码与测试能证明的部分） |
| --- | --- |
| P0-1 | **部分缓解**：模型失败时不再是「该势力本轮没有新指令」，规则兜底会补发少量合法指令（第 4 项）。模型仍是默认决策者，兜底默认开、量很小；真实环境 24 次请求 11 次 502 的问题本身未解决。 |
| P0-2 | **本轮动的不是取整**：攻方损耗新增「守方压力项」（第 2 项）；低兵力整千取整平台仍在，0.1k 粒度方案未采用。 |
| P1-1 | **已解决**：目标改为全势力数据驱动 + 期限 + 奖惩（第 5 项）。川军昭通守军仍为 1k，未按评审建议调高。 |
| P1-5 | **已修**：「切换玩家操控」加 `isDev` 门控（第 6 项）。地图调试按钮是否仍有其他暴露面本轮未逐项复核。 |
| 等待可见性 | **已落地（2026-10-11）**：见 [world-ai-wait-control.md](world-ai-wait-control.md)；2027-01-01 再补失败兜底。 |

## 浏览器实测（归属说明）

本轮 UI 侧改动方在浏览器中实测了常驻状态栏、择势缺项提示、游戏内「另起新局」二次确认与展开态图例位置四项。**本文档收尾时按任务约束不启动 dev server，没有重复这些浏览器验证**，因此它们在此只作为「本轮变更方报告」，不作为本次文档收尾的复验结论；文档里的可复验数字只有上文的 `vue-tsc` / `vitest` / `oxlint` / 对照脚本四组。

## 本轮未做 / 仍待验证

- **经济再平衡**：未调系数，需重跑 20–40 回合矩阵（方法见 [economy-benchmark-report.md](economy-benchmark-report.md)）后再决定。
- **真实模型长局**：未做。本轮全部数字来自单测、离线脚本与离线对照实验，不是浏览器真实模型对局。
- **真人试玩**：未做。
- **规则兜底对 AI 行为的影响**：需长局观察；本轮只证明失败路径会补发合法指令、正常路径（含合法空计划、部分预检拒绝、主动停止等待）完全不介入。
- **城池同质化**：342/375 座城属性完全相同（[gameplay-review.md](gameplay-review.md) P2-1）未动。
- **P0-2 的取整方案**：0.1k 粒度仍未采用，只补了攻方损耗的守方压力项。
- **地图调试入口的其他暴露面**：未逐项复核。

## 相关文档

- 战斗对照实验： [battle-attacker-pressure.md](battle-attacker-pressure.md)、[battle-rounding-experiment.md](battle-rounding-experiment.md)
- 问题归档与本轮条目：[未修改的问题.md](未修改的问题.md)
- 模型失败边界：[ai-fallback-and-load-boundary.md](ai-fallback-and-load-boundary.md)
- 等待控制： [world-ai-wait-control.md](world-ai-wait-control.md)
- 评审清单： [gameplay-review.md](gameplay-review.md)
