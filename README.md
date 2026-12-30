# Deer Studio（从分镜到成片）

## Android 客户端下载（内测版）

- **最新安装包直链（v0.2.0-beta.4 · build 20005）**：  
  [点击下载 `DeerStudio-0.2.0-beta.4-release.apk` (4.5 MiB)](https://github.com/oracle9i88/deer-studio/releases/download/v0.2.0-beta.4/DeerStudio-0.2.0-beta.4-release.apk)
- **全部发布版本**：[GitHub Releases](https://github.com/oracle9i88/deer-studio/releases)
- **系统要求**：Android 8.0+（`minSdk 26`），固定包名 `studio.deer.app.beta`，支持从 `beta.1` / `beta.2` / `beta.3` 直接覆盖升级且保留本地工程、自定义智能体与反馈草稿。
- **安装包 SHA-256**：`8ef061f9aae4a69d3dc4ccd9776139b56e058ed0722a848ff2efd340f034d506`
- **当前版本说明**：软件完全免费、单用户、无任何收费模块；默认支持**离线样片体验**（飞行模式可用），同时新增 **MiniMax-H3 `v1.7.0` 实机直连**——在顶部或首页点「连接 H3 算力」，填入自己的 MiniMax-H3 API Key（默认已预填线上 HTTPS 入口），即可在手机端直接生成并播放原生 1080p 有声电影视频（支持 `fast` / `cinema` / `looped` / `ref` 多图锁角色与文生图，并按服务端 `/v1/capabilities` 自动隐藏已下线的 2K/4K 精修项）。

---

## Deer Studio 是免费的

- **软件本身不收费**：没有价格、报价、审批、余额、额度、充值或账号体系，点「生成」就直接提交任务。
- **单用户**：一台设备就是一个工作区，没有租户切换。旧版本里「内测客户 A / B」两个工作区的工程、运行记录、素材和导入的智能体，升级后会合并到同一个工作区（浏览器 IndexedDB v3、BFF SQLite v3 都会自动迁移，原有任务仍可按幂等键找回）。
- **唯一可能花钱的是大模型 token**：在「引擎配置」里自带 Key（BYOK），预置 DeepSeek、Kimi、通义千问、智谱、硅基流动、OpenRouter、OpenAI，也可以填任意 OpenAI 兼容地址。token 在你自己选的服务商那里买。
  - Key 只保存在当前页面内存里，不写入浏览器存储，关闭页面即消失；由浏览器直接发给你填写的地址，不经过 Deer Studio 的 BFF。
  - 服务地址必须是 https（本机 `localhost` / `127.0.0.1` 的模型服务可以用 http），并且不能带用户名密码、`?` 查询参数或 `#` 片段。
  - 当前版本的导演提案仍在本机按规则生成，还没有调用在线模型；这里保存的配置是为接入在线模型准备的。

## 生成流程

1. 点「生成 / 重新生成 / 整批生成」，网页为这次点击生成一个执行意图和幂等键，先在本地写一条「提交中」记录，再直接提交到任务后端。
2. 回执丢失（断网、超时、5xx）时记录转为「待核对」，之后按原幂等键向**同一个**后端实例核对，找到就接上，绝不重复生成；换了后端实例或后端离线时保持待核对，不会被其他后端判定为「未受理」。
3. 同一镜头已有进行中的任务时，第二次点击会被拒绝（`OVERLAPPING_INFLIGHT_JOB`）；同一幂等键换了输入参数会被拒绝（`IDEMPOTENCY_CONFLICT`）。
4. 精修失败时保留原片；单独精修只接受本服务生成过的原片，不会重新生成原片。

## 任务后端

| 后端 | 什么时候用 | 说明 |
| --- | --- | --- |
| 本地演示 | 没有启动 BFF 时 | 浏览器内的离线模拟器，结果是示例样片。 |
| SQLite BFF（离线） | `bun run start:bff` | 白名单 HTTP 接口 + SQLite WAL 持久化，重启后可找回任务；结果仍是示例样片。开发令牌 `deer-local-dev`。 |
| SQLite BFF + 实机 H3 网关 | 设置 `DEER_H3_GATEWAY_URL` | 真实调用 MiniMax-H3 网关生成图片和视频，下载到本机后通过签名链接播放（支持 Range）。 |

实机模式的约束：

- 必须设置自己的 `DEER_BFF_ACCESS_TOKEN`（至少 16 个字符，不能是开发令牌），否则 BFF 拒绝启动；网页在「引擎配置 → BFF 访问令牌」里填写，同样只存内存。
- 启动后先读取网关的 `/v1/capabilities`，读到之前新任务返回 `409 GATEWAY_NOT_READY`；读取失败会退避重试（最长 60 秒一次）。
- 首帧、尾帧、参考图只能来自本服务生成并保存的图片，以 `data:image/png;base64,…` 内联发给网关（单张最大 20 MiB）；其他来源返回 `422 INPUT_IMAGE_UNAVAILABLE`。
- 合片和单独精修暂不走实机网关（返回 `ROUTE_UNAVAILABLE`）。
- 已受理的实机任务写在 SQLite 里：BFF 重启后，已提交的按远端 ID 继续轮询，提交了但没来得及记下远端 ID 的先按幂等键向网关查找，确实没提交过的才提交，不会重复生成。
- 状态轮询遇到网络错误、429、5xx 会退避重试；下载按大小上限流式写盘，超限即失败且不留半截文件。

### BFF 环境变量

| 变量 | 默认值 | 作用 |
| --- | --- | --- |
| `PORT` / `HOST` | `8787` / `127.0.0.1` | 监听地址。 |
| `DEER_BFF_DB_PATH` | `./data/deer-studio-bff.sqlite` | SQLite 数据库文件。 |
| `DEER_ARTIFACT_DIR` | `./data/artifacts` | 实机生成的图片和视频存放目录。 |
| `DEER_BFF_ALLOWED_ORIGINS` | 本机 4178 / 5178 端口 | 允许跨域的网页来源，逗号分隔，不支持 `*`。 |
| `DEER_BFF_ACCESS_TOKEN` | 离线模式为 `deer-local-dev` | BFF 访问令牌；实机或 production 模式必填。 |
| `DEER_BFF_MODE` | `offline-mock` | 设为 `production` 时关闭开发令牌、测试接口和故障演练。 |
| `DEER_BFF_AUTOCOMPLETE_MS` | `850` | 离线模式下示例任务自动完成的延迟。 |
| `DEER_H3_GATEWAY_URL` | 未设置 | 实机 H3 网关地址；设置后强制 production 规则。 |
| `DEER_H3_GATEWAY_KEY` | 未设置 | 实机网关的 Bearer Key，只在 BFF 进程内使用，不写入数据库或日志。 |

## Android 客户试用版（`VITE_DEER_APP_FLAVOR=customer-beta`）

- **客户版与开发版分离**：Android 客户包以离线样片模式启动，不探测 `127.0.0.1` / `/api/health`，飞行模式可用；首屏显示「样片体验 · 离线」，不显示引擎配置、故障演练和调试菜单，内容安全策略只允许连接自身。开发版 Web（`dev-offline`）保留完整的 BFF 联调与自带 Key 能力。
- **本地分镜预览播放器**：[StoryboardPlayerModal.tsx](apps/web/src/components/StoryboardPlayerModal.tsx) 与 [storyboardPlayback.ts](apps/web/src/lib/storyboardPlayback.ts) 按时间线实际 `trimStartSec / trimEndSec` 与叠化转场顺序播放样图，并叠加用户编辑后的分镜描述字幕（改文字只更新描述与剪辑参数，样片画面保持示例）。
- **可落盘、可分享的意见反馈**：[FeedbackModal.tsx](apps/web/src/components/FeedbackModal.tsx) 把草稿与历史记录持久化到 IndexedDB，预览文本包含安装包版本、包名、当前页面与用户描述（不自动附带工程、素材或密钥）；支持本机保存、复制与 Android 系统分享，分享取消时保留草稿。
- **Android 原生体验与工程包**：集成 Capacitor（`@capacitor/app / clipboard / filesystem / share / status-bar`），支持深色状态栏、键盘防遮挡、返回键分层退出以及 `.deer.zip` / `.deer.json` 工程包分享与导入。

完整打包、固定签名与覆盖升级指引见 [docs/ANDROID_BETA_RELEASE.md](docs/ANDROID_BETA_RELEASE.md)。

## 其他约束

- **纯净独立仓库**：不引入任何 Toonflow 或第三方闭源软件源码。
- **内容寻址素材库**：导入的素材按内容哈希存为 `cas_<sha256>`，同一 artifactId 换了字节也不会互相覆盖。
- **多标签安全**：`navigator.locks` 串行化工程写入，导演提案支持语义撤销（只撤销提案本身，保留之后的手动修改）。
- **带版本号的事务化迁移**：SQLite 用 `PRAGMA user_version`（当前 `v3`）在单一事务中升级 `e9dce48`（v0）与 v2 数据库，迁移中途失败整体回滚、下次启动再试；遇到更新版本的数据库直接拒绝打开。

## 快速启动与验证

```bash
# 1. 安装依赖
bun install

# 2. TypeScript 类型检查（core + web + bff）
bun run typecheck

# 3. 全部测试（core + bff + web，含假 H3 网关的实机链路测试）
bun run test

# 4. 启动本地离线 BFF（终端 1，http://127.0.0.1:8787）
bun run start:bff

# 5. 构建并启动 Web 预览（终端 2，http://127.0.0.1:4178，/api 代理到 127.0.0.1:8787）
bun run build && bun run --filter '@deer-studio/web' preview
```

接实机 H3 网关时，把第 4 步换成（令牌和 Key 换成你自己的）：

```bash
DEER_H3_GATEWAY_URL=https://your-h3-gateway.example DEER_H3_GATEWAY_KEY=你的网关Key DEER_BFF_ACCESS_TOKEN=至少16位的私有令牌 bun run start:bff
```

## 开源依赖与素材来源说明

- **核心开源依赖**：React 19 (MIT), React Flow `@xyflow/react` (MIT), Hono (MIT), Zustand (MIT), Immer (MIT), Dexie (Apache-2.0), Zod (MIT), JSZip (MIT/GPLv3 dual), Lucide React (ISC), Tailwind CSS v4 (MIT), Vite (MIT)。
- **本地演示样张**（`apps/web/public/samples/*.jpg`）：源自本机离线保存的自有昇腾 910B1 集群实测静帧（黏土圣诞主题），仅用于离线画布与 A/B 滑块演示。
