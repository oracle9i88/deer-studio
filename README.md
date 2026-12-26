# Deer Studio（从分镜到成片）

> **当前里程碑**：`M1a` 本地原型与核心状态机验证版（零生产集群改动、零真实计费请求、100% 独立洁净室仓库）。  
> 显示名暂定 **Deer Studio**（中文备选：**镜次**），显示名与技术包名解耦，待正式商店/商标核准后固化签名包名。

## 架构与 Codex 两轮审计核心约束落地

- **纯净独立仓库**：不引入任何 Toonflow 或第三方闭源软件源码，零充值/账号体系。
- **整数加权毫秒账本 (`weightedMs`)**：`packages/core/src/pricing.ts` 与 `mockGateway.ts` 严格以整数加权毫秒（`30,000 weightedMs = 1 支`）记账，消除浮点与毫支舍入漂移（6 × 5s fast = `30,000` 精确 1.00 支），仅在最终界面展示时换算。
- **互斥终态账本约束**：每个独立费用预占（`reservationId`）只允许一次终态迁移（`settled` XOR `released`），并提供 `bun:sqlite` 部分唯一索引单测验证。
- **服务端路由报价与一次性审批锁**：`fast`/`cinema` 接入首尾帧或源音频自动解析为 `omni` 并明确提示改价原因；未开放 `ref` 能力前硬拦截「主体参考 + 首尾帧」混传；所有付费执行强制绑定有效 `quoteToken` 与一次性 `approvalId`，修改上游输入、改价、换人或过期均自动失效。
- **断网回执丢失与原单核对 (`unknown`)**：模拟网关已受理但客户端丢回执时，任务进入 `unknown（正在核对）` 而非“未扣费”；通过白名单核对接口 `resolveByIdempotency` 即使在报价过期后仍能找回原批次与 `upstreamId`，绝不重复预占。
- **同构双视图（手机优先）**：桌面端「分镜流 / 无限画布（React Flow 懒加载）」双视图 + 导演/检查器/账本侧栏；手机端（`< 768px`）自动切为 4 Tab 拇指友好导演工作台。
- **Web 密钥仅存内存 & 租户隔离**：切号/退出即清内存密钥、中止在途任务并切换独立 IndexedDB 工程索引。
- **便携工程导入导出**：支持 `.deer.json` 与 `.deer.zip`（自动剔除密钥/令牌/待办意图、保留同素材多次入剪裁点、SHA-256 与路径穿越校验）。

## 快速启动与验证

```bash
# 1. 安装依赖
bun install

# 2. 严格 TypeScript 类型检查（core + web）
bun run typecheck

# 3. 运行核心状态机、报价、审批、账本与导入导出单元测试
bun test packages/core/test

# 4. 启动本地开发预览（http://127.0.0.1:5178）
bun run dev

# 5. 生产构建（输出 apps/web/dist）
bun run build
```

## 开源依赖与素材来源说明

- **核心开源依赖**：React 19 (MIT), React Flow `@xyflow/react` (MIT), Zustand (MIT), Immer (MIT), Dexie (Apache-2.0), Zod (MIT), JSZip (MIT/GPLv3 dual), Lucide React (ISC), Tailwind CSS v4 (MIT), Vite (MIT)。
- **M1a 本地演示样张**（`apps/web/public/samples/*.jpg`）：源自本机离线保存的自有昇腾 910B1 集群实测静帧（黏土圣诞主题），仅用于 M1a 本地画布与 A/B 滑块演示。
