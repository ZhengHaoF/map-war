# 烽火舆图 · Warlords 1931

全栈战争地图策略游戏。仓库采用 **pnpm workspace** 单仓多包（monorepo）结构：

| 目录 | 说明 |
| --- | --- |
| `apps/web` | 前端：Vue 3 + Vite + Pinia + Vue Router + PixiJS 8 |
| `apps/server` | 后端：NestJS 10 + OpenAI SDK，DeepSeek AI 代理（含认证、限流与预算控制） |
| `scripts/` | 数据处理脚本（Python） |
| `docs/` | 项目文档 |

## 快速开始

```sh
pnpm install        # 在仓库根目录一次安装前后端依赖（单一锁文件）
pnpm dev            # 并行启动前端(5715)与后端(3001)
```

仅启动某一端：

```sh
pnpm dev:web        # 仅前端
pnpm dev:server     # 仅后端
```

> ⚠️ **端口对齐**：前端 Vite 实际端口是 **5715**（`apps/web/vite.config.ts`），而后端 `CORS_ORIGIN` 默认是 `http://localhost:5173`（`apps/server/.env.example`）。本地联调请把 `apps/server/.env` 的 `CORS_ORIGIN` 改为 `http://localhost:5715`，否则浏览器会因 CORS 拦截 `/api` 请求（Vite 的 `/api` dev proxy 只解决「前端→后端」连通，不解决浏览器跨域预检）。

## 地图行军

平时点击己方城市不直接打开行军弹窗。先点击工具栏“进攻”或“调兵”，地图黄色高亮己方可选城市并提示选择出发城；选好后黄色高亮合法目标，再选一次才把两城与行动类型带入行军预览。已有选中城市也不会跳过出发城步骤，调整兵量、检查路线与银粮后仍需点击底栏“确认进攻／确认调兵”，不会自动发兵。

黄色表示当前阶段可选，蓝色为已选出发城，朱砂色为预览目标；高亮不代表预算充足或战斗安全。选目标期间可重选出发城，弹窗打开后仍可用下拉框调整；A 进攻、M 调兵、Esc 取消，输入框与推演期间不触发字母快捷键。详见 [两步地图选城修正](docs/map-command-two-step-flow.md)，旧实现记录保留在 [最初的地图选城验收](docs/map-command-shortcuts-implementation.md)。

世界回合显示真实 AI 尝试次数与共享截止倒计时，默认从世界决策开始共用 180 秒截止、每次请求最多 90 秒。可点击“停止等待并结算”保留已完成计划并继续本地结算，经济与已执行动作不回滚、不自动重跑；关闭指挥面板后地图仍保留控制入口。详见 [等待控制与验收边界](docs/world-ai-wait-control.md)。

地图底部有一条**常驻状态栏**（择势后显示，开场演出期间隐藏）：显示当前势力名、银库（万银）与每回合净银、粮仓（万石）与每回合净粮、行动点 `n/6`，并可直接点击“结束回合”启动世界推演——**不必再打开指挥面板**；状态栏与指挥面板的结束回合共用同一份实现与忙碌判据。行动点用完仍可结束回合。

本轮（2027-01-01）的七项玩法改动——常驻状态栏与结束回合、战斗公式补“守方压力项”、停战/和谈真正生效、模型失败时的规则兜底（默认开启，可用 `LLM_FAILURE_RULE_FALLBACK` 关闭）、全势力中期目标加期限与奖惩、界面修复、回归断言重钉——连同验证数据见 [2027-01-01 迭代记录](docs/iteration-2027-01-01.md)；战斗对照实验的完整方法与表格见 [攻方损耗计入“守方压力”](docs/battle-attacker-pressure.md)。

## 构建

AI 指令批次支持先调兵／征兵再部署；预检不预支兵力，执行时逐条复核实际驻军、费用、路线和行动点。实现边界与历史样本的修复后离线回放见 [批次预检实施与验收](docs/sequential-batch-preflight.md)。

```sh
pnpm build          # 依次构建前后端（pnpm -r run build）
```

## 约定

- 前端通过 Vite 代理把 `/api` 转发到后端 `http://localhost:3001`。
- 后端监听 `3001`，全局前缀 `api`，CORS 默认允许 `http://localhost:5173`（与前端实际端口 5715 不一致，本地需按上文改 `.env`）。
- 前端地图为**纯 PixiJS 8 渲染**（无 Leaflet 依赖；`LeafletMap.vue` 是历史遗留组件名）。
- 原生模块构建放行只保留 `unrs-resolver`（根 `.npmrc`）与 `@nestjs/core`（根 `pnpm-workspace.yaml` 的 `allowBuilds`）；better-sqlite3 等五个零引用依赖已于 2026-08-31 从后端移除。
- `.mimocode/`、`.omo/` 为外部工具产物，已在 `.gitignore` 中排除。
