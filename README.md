# Deer Studio（从分镜到成片）

## Android 客户端下载（内测版）

- **最新安装包直链（v0.2.0-beta.3 · build 20004）**：  
  [点击下载 `DeerStudio-0.2.0-beta.3-release.apk` (4.5 MiB)](https://github.com/oracle9i88/deer-studio/releases/download/v0.2.0-beta.3/DeerStudio-0.2.0-beta.3-release.apk)
- **全部发布版本**：[GitHub Releases](https://github.com/oracle9i88/deer-studio/releases)
- **系统要求**：Android 8.0+（`minSdk 26`），固定包名 `studio.deer.app.beta`，支持从 `beta.1` / `beta.2` 直接覆盖升级且保留本地工程、自定义智能体与反馈草稿。
- **安装包 SHA-256**：`5cac84de31af6e6284217517dc89df8b43fbd3d28f63624bfef7adfd48f65488`
- **当前版本说明**：本版为**离线样片体验版**（零扣费、无需账号或充值、飞行模式可用），新增移动端**「首页直达」工作台**与**「超级智能体」板块**（内置 6 个垂类导演智能体 + 支持从外部渠道粘贴 JSON / Markdown / 提示词或选择文件一键导入与分享）；下一阶段将接入真实云端视频生成算力。

---

> **当前里程碑**：`M2 Android 客户试用版（0.2.0-beta.3 / build 20004）` + `M1b 离线全链路联调版（Web ⇄ 本地 SQLite WAL 白名单 BFF）`（零生产集群改动、零真实计费请求、100% 独立洁净室仓库）。  
> 显示名暂定 **Deer Studio**（中文备选：**镜次**），Android 内测固定包名 `studio.deer.app.beta`（`androidScheme: "https"`, `hostname: "localhost"` 永久固定，确保覆盖安装升级不丢本地工程、已导入智能体与反馈草稿）。

## M2 Android 客户试用版特性（`VITE_DEER_APP_FLAVOR=customer-beta`）

- **客户版与开发版严格分离**：Android 客户包默认以离线样片模式启动，零 `127.0.0.1` / `/api/health` 探测，飞行模式开箱即用；首屏常显「样片体验 · 不扣费」，彻底隐藏虚拟余额、租户切换、密钥输入、故障注入、账本及调试演练菜单；开发版 Web（`dev-offline`）继续保留完整 BFF / 账本测试能力。
- **改镜头即见效的本地分镜预览播放器**：[StoryboardPlayerModal.tsx](apps/web/src/components/StoryboardPlayerModal.tsx) 与 [storyboardPlayback.ts](apps/web/src/lib/storyboardPlayback.ts) 按时间线实际 `trimStartSec / trimEndSec` 与叠化转场（`xfade`）顺序播放样图，并实时叠加用户编辑后的分镜描述字幕（明确告知改文字仅更新描述与剪辑参数，样片画面保持示例，不扣费）。
- **真·落盘与可分享的客户意见反馈**：[FeedbackModal.tsx](apps/web/src/components/FeedbackModal.tsx) 实时持久化草稿与历史记录到 IndexedDB，预览文本包含准确安装包版本（`0.2.0-beta.2 / build 20003`）、包名、当前页面与用户描述（严禁自动附带工程、素材或密钥）；支持本机保存、剪贴板复制与 Android 原生系统分享，分享取消或无目标应用时保留草稿，绝不误报已送达。
- **Android 原生体验与可续编工程包**：集成 Capacitor 9（`@capacitor/app / clipboard / filesystem / share / status-bar`），支持深色状态栏（`overlaysWebView: false`）、`adjustResize` 键盘防遮挡、返回键分层退出（弹窗 → 参数抽屉 → 分镜页 → 双击退出）以及 `.deer.zip` / `.deer.json` 原生文件分享与导入（明确区分保存工程包与未来成片视频导出）。

完整打包、固定签名与覆盖升级指引见 [docs/ANDROID_BETA_RELEASE.md](docs/ANDROID_BETA_RELEASE.md)。

## 架构与 Codex 五轮审计核心约束落地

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
