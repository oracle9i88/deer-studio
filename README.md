# Deer Studio（从分镜到成片）

> **当前里程碑**：`M1a P0 全量修复 + M1b 离线白名单 BFF 联调版`（零生产集群改动、零真实计费请求、100% 独立洁净室仓库）。  
> 显示名暂定 **Deer Studio**（中文备选：**镜次**），显示名与技术包名解耦，待正式商店/商标核准后固化签名包名。

## 架构与 Codex 三轮审计核心约束落地

- **纯净独立仓库**：不引入任何 Toonflow 或第三方闭源软件源码，零充值/账号体系。
- **持久化模拟网关与真正刷新恢复（P0 #1）**：`apps/web/src/lib/persistentGateway.ts` 基于 IndexedDB (`deer_studio_local_v2`) + `navigator.locks` + `BroadcastChannel` 持久化受理批次、预占余额、账本与服务端完成调度，刷新页面后丢回执余额严格保持预占态，点击「核对恢复原单」只读查询并复用同一落盘通道回填节点结果。
- **同步重入互斥 + 跨标签页意图去重（P0 #2）**：审批确认按钮同步加锁，跨标签页共享持久化 `executionIntentId`，同一意图并发/连点只落 1 批 1 笔预占；如需对未改动节点主动重生成，提供显式「主动再生成（创建全新执行意图）」入口。
- **会话纪元清空与严格租户隔离（P0 #3）**：切号/退出递增 `sessionEpoch`、卸载重置引擎配置窗表单草稿、清空内存密钥并撤销全部 `ObjectURL`，确保上一租户的表单输入与预览绝不残留。
- **跨工程隔离与独立撤销栈（P0 #4）**：在途回调严格按 `(tenantId, projectId)` 定向写回目标工程且校验 `inputDigest` 与新旧时间戳；「新建空白工程」与「复制圣诞示例」严格分离并生成唯一节点 ID；提案应用严格校验 `baseRevision`，撤销栈按工程隔离。
- **全离线 `.deer.zip` 素材闭环与严格 Schema（P0 #5）**：导入 `.deer.zip` 时原子落盘全部素材至 IndexedDB `artifacts` 并绑定 `asset://` URI，离线预览与离线二次导出 100% 保留原始字节与 SHA-256；`packages/core/src/exportImport.ts` 去除全部 `z.any()` 并校验边/时间线引用完整性。
- **母带精修实际比例推导与成片时长计费（P0 #6）**：`evaluateMasterQuote` 拦截空时间线、推导所有源片段实际画幅比并逐一校验 `verifiedRatios`（竖屏 `9:16` 4K 严格拦截），按扣减转场后的实际成片时长计费（如 3×5s - 2×0.5s = 14s = 0.70 支）。
- **M1b 离线白名单 BFF + SQLite WAL 事务账本 (`apps/bff`)**：
  - 仅开放显式白名单路由（`GET /api/health`, `/api/capabilities`, `/api/usage`, `/api/ledger`；`POST /api/quote`, `/api/approvals`, `/api/batches`, `/api/jobs/resolve`, `/api/merge/jobs`, `/api/providers/verify`；`GET /api/batches/:batchId`），其余路径统一 `404 ROUTE_NOT_WHITELISTED`，严禁通配代理。
  - `bun:sqlite` WAL 模式 + `BEGIN IMMEDIATE` 单事务提交 + 部分唯一索引 `one_outcome_per_reservation`（强制每个 `reservation_id` 只能 `settled` XOR `released`），以及 `artifact_owners` 逐素材归属校验（跨租户与不存在返回完全一致的 `404 MEDIA_UNAVAILABLE`）。
- **整数加权毫秒账本 (`weightedMs`)**：`30,000 weightedMs = 1 支`，消除浮点与毫支舍入漂移（6 × 5s fast = `30,000` 精确 1.00 支）。

## 快速启动与验证

```bash
# 1. 安装依赖
bun install

# 2. 严格 TypeScript 类型检查（core + web + bff）
bun run typecheck

# 3. 运行全量单元测试与 BFF HTTP/SQLite 集成测试（core + bff）
bun run test

# 4. 启动本地前端预览（默认开发 http://127.0.0.1:5178，构建后 preview http://127.0.0.1:4178）
bun run dev
# 或构建并预览：
bun run build && bun run --filter '@deer-studio/web' preview

# 5. 启动 M1b 离线白名单 BFF（默认 http://127.0.0.1:8787，SQLite WAL 本地落盘）
bun run dev:bff
# 离线演示 Bearer Token：sk-deer-alpha-demo（客户 A）/ sk-deer-beta-demo（客户 B）
```

## 开源依赖与素材来源说明

- **核心开源依赖**：React 19 (MIT), React Flow `@xyflow/react` (MIT), Hono (MIT), Zustand (MIT), Immer (MIT), Dexie (Apache-2.0), Zod (MIT), JSZip (MIT/GPLv3 dual), Lucide React (ISC), Tailwind CSS v4 (MIT), Vite (MIT)。
- **M1a 本地演示样张**（`apps/web/public/samples/*.jpg`）：源自本机离线保存的自有昇腾 910B1 集群实测静帧（黏土圣诞主题），仅用于本地画布与 A/B 滑块演示。
