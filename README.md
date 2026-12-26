# Deer Studio（从分镜到成片）

> **当前里程碑**：`M1b 离线全链路联调版（Web ⇄ 本地 SQLite WAL 白名单 BFF）`（零生产集群改动、零真实计费请求、100% 独立洁净室仓库）。  
> 显示名暂定 **Deer Studio**（中文备选：**镜次**），显示名与技术包名解耦，待正式商店/商标核准后固化签名包名。

## 架构与 Codex 四轮审计核心约束落地

- **纯净独立仓库**：不引入任何 Toonflow 或第三方闭源软件源码，零充值/账号体系。
- **P0-1 账本绑定与真实断线恢复**：每个订单在本地持久化 `(ledgerEnv, ledgerInstanceId, tenantId, idempotencyKey)`；健康检查返回 BFF 持久化 `ledgerInstanceId` 与 `schemaVersion`；浏览器连接过 BFF 或存在 BFF 订单后，`/api/health` 失败严格进入 `bff-unreachable`（「账本离线」，保留上次带时间戳余额、允许离线编辑），**绝不静默切换回本地演示账本**，更不允许异账本或失联态输出「未受理/未扣费」结论；`POST /api/batches` 真实断连、截断 JSON 或 5xx 均立即关闭旧确认框并转入 `unknown` 待核对，轮询失败自动指数退避并在耗尽后转 `unknown`。
- **P0-2 跨标签预先打开报价重叠拦截**：客户端在提交前重查 IndexedDB 在途/新完成记录，服务端在 `BEGIN IMMEDIATE` 事务中原子校验同镜头在途任务（`OVERLAPPING_INFLIGHT_JOB`）以及单调水位 `batches.rowid > quote_batch_watermark` 后的新执行记录（`QUOTE_SUPERSEDED_BY_NEWER_EXECUTION`）；即使首单刚完成，旧报价也不能自动充当「主动重做」，而完成后显式重新询价的重做正常放行。
- **P0-3 不可变原片元数据锁定定价**：`artifact_owners` 持久化产物 `variant / duration_sec / aspect_ratio / source_node_id`，单独补精修与时间线裁点边界严格读取服务端原片实际时长与画幅（5s 16:9 原片即使草稿改成 8s/4s/9:16 仍恒定按 `7,500 wms = 0.25 支` 询价与结算，缺源信息明确拒绝 `MISSING_SOURCE_METADATA`）。
- **P1-1 带版本号的事务化 SQLite 迁移**：通过 `PRAGMA user_version`（当前 `v2`）与 `PRAGMA foreign_key_check` 在单一事务中原地升级 `e9dce48`（`batch_id → target_id`、`execution_intent_records.op`、旧 `merge_jobs` 标 `legacy=1` 且不编造裁点）及 `48c27c2` 测试库，完整保留历史批次、余额与在途预占；遇到未来版本号直接拒绝打开且不改写文件。
- **P1-2 单次批准统一合片流水线**：点击 `询价合片导出` 经一次 `POST /api/batches` 审批即可在事务内原子写入可追溯的 `merge_jobs` 记录（含同源复用 `clipId`、入出裁点、叠化转场、配乐轨与 `is_offline_sample = 1` 样片标记，并同时登记 `op='batch'` 与 `op='merge'` 幂等索引，服务重启后可按原键找回）。
- **P2 移动端与详情页精修状态统一**：`deriveNodeEnhanceStatus` 统一服务 `MobileMasterView`、`ABComparatorModal` 与 `StoryboardView`，清晰区分「示例样片 / 未开启 / 精修处理中 / 待核对 / 失败 / 已完成」，补精修进行中移动端列表不再残留上次失败提示。
- **前序轮次能力完整保留**：内容寻址不可变素材库（`cas_<tenant>_<sha256>`）、双标签 `navigator.locks` 事务合并与语义撤销、同键异参（5s→8s）`409 IDEMPOTENCY_CONFLICT`、单调账本金额守恒与独占终态约束、`DEER_BFF_MODE=production` 自动禁用示例密钥。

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
