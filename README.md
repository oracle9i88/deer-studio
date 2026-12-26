# Deer Studio（从分镜到成片）

> **当前里程碑**：`M1b 离线全链路联调版（Web ⇄ 本地 SQLite WAL 白名单 BFF）`（零生产集群改动、零真实计费请求、100% 独立洁净室仓库）。  
> 显示名暂定 **Deer Studio**（中文备选：**镜次**），显示名与技术包名解耦，待正式商店/商标核准后固化签名包名。

## 架构与 Codex 三轮审计核心约束落地

- **纯净独立仓库**：不引入任何 Toonflow 或第三方闭源软件源码，零充值/账号体系。
- **Web ⇄ 本地 SQLite BFF 全链路直连**：`apps/web/vite.config.ts` 在 dev (`5178`) 与 preview (`4178`) 均配置同源 `/api` 代理至本地 `apps/bff` (`http://127.0.0.1:8787`)，`apps/web/src/lib/gatewayClient.ts` 启动时自动探测 `/api/health`，连上后全量询价、一次性审批、配额预占、丢回执恢复、单独补精修、合片鉴权均直走真实 `bun:sqlite` WAL 事务库（未起 BFF 时优雅降级到本地 IndexedDB 持久化模拟网关）。
- **防止无意重复生成（Codex 第 3 轮第一批 A/B/C）**：
  - **待核对阻断**：存在 `unknown / submitting / running` 未决任务时，分镜卡、画布卡、整批及重做入口统一阻断另开新单并引导「立即核对找回原单」；混合批次自动跳过未决项并允许无关镜头继续；区分查询失败（保持 `unknown`）、明确未受理与已受理三态；移动端 Toast 改置底部安全区，绝不遮挡顶部核对入口。
  - **真·单独补精修 (`0.25 支`)**：精修失败或未开启精修的镜头，可通过 `enhanceSpecs` 基于现有不可变 `orig` 产物发起独立精修（5s 4K 仅计 `7,500 weightedMs = 0.25 支`，原片 ID 严格不变）；A/B 窗口清晰区分「未开启精修 / 精修中 / 精修失败 / 已完成」四态。
  - **稳定任务 ID 与诚实重做**：本地运行记录按 `(tenant, project, executionIntentId, nodeId)` 确定性去重，重放同一意图不再写入重复记录或变动 `activeRunId`；「全部重做」显式创建全新执行意图并重算完整范围与总价。
- **保护多工程素材与多标签协作（Codex 第 3 轮第二批）**：
  - **内容寻址不可变素材库**：`.deer.zip` 导入按 `cas_<tenant>_<sha256>` 内容寻址存储不可变字节，并在单一 Dexie 读写事务中原子写入 `artifacts` 与 `projects`，不同工程包复用同一外部素材 ID 且内容不同时绝不互相覆盖。
  - **双标签事务合并与语义撤销**：所有工程编辑、拖放、时间线修改与后台结果回写统一经 `navigator.locks` + `BroadcastChannel` 事务化提交；互不冲突的跨标签修改（如标签 1 复用裁段 + 标签 2 挂载配乐）自动合并且版本号单调递增；导演提案撤销按语义反向增量执行，100% 保留后续手工新增裁段与配乐，且版本单调递增不回退。
- **前后端统一冻结摘要与账本守恒（Codex 第 3 轮 BFF 清单）**：
  - `packages/core` 与 `apps/bff` 共用 `computeBatchRequestDigest`（比较冻结的有效输入/产物/操作参数，同键异参如 5s→8s 两端一致返回 `409 IDEMPOTENCY_CONFLICT`，且原单查询不依赖现行价表）。
  - 审批绑定的 `executionIntentId` 严禁被提交参数覆写（不符即 `409 EXECUTION_INTENT_MISMATCH`）；`finalizeReservation` 强制校验原预占金额、租户、任务与费用项完全守恒（偏差 1 单位即整笔回滚）；母带询价严格校验片源时长上下界、双侧叠化余量与精修产物存在性；合片接口持久化完整 `clipId / artifactVariant / trim / transition / audioTrack / executionIntentId` 并支持幂等恢复；`DEER_BFF_MODE=production` 自动禁用示例密钥与 `/advance` 测试接口。

## 快速启动与验证（含 Web ⇄ SQLite BFF 完整联调）

```bash
# 1. 安装依赖
bun install

# 2. 严格 TypeScript 类型检查（core + web + bff）
bun run typecheck

# 3. 运行全量单元测试与 BFF HTTP/SQLite 集成测试（core + bff + web）
bun run test

# 4. 启动本地 SQLite WAL 白名单 BFF（终端 1，默认 http://127.0.0.1:8787）
bun run start:bff

# 5. 构建并启动本地 Web 预览（终端 2，http://127.0.0.1:4178，自动代理 /api -> 127.0.0.1:8787）
bun run build && bun run --filter '@deer-studio/web' preview
# 离线演示 Bearer Token：sk-deer-alpha-demo（客户 A）/ sk-deer-beta-demo（客户 B）
```

## 开源依赖与素材来源说明

- **核心开源依赖**：React 19 (MIT), React Flow `@xyflow/react` (MIT), Hono (MIT), Zustand (MIT), Immer (MIT), Dexie (Apache-2.0), Zod (MIT), JSZip (MIT/GPLv3 dual), Lucide React (ISC), Tailwind CSS v4 (MIT), Vite (MIT)。
- **本地演示样张**（`apps/web/public/samples/*.jpg`）：源自本机离线保存的自有昇腾 910B1 集群实测静帧（黏土圣诞主题），仅用于离线画布与 A/B 滑块演示。
