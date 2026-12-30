import { z } from "zod";
import type { PlanCanvasPayload } from "./director";
import type { AspectRatio, CanvasGraph, EnhanceMode, VideoTier } from "./schema";

export const AGENT_CATEGORIES = [
  "storyboard",
  "character",
  "mv",
  "commercial",
  "camera",
  "polish",
  "custom",
] as const;

export type AgentCategory = (typeof AGENT_CATEGORIES)[number];

export const AGENT_CATEGORY_LABELS: Record<AgentCategory, string> = {
  storyboard: "短剧与分镜",
  character: "角色定妆",
  mv: "音乐 MV",
  commercial: "电商展示",
  camera: "镜头与运镜",
  polish: "画质与防糊",
  custom: "外部导入",
};

export const AGENT_WORKFLOW_RECIPES = [
  "drama_character_sheet",
  "mv_grid_rhythm",
  "product_showcase",
  "camera_antiblur",
  "multi_shot_outline",
  "single_shot_keyframe",
] as const;

export type AgentWorkflowRecipe = (typeof AGENT_WORKFLOW_RECIPES)[number];

export const AGENT_RECIPE_LABELS: Record<AgentWorkflowRecipe, string> = {
  drama_character_sheet: "三视图定妆 + 首帧视频",
  mv_grid_rhythm: "机位预设 + 2×2 宫格 + 卡点镜头",
  product_showcase: "棚拍机位 + 主体首帧 + 精修展示镜",
  camera_antiblur: "稳拍防糊机位 + 慢推微动镜头",
  multi_shot_outline: "三镜起承转合连贯骨架",
  single_shot_keyframe: "极速单镜（关键帧 + 视频）",
};

const ASPECT_RATIOS = ["16:9", "9:16", "1:1", "4:3", "3:4", "21:9"] as const;
const VIDEO_TIERS = ["fast", "cinema", "looped", "ref", "omni"] as const;
const ENHANCE_MODES = ["none", "1080p_master", "2k", "4k"] as const;

export const agentDefaultsSchema = z
  .object({
    ratio: z.enum(ASPECT_RATIOS).default("16:9"),
    seconds: z.number().int().min(4).max(15).default(5),
    tier: z.enum(VIDEO_TIERS).default("cinema"),
    enhanceMode: z.enum(ENHANCE_MODES).default("none"),
    antiBlur: z.boolean().default(true),
  })
  .strict();

export type AgentDefaults = z.infer<typeof agentDefaultsSchema>;

/**
 * Strictly declarative Agent Pack schema.
 * Security invariant: ZERO executable scripts, ZERO network endpoints/webhooks,
 * ZERO embedded credentials; every canvas change still passes Zod `plan_canvas` validation
 * and explicit user confirmation.
 */
export const agentPackSchema = z
  .object({
    schemaVersion: z.literal(1),
    id: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]{1,47}$/, "智能体 ID 须为 2-48 位字母/数字/下划线/短横线"),
    name: z.string().trim().min(1, "智能体名称不能为空").max(32),
    tagline: z.string().trim().min(1).max(72),
    category: z.enum(AGENT_CATEGORIES),
    badge: z.string().trim().min(1).max(12),
    description: z.string().trim().min(1).max(400),
    systemPrompt: z.string().trim().min(1, "角色设定 Prompt 不能为空").max(3000),
    inputPlaceholder: z.string().trim().min(1).max(120),
    quickStarters: z.array(z.string().trim().min(1).max(160)).min(1).max(4),
    workflowRecipe: z.enum(AGENT_WORKFLOW_RECIPES),
    defaults: agentDefaultsSchema,
    author: z.string().trim().min(1).max(48).optional(),
    sourceChannel: z.enum(["builtin", "file", "paste", "markdown", "custom"]).default("custom"),
    createdAt: z.number().int().nonnegative(),
    updatedAt: z.number().int().nonnegative(),
  })
  .strict();

export type AgentPack = z.infer<typeof agentPackSchema>;

export const BUILTIN_AGENT_IDS = new Set([
  "drama-director",
  "story-beat-planner",
  "mv-rhythm-director",
  "product-commercial",
  "antiblur-camera-coach",
  "character-turnaround",
]);

const BUILTIN_EPOCH = 1_766_800_000_000;

export const BUILTIN_AGENT_PACKS: readonly AgentPack[] = [
  {
    schemaVersion: 1,
    id: "drama-director",
    name: "短剧分镜导演",
    tagline: "先锁单角色三视图，再接 9:16 首帧防串脸",
    category: "storyboard",
    badge: "短剧",
    description:
      "专为竖屏短剧、漫剧与情绪反转片段设计：先生成角色正/侧/背三视图设定板，再精准接线到首镜关键帧与视频段，保证多镜头人物不换脸。",
    systemPrompt:
      "你是一位资深竖屏短剧导演与分镜师。拿到剧本梗概后，优先锁定单角色外观（发型、服装、光色），输出角色三视图设定板与 9:16 竖屏首帧构图，强调景别切换、表演情绪与连贯视线方向。",
    inputPlaceholder: "输入主角人设与第一场冲突，例如：雨夜古巷，红衣女剑客回头拔剑…",
    quickStarters: [
      "古风短剧：雨夜客栈，冷面女剑客推门回头特写",
      "都市反转：写字楼电梯停电，男女主对视一秒定格",
      "悬疑漫剧：霓虹天台，穿风衣侦探翻开旧照片",
    ],
    workflowRecipe: "drama_character_sheet",
    defaults: {
      ratio: "9:16",
      seconds: 5,
      tier: "omni",
      enhanceMode: "none",
      antiBlur: true,
    },
    author: "Deer Studio 官方",
    sourceChannel: "builtin",
    createdAt: BUILTIN_EPOCH,
    updatedAt: BUILTIN_EPOCH,
  },
  {
    schemaVersion: 1,
    id: "story-beat-planner",
    name: "三镜故事扩写师",
    tagline: "一句话拆出「开场 / 推进 / 留白」三联镜头",
    category: "storyboard",
    badge: "故事",
    description:
      "输入一句创意灵感，一次性铺好 3 个连续镜头（开场定调、情绪推进、结尾定格）并自动连入成片母带，适合快速把想法变成可预览短片骨架。",
    systemPrompt:
      "你是一位擅长 15 秒微电影节奏的编剧兼分镜导演。将用户的一句话拆解为起、承、合三段 5 秒镜头：第 1 镜建构环境与光线，第 2 镜推近主体动作与情绪，第 3 镜给出记忆点与结尾留白。",
    inputPlaceholder: "输入一句故事创意，例如：雪夜老电车驶过亮灯的港口小镇…",
    quickStarters: [
      "秋日山间茶室，一只橘猫跃上窗台看云海翻涌",
      "赛博雨夜面馆，机械手厨师拉出一碗热气腾腾的汤面",
      "清晨海边灯塔，少年放飞一只发光的纸飞机",
    ],
    workflowRecipe: "multi_shot_outline",
    defaults: {
      ratio: "16:9",
      seconds: 5,
      tier: "cinema",
      enhanceMode: "none",
      antiBlur: true,
    },
    author: "Deer Studio 官方",
    sourceChannel: "builtin",
    createdAt: BUILTIN_EPOCH,
    updatedAt: BUILTIN_EPOCH,
  },
  {
    schemaVersion: 1,
    id: "mv-rhythm-director",
    name: "音乐 MV 卡点导演",
    tagline: "电影机位 + 2×2 风格宫格 + 5 秒节奏镜头",
    category: "mv",
    badge: "MV",
    description:
      "针对音乐短视频与氛围混剪：先建构霓虹/胶片机位与 2×2 四格风格锁图，确定统一光色后再拆成 5 秒卡点分镜。",
    systemPrompt:
      "你是一位视觉系音乐 MV 导演。强调色彩母题、镜头光斑、节奏切换点与舞台/街头质感，先产出 2×2 风格宫格锁定主视觉，再延展节奏镜头。",
    inputPlaceholder: "输入曲风与视觉意象，例如：复古合成器波，雨夜霓虹天桥跟拍…",
    quickStarters: [
      "赛博雨夜电子乐 MV，霓虹反光街道 5 秒卡点",
      "民谣木吉他 MV，夕阳麦田逆光胶片慢摇",
      "国风戏腔 MV，红绸水墨舞台剪影切换",
    ],
    workflowRecipe: "mv_grid_rhythm",
    defaults: {
      ratio: "16:9",
      seconds: 5,
      tier: "cinema",
      enhanceMode: "none",
      antiBlur: true,
    },
    author: "Deer Studio 官方",
    sourceChannel: "builtin",
    createdAt: BUILTIN_EPOCH,
    updatedAt: BUILTIN_EPOCH,
  },
  {
    schemaVersion: 1,
    id: "product-commercial",
    name: "电商与品牌展示导演",
    tagline: "棚拍微距机位 + 产品首帧 + 精修展示镜",
    category: "commercial",
    badge: "电商",
    description:
      "面向新品展示、美妆护肤、数码潮玩与竖屏带货视频：锁定棚拍质感、高光轮廓与平稳推轨运镜，默认开启母带精修标记。",
    systemPrompt:
      "你是一位商业广告导演。突出产品材质反射、边缘高光、干净背景层次与平稳微距推拉，避免主体变形和文字闪烁，保持高级棚拍商业质感。",
    inputPlaceholder: "输入产品名称与卖点材质，例如：磨砂琥珀香水瓶，水滴滑落特写…",
    quickStarters: [
      "琥珀玻璃香水瓶立于黑曜石水面，一束暖金光缓慢扫过",
      "极简钛金属蓝牙耳机旋转开盒，冷白棚拍微距质感",
      "手冲精品咖啡慢动作注水，暖色蒸汽与焦糖光泽特写",
    ],
    workflowRecipe: "product_showcase",
    defaults: {
      ratio: "9:16",
      seconds: 5,
      tier: "cinema",
      enhanceMode: "4k",
      antiBlur: true,
    },
    author: "Deer Studio 官方",
    sourceChannel: "builtin",
    createdAt: BUILTIN_EPOCH,
    updatedAt: BUILTIN_EPOCH,
  },
  {
    schemaVersion: 1,
    id: "antiblur-camera-coach",
    name: "运镜防糊提示词顾问",
    tagline: "收敛高速位移，拆成清晰稳拍与微动构图",
    category: "polish",
    badge: "防糊",
    description:
      "专治飞鸟、奔跑、打斗等高速动作容易出现的动态模糊：自动挂载防糊稳拍机位，把剧烈横移改写为慢速跟拍、高快门定格与清晰焦点控制。",
    systemPrompt:
      "你是一位擅长 AI 视频画质调优的摄影指导。遇到高速移动主体时，主动把剧烈甩镜与穿帧改写为稳定跟踪镜头、高快门清晰羽翼/衣褶细节、浅景深清晰对焦与克制的微距推轨，最大限度避免运动拖影和糊脸。",
    inputPlaceholder: "粘贴容易拍糊的镜头描述，例如：白鸽掠过森林阳光快速振翅飞翔…",
    quickStarters: [
      "翠鸟悬停在水面上方振翅，高速快门清晰羽毛与水珠特写",
      "舞者长袖旋转定格，稳态滑轨慢推保持面部锐利清晰",
      "雪地奔跑的小鹿侧身平稳跟拍，清晰毛发与飞雪颗粒",
    ],
    workflowRecipe: "camera_antiblur",
    defaults: {
      ratio: "16:9",
      seconds: 5,
      tier: "cinema",
      enhanceMode: "1080p_master",
      antiBlur: true,
    },
    author: "Deer Studio 官方",
    sourceChannel: "builtin",
    createdAt: BUILTIN_EPOCH,
    updatedAt: BUILTIN_EPOCH,
  },
  {
    schemaVersion: 1,
    id: "character-turnaround",
    name: "角色三视图定妆师",
    tagline: "统一造型、配色与材质，跨镜头不走样",
    category: "character",
    badge: "定妆",
    description:
      "适合黏土、国漫、写实 IP 角色开拍前定妆：输出中性棚拍三视图设定板与标准半身特写首帧，供后续整季分镜复用。",
    systemPrompt:
      "你是一位动画与影视角色概念设计师。严格统一角色头身比、五官标志、服饰纹样与材质质感，生成干净的正面/侧面/背面三视图设定板，并输出可直接作为首帧的定妆特写。",
    inputPlaceholder: "描述角色外观特征与画风，例如：手作羊毛毡小鹿邮差，墨绿披风…",
    quickStarters: [
      "手作黏土微缩风格，戴红围巾的小鹿邮差，三视图定妆",
      "国风写实少女乐师，青瓷色云肩与银发簪，棚拍三视图",
      "软萌潮玩宇航员小熊，磨砂哑光宇航服三视图设定",
    ],
    workflowRecipe: "drama_character_sheet",
    defaults: {
      ratio: "16:9",
      seconds: 5,
      tier: "omni",
      enhanceMode: "none",
      antiBlur: true,
    },
    author: "Deer Studio 官方",
    sourceChannel: "builtin",
    createdAt: BUILTIN_EPOCH,
    updatedAt: BUILTIN_EPOCH,
  },
];

export const SAMPLE_EXTERNAL_AGENT_MARKDOWN = `---
name: 电影感雨夜氛围导演
tagline: 暗调霓虹反射 + 缓推长镜头 + 情绪留白
category: camera
badge: 氛围
ratio: 16:9
seconds: 5
recipe: camera_antiblur
author: 社区分享示例
---

你是一位擅长王家卫与赛博暗房光影的电影摄影指导。
每场镜头优先交代潮湿地面反光、暖冷色温对比与克制的慢速推进，让主体在画面三分线处自然呼吸，避免大幅度甩镜导致拖影。

## 快捷示例
- 雨夜便利店玻璃窗外，撑透明伞的女孩回头看向暖黄灯光
- 凌晨高架桥下，老式绿色出租车缓缓穿过水洼反光`;

const FORBIDDEN_SECRET_KEY_RE =
  /(^|[_-])(api[_-]?key|secret|token|password|passwd|authorization|auth[_-]?(token|key|header|secret)|bearer|cookie|credential|webhook|endpoint|base[_-]?url|script|eval|exec|command)($|[_-])/i;

const DANGEROUS_HTML_RE = /<\s*script\b[^>]*>[\s\S]*?<\s*\/\s*script\s*>/gi;

function sanitizeText(raw: string, maxLen: number): string {
  return raw
    .replace(DANGEROUS_HTML_RE, "")
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "")
    .trim()
    .slice(0, maxLen);
}

function slugifyId(seed: string, now: number): string {
  const ascii = seed
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 28);
  const tail = (now % 1_000_000).toString(36);
  const base = ascii.length >= 2 ? `ext_${ascii}` : `ext_agent_${tail}`;
  const safe = BUILTIN_AGENT_IDS.has(base) ? `ext_${base}_${tail}` : base;
  return safe.slice(0, 48);
}

function inferRecipeAndCategory(text: string): {
  category: AgentCategory;
  workflowRecipe: AgentWorkflowRecipe;
  badge: string;
  ratio: AspectRatio;
} {
  const lower = text.toLowerCase();
  if (lower.includes("防糊") || lower.includes("模糊") || lower.includes("稳拍") || lower.includes("快门") || lower.includes("运镜")) {
    return { category: "polish", workflowRecipe: "camera_antiblur", badge: "防糊", ratio: "16:9" };
  }
  if (lower.includes("mv") || lower.includes("音乐") || lower.includes("卡点") || lower.includes("宫格")) {
    return { category: "mv", workflowRecipe: "mv_grid_rhythm", badge: "MV", ratio: "16:9" };
  }
  if (lower.includes("电商") || lower.includes("带货") || lower.includes("产品") || lower.includes("商品") || lower.includes("品牌")) {
    return { category: "commercial", workflowRecipe: "product_showcase", badge: "电商", ratio: "9:16" };
  }
  if (lower.includes("三视图") || lower.includes("定妆") || lower.includes("角色")) {
    return { category: "character", workflowRecipe: "drama_character_sheet", badge: "角色", ratio: "16:9" };
  }
  if (lower.includes("短剧") || lower.includes("漫剧") || lower.includes("竖屏")) {
    return { category: "storyboard", workflowRecipe: "drama_character_sheet", badge: "短剧", ratio: "9:16" };
  }
  if (lower.includes("三镜") || lower.includes("大纲") || lower.includes("起承转合") || lower.includes("多镜")) {
    return { category: "storyboard", workflowRecipe: "multi_shot_outline", badge: "分镜", ratio: "16:9" };
  }
  return { category: "custom", workflowRecipe: "single_shot_keyframe", badge: "导入", ratio: "16:9" };
}

function coerceAspectRatio(val: unknown, fallback: AspectRatio): AspectRatio {
  if (typeof val === "string" && (ASPECT_RATIOS as readonly string[]).includes(val.trim())) {
    return val.trim() as AspectRatio;
  }
  return fallback;
}

function coerceCategory(val: unknown, fallback: AgentCategory): AgentCategory {
  if (typeof val === "string" && (AGENT_CATEGORIES as readonly string[]).includes(val.trim())) {
    return val.trim() as AgentCategory;
  }
  return fallback;
}

function coerceRecipe(val: unknown, fallback: AgentWorkflowRecipe): AgentWorkflowRecipe {
  if (typeof val === "string" && (AGENT_WORKFLOW_RECIPES as readonly string[]).includes(val.trim())) {
    return val.trim() as AgentWorkflowRecipe;
  }
  return fallback;
}

function coerceTier(val: unknown, fallback: VideoTier): VideoTier {
  if (typeof val === "string" && (VIDEO_TIERS as readonly string[]).includes(val.trim())) {
    return val.trim() as VideoTier;
  }
  return fallback;
}

function coerceEnhance(val: unknown, fallback: EnhanceMode): EnhanceMode {
  if (typeof val === "string" && (ENHANCE_MODES as readonly string[]).includes(val.trim())) {
    return val.trim() as EnhanceMode;
  }
  return fallback;
}

function coerceSeconds(val: unknown, fallback: number): number {
  const n = typeof val === "number" ? val : typeof val === "string" ? Number.parseInt(val, 10) : NaN;
  if (Number.isFinite(n)) {
    return Math.max(4, Math.min(15, Math.round(n)));
  }
  return fallback;
}

export interface AgentImportResult {
  ok: boolean;
  agents: AgentPack[];
  detectedFormat: "deer-json" | "generic-json" | "markdown" | "plain-text" | "unknown";
  warnings: string[];
  error?: string;
}

function normalizeJsonCandidate(
  obj: Record<string, unknown>,
  now: number,
  sourceChannel: "file" | "paste",
  warnings: string[],
): AgentPack | null {
  // Strip any secret/executable/network fields and warn transparently
  const strippedKeys: string[] = [];
  for (const k of Object.keys(obj)) {
    if (FORBIDDEN_SECRET_KEY_RE.test(k)) {
      strippedKeys.push(k);
    }
  }
  if (strippedKeys.length > 0) {
    warnings.push(`已自动忽略外部配置中的敏感/非声明式字段：${strippedKeys.join(", ")}`);
  }

  // First try exact native schema (if not colliding with built-in ID)
  if (obj.schemaVersion === 1 && strippedKeys.length === 0) {
    const rawCopy = { ...obj };
    if (typeof rawCopy.id === "string" && BUILTIN_AGENT_IDS.has(rawCopy.id)) {
      rawCopy.id = slugifyId(rawCopy.id, now);
      warnings.push("导入 ID 与内置智能体重名，已自动生成独立自定义 ID。");
    }
    rawCopy.sourceChannel = sourceChannel;
    if (typeof rawCopy.createdAt !== "number") rawCopy.createdAt = now;
    rawCopy.updatedAt = now;
    const strict = agentPackSchema.safeParse(rawCopy);
    if (strict.success) return strict.data;
  }

  // Generic third-party GPTs / Coze / Dify / prompt-card mapping
  const rawName =
    (typeof obj.name === "string" && obj.name) ||
    (typeof obj.title === "string" && obj.title) ||
    (typeof obj.agentName === "string" && obj.agentName) ||
    (typeof obj.bot_name === "string" && obj.bot_name) ||
    "";
  const rawPrompt =
    (typeof obj.systemPrompt === "string" && obj.systemPrompt) ||
    (typeof obj.system_prompt === "string" && obj.system_prompt) ||
    (typeof obj.instructions === "string" && obj.instructions) ||
    (typeof obj.prompt === "string" && obj.prompt) ||
    (typeof obj.persona === "string" && obj.persona) ||
    (typeof obj.content === "string" && obj.content) ||
    "";

  const cleanPrompt = sanitizeText(rawPrompt, 3000);
  const cleanName = sanitizeText(rawName || cleanPrompt.split(/[。\n,，]/)[0] || "外部导入智能体", 32);
  if (!cleanPrompt && !cleanName) return null;

  const effectivePrompt = cleanPrompt || `你是一位名为「${cleanName}」的影视分镜与视频创作智能体，请按电影级镜头语言规划画面构图与运镜。`;
  const inferred = inferRecipeAndCategory(`${cleanName} ${effectivePrompt}`);

  const rawDesc =
    (typeof obj.description === "string" && obj.description) ||
    (typeof obj.summary === "string" && obj.summary) ||
    (typeof obj.intro === "string" && obj.intro) ||
    effectivePrompt.slice(0, 120);
  const cleanDesc = sanitizeText(rawDesc, 400) || cleanName;

  const rawTagline =
    (typeof obj.tagline === "string" && obj.tagline) ||
    (typeof obj.subtitle === "string" && obj.subtitle) ||
    cleanDesc.slice(0, 48);

  const rawStarters =
    obj.quickStarters ?? obj.starter_prompts ?? obj.conversation_starters ?? obj.examples ?? obj.starters;
  const starters = Array.isArray(rawStarters)
    ? rawStarters
        .filter((x): x is string => typeof x === "string")
        .map((s) => sanitizeText(s, 160))
        .filter(Boolean)
        .slice(0, 4)
    : [];

  const nestedDefaults =
    obj.defaults && typeof obj.defaults === "object" && !Array.isArray(obj.defaults)
      ? (obj.defaults as Record<string, unknown>)
      : {};

  const ratio = coerceAspectRatio(
    nestedDefaults.ratio ?? obj.ratio ?? obj.aspect_ratio ?? obj.aspectRatio,
    inferred.ratio,
  );
  const seconds = coerceSeconds(nestedDefaults.seconds ?? obj.seconds ?? obj.duration, 5);
  const tier = coerceTier(nestedDefaults.tier ?? obj.tier, "cinema");
  const enhanceMode = coerceEnhance(nestedDefaults.enhanceMode ?? obj.enhanceMode, "none");
  const antiBlur =
    typeof nestedDefaults.antiBlur === "boolean"
      ? nestedDefaults.antiBlur
      : typeof obj.antiBlur === "boolean"
        ? obj.antiBlur
        : true;

  const rawId = typeof obj.id === "string" ? obj.id : cleanName;
  const safeId =
    /^[a-zA-Z0-9][a-zA-Z0-9_-]{1,47}$/.test(rawId) && !BUILTIN_AGENT_IDS.has(rawId)
      ? rawId
      : slugifyId(rawId, now);

  const candidate: AgentPack = {
    schemaVersion: 1,
    id: safeId,
    name: cleanName,
    tagline: sanitizeText(rawTagline, 72) || "外部渠道导入的自定义分镜智能体",
    category: coerceCategory(obj.category, inferred.category),
    badge: sanitizeText(typeof obj.badge === "string" ? obj.badge : inferred.badge, 12) || "导入",
    description: cleanDesc,
    systemPrompt: effectivePrompt,
    inputPlaceholder:
      sanitizeText(
        typeof obj.inputPlaceholder === "string"
          ? obj.inputPlaceholder
          : `向「${cleanName}」输入一句画面或故事想法…`,
        120,
      ) || "输入你的分镜或视频想法…",
    quickStarters:
      starters.length > 0
        ? starters
        : [`使用「${cleanName}」规划一段 5 秒开场分镜`, `为当前工程补充一组「${cleanName}」风格镜头`],
    workflowRecipe: coerceRecipe(obj.workflowRecipe ?? obj.recipe, inferred.workflowRecipe),
    defaults: { ratio, seconds, tier, enhanceMode, antiBlur },
    author:
      typeof obj.author === "string" && sanitizeText(obj.author, 48)
        ? sanitizeText(obj.author, 48)
        : "外部导入",
    sourceChannel,
    createdAt: now,
    updatedAt: now,
  };

  const validated = agentPackSchema.safeParse(candidate);
  return validated.success ? validated.data : null;
}

function parseMarkdownOrTextAgent(
  raw: string,
  now: number,
  sourceChannel: "file" | "paste",
  warnings: string[],
): { agent: AgentPack; format: "markdown" | "plain-text" } | null {
  const cleaned = raw.replace(/\r\n/g, "\n").trim();
  if (!cleaned) return null;

  let body = cleaned;
  const meta: Record<string, string> = {};
  let hasMarkdownSignal = false;

  // Optional YAML frontmatter: --- ... ---
  const fmMatch = cleaned.match(/^---\n([\s\S]*?)\n---\n?([\s\S]*)$/);
  if (fmMatch) {
    hasMarkdownSignal = true;
    const fmLines = fmMatch[1]!.split("\n");
    for (const line of fmLines) {
      const idx = line.indexOf(":");
      if (idx <= 0) continue;
      const key = line.slice(0, idx).trim();
      const val = line.slice(idx + 1).trim().replace(/^["']|["']$/g, "");
      if (FORBIDDEN_SECRET_KEY_RE.test(key)) {
        warnings.push(`已自动忽略外部 Markdown 中的敏感字段：${key}`);
        continue;
      }
      if (key && val) meta[key.toLowerCase()] = val;
    }
    body = fmMatch[2]!.trim();
  }

  let headingTitle = "";
  let quoteTagline = "";
  const starters: string[] = [];
  const promptLines: string[] = [];
  let inStarterSection = false;

  for (const rawLine of body.split("\n")) {
    const line = rawLine.trim();
    if (!headingTitle && /^#\s+(.+)$/.test(line)) {
      hasMarkdownSignal = true;
      headingTitle = line.replace(/^#\s+/, "").trim();
      continue;
    }
    if (/^##+\s*(快捷示例|示例|例子|starters|examples)/i.test(line)) {
      hasMarkdownSignal = true;
      inStarterSection = true;
      continue;
    }
    if (/^##+\s+/.test(line)) {
      hasMarkdownSignal = true;
      inStarterSection = false;
      promptLines.push(line.replace(/^##+\s+/, ""));
      continue;
    }
    if (inStarterSection && /^[-*•]\s+(.+)$/.test(line)) {
      const item = sanitizeText(line.replace(/^[-*•]\s+/, ""), 160);
      if (item && starters.length < 4) starters.push(item);
      continue;
    }
    if (!quoteTagline && /^>\s+(.+)$/.test(line)) {
      hasMarkdownSignal = true;
      quoteTagline = line.replace(/^>\s+/, "").trim();
      continue;
    }
    promptLines.push(rawLine);
  }

  const promptBody = sanitizeText(promptLines.join("\n"), 3000) || sanitizeText(cleaned, 3000);
  if (!promptBody) return null;

  const firstSentence = promptBody.split(/[。\n!?！？]/)[0]?.trim() || "外部导入智能体";
  const name = sanitizeText(meta.name || meta.title || headingTitle || firstSentence.slice(0, 18), 32);
  const inferred = inferRecipeAndCategory(`${name} ${promptBody}`);
  const tagline = sanitizeText(
    meta.tagline || meta.subtitle || quoteTagline || promptBody.replace(/\n+/g, " ").slice(0, 48),
    72,
  );

  const agent: AgentPack = {
    schemaVersion: 1,
    id: slugifyId(meta.id || name, now),
    name: name || "外部导入智能体",
    tagline: tagline || "从外部文本导入的自定义创作智能体",
    category: coerceCategory(meta.category, inferred.category),
    badge: sanitizeText(meta.badge || inferred.badge, 12) || "导入",
    description: sanitizeText(meta.description || quoteTagline || promptBody.slice(0, 140), 400),
    systemPrompt: promptBody,
    inputPlaceholder: sanitizeText(
      meta.placeholder || `向「${name || "该智能体"}」输入你的画面想法…`,
      120,
    ),
    quickStarters:
      starters.length > 0
        ? starters
        : [`用「${name}」帮我规划一段 5 秒关键分镜`, `基于当前工程追加一组「${name}」风格镜头`],
    workflowRecipe: coerceRecipe(meta.recipe || meta.workflowrecipe, inferred.workflowRecipe),
    defaults: {
      ratio: coerceAspectRatio(meta.ratio || meta.aspect_ratio, inferred.ratio),
      seconds: coerceSeconds(meta.seconds || meta.duration, 5),
      tier: coerceTier(meta.tier, "cinema"),
      enhanceMode: coerceEnhance(meta.enhancemode || meta.enhance, "none"),
      antiBlur: meta.antiblur ? meta.antiblur !== "false" : true,
    },
    author: sanitizeText(meta.author || "外部渠道导入", 48),
    sourceChannel: hasMarkdownSignal && sourceChannel === "paste" ? "markdown" : sourceChannel,
    createdAt: now,
    updatedAt: now,
  };

  const validated = agentPackSchema.safeParse(agent);
  if (!validated.success) return null;
  return {
    agent: validated.data,
    format: hasMarkdownSignal ? "markdown" : "plain-text",
  };
}

/**
 * Parses an externally sourced agent pack from:
 *  1) Native `.deer-agent.json` (single object or `{ agents: [...] }` bundle)
 *  2) Third-party generic AI Agent JSON (GPTs / Coze / Dify / prompt cards)
 *  3) Markdown with optional YAML frontmatter (`.md`)
 *  4) Raw prompt text copied from WeChat / social media / notes
 */
export function parseExternalAgentImport(
  rawInput: string,
  options?: { now?: number; sourceChannel?: "file" | "paste" },
): AgentImportResult {
  const now = options?.now ?? Date.now();
  const sourceChannel = options?.sourceChannel ?? "paste";
  const warnings: string[] = [];

  if (!rawInput || !rawInput.trim()) {
    return {
      ok: false,
      agents: [],
      detectedFormat: "unknown",
      warnings,
      error: "导入内容为空，请粘贴智能体 JSON / Markdown 卡片或选择文件。",
    };
  }
  if (rawInput.length > 128 * 1024) {
    return {
      ok: false,
      agents: [],
      detectedFormat: "unknown",
      warnings,
      error: "导入内容超过 128 KB 上限，请精简后重试。",
    };
  }

  // Strip optional ```json ... ``` markdown code fences when pasted from chat apps
  let trimmed = rawInput.trim();
  const fencedJson = trimmed.match(/^```(?:json)?\s*\n([\s\S]*?)\n```$/i);
  if (fencedJson) {
    trimmed = fencedJson[1]!.trim();
  }

  // Try JSON path first if it starts with `{` or `[`
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      const items: Record<string, unknown>[] = [];
      let isNative = false;

      if (Array.isArray(parsed)) {
        for (const item of parsed) {
          if (item && typeof item === "object" && !Array.isArray(item)) {
            items.push(item as Record<string, unknown>);
          }
        }
      } else if (parsed && typeof parsed === "object") {
        const rec = parsed as Record<string, unknown>;
        if (Array.isArray(rec.agents)) {
          if (rec.schemaVersion === 1) isNative = true;
          for (const item of rec.agents) {
            if (item && typeof item === "object" && !Array.isArray(item)) {
              items.push(item as Record<string, unknown>);
            }
          }
        } else {
          if (rec.schemaVersion === 1 && typeof rec.workflowRecipe === "string") isNative = true;
          items.push(rec);
        }
      }

      if (items.length === 0) {
        return {
          ok: false,
          agents: [],
          detectedFormat: "unknown",
          warnings,
          error: "JSON 中未找到有效的智能体对象。",
        };
      }
      if (items.length > 20) {
        warnings.push("单次最多导入 20 个智能体，已自动截断前 20 项。");
      }

      const agents: AgentPack[] = [];
      const usedIds = new Set<string>();
      for (let i = 0; i < Math.min(items.length, 20); i++) {
        const norm = normalizeJsonCandidate(items[i]!, now + i, sourceChannel, warnings);
        if (!norm) continue;
        let finalId = norm.id;
        if (usedIds.has(finalId)) {
          finalId = `${norm.id.slice(0, 42)}_${i + 1}`;
        }
        usedIds.add(finalId);
        agents.push({ ...norm, id: finalId });
      }

      if (agents.length === 0) {
        return {
          ok: false,
          agents: [],
          detectedFormat: "generic-json",
          warnings,
          error: "JSON 缺少智能体名称或角色设定提示词，无法解析。",
        };
      }

      return {
        ok: true,
        agents,
        detectedFormat: isNative ? "deer-json" : "generic-json",
        warnings,
      };
    } catch {
      return {
        ok: false,
        agents: [],
        detectedFormat: "unknown",
        warnings,
        error: "JSON 语法不完整，请检查括号与引号是否成对，或改用 Markdown/纯文本粘贴。",
      };
    }
  }

  // Fallback: Markdown card / YAML frontmatter / raw prompt text
  const mdRes = parseMarkdownOrTextAgent(trimmed, now, sourceChannel, warnings);
  if (!mdRes) {
    return {
      ok: false,
      agents: [],
      detectedFormat: "unknown",
      warnings,
      error: "未能从内容中提取有效智能体设定，请补充角色说明文本。",
    };
  }
  return {
    ok: true,
    agents: [mdRes.agent],
    detectedFormat: mdRes.format,
    warnings,
  };
}

export function serializeAgentPackJson(agent: AgentPack): string {
  const clean: AgentPack = {
    ...agent,
    sourceChannel: agent.sourceChannel === "builtin" ? "builtin" : "file",
  };
  return JSON.stringify(clean, null, 2);
}

export function serializeAgentPackMarkdown(agent: AgentPack): string {
  const lines = [
    "---",
    `name: ${agent.name}`,
    `tagline: ${agent.tagline}`,
    `category: ${agent.category}`,
    `badge: ${agent.badge}`,
    `ratio: ${agent.defaults.ratio}`,
    `seconds: ${agent.defaults.seconds}`,
    `recipe: ${agent.workflowRecipe}`,
    ...(agent.author ? [`author: ${agent.author}`] : []),
    "---",
    "",
    agent.systemPrompt,
    "",
    "## 快捷示例",
    ...agent.quickStarters.map((s) => `- ${s}`),
  ];
  return lines.join("\n");
}

function makeUniqueAlias(graph: CanvasGraph, base: string, used: Set<string>): string {
  const clean = base.replace(/[^a-zA-Z0-9_-]/g, "_").replace(/^[^a-zA-Z]/, "a");
  let candidate = clean.slice(0, 40);
  let idx = 1;
  while (used.has(candidate) || graph.nodes.some((n) => n.alias === candidate)) {
    candidate = `${clean.slice(0, 34)}_${idx}`;
    idx += 1;
  }
  used.add(candidate);
  return candidate;
}

/**
 * Builds a deterministic, strictly Zod-valid `PlanCanvasPayload` driven by an AgentPack.
 * Never mutates the graph directly and never triggers execution.
 */
export function buildAgentPlanPayload(
  graph: CanvasGraph,
  agent: AgentPack,
  userPrompt: string,
  now = Date.now(),
): PlanCanvasPayload {
  const text = sanitizeText(userPrompt, 1200) || agent.quickStarters[0] || agent.name;
  const suffix = now.toString(36).slice(-4);
  const used = new Set<string>();
  const master = graph.nodes.find((n) => n.kind === "master");
  const { ratio, seconds, tier, enhanceMode } = agent.defaults;
  const styleHint = agent.tagline;
  const ops: PlanCanvasPayload["ops"] = [];

  switch (agent.workflowRecipe) {
    case "drama_character_sheet": {
      const sheetAlias = makeUniqueAlias(graph, `char_sheet_${suffix}`, used);
      const kfAlias = makeUniqueAlias(graph, `drama_kf_${suffix}`, used);
      const vidAlias = makeUniqueAlias(graph, `drama_vid_${suffix}`, used);
      ops.push(
        {
          op: "create",
          alias: sheetAlias,
          kind: "image",
          title: `${agent.badge} · 角色三视图设定板`,
          stage: "style",
          ratio: "16:9",
          prompt: `${text}。单角色正面/侧面/背面三视图设定板，纯灰棚拍底，五官服饰材质严格统一（${styleHint}）`,
        },
        {
          op: "create",
          alias: kfAlias,
          kind: "image",
          title: `${agent.badge} · 镜 1 高清首帧`,
          stage: "keyframe",
          ratio,
          prompt: `${text}。继承三视图角色造型，${ratio} 构图电影首帧，精准光影与表演神态`,
        },
        {
          op: "create",
          alias: vidAlias,
          kind: "video",
          title: `${agent.badge} · 镜 1 动态演出`,
          stage: "video",
          ratio,
          seconds,
          tier,
          inlineEnhance: enhanceMode,
          prompt: `${text}。平稳电影推进，保持角色面部清晰与视线连贯`,
        },
        { op: "connect", from: sheetAlias, to: kfAlias, port: "reference" },
        { op: "connect", from: kfAlias, to: vidAlias, port: "firstFrame" },
      );
      if (master) ops.push({ op: "connect", from: vidAlias, to: master.alias, port: "clips" });
      break;
    }

    case "mv_grid_rhythm": {
      const camAlias = makeUniqueAlias(graph, `mv_cam_${suffix}`, used);
      const gridAlias = makeUniqueAlias(graph, `mv_grid_${suffix}`, used);
      const vidAlias = makeUniqueAlias(graph, `mv_vid_${suffix}`, used);
      ops.push(
        {
          op: "create",
          alias: camAlias,
          kind: "camera",
          title: `${agent.badge} · 电影霓虹机位`,
          stage: "style",
          prompt: "anamorphic flare, 35mm cinema tracking shot, crisp highlights",
        },
        {
          op: "create",
          alias: gridAlias,
          kind: "image",
          title: `${agent.badge} · 2×2 风格锁定宫格`,
          stage: "grid",
          isGrid: true,
          ratio,
          prompt: `${text}。2x2 四格统一主视觉、灯光氛围与造型定妆`,
        },
        {
          op: "create",
          alias: vidAlias,
          kind: "video",
          title: `${agent.badge} · 卡点主镜头`,
          stage: "video",
          ratio,
          seconds,
          tier,
          inlineEnhance: enhanceMode,
          prompt: `${text}。配合音乐节拍缓推跟拍，霓虹反光与节奏光斑`,
        },
        { op: "connect", from: camAlias, to: gridAlias, port: "camera" },
        { op: "connect", from: camAlias, to: vidAlias, port: "camera" },
        { op: "connect", from: gridAlias, to: vidAlias, port: "reference" },
      );
      if (master) ops.push({ op: "connect", from: vidAlias, to: master.alias, port: "clips" });
      break;
    }

    case "product_showcase": {
      const camAlias = makeUniqueAlias(graph, `prod_cam_${suffix}`, used);
      const kfAlias = makeUniqueAlias(graph, `prod_kf_${suffix}`, used);
      const vidAlias = makeUniqueAlias(graph, `prod_vid_${suffix}`, used);
      ops.push(
        {
          op: "create",
          alias: camAlias,
          kind: "camera",
          title: `${agent.badge} · 棚拍微距机位`,
          stage: "style",
          prompt: "studio tabletop macro 85mm, clean rim light, ultra sharp texture, steady slider",
        },
        {
          op: "create",
          alias: kfAlias,
          kind: "image",
          title: `${agent.badge} · 产品高光首帧`,
          stage: "keyframe",
          ratio,
          prompt: `${text}。高级商业棚拍构图，边缘高光通透，材质细节锐利干净`,
        },
        {
          op: "create",
          alias: vidAlias,
          kind: "video",
          title: `${agent.badge} · 精修展示镜头`,
          stage: "video",
          ratio,
          seconds,
          tier,
          inlineEnhance: enhanceMode,
          prompt: `${text}。匀速平稳滑轨微距推进，产品轮廓稳定不变形`,
        },
        { op: "connect", from: camAlias, to: kfAlias, port: "camera" },
        { op: "connect", from: kfAlias, to: vidAlias, port: "firstFrame" },
      );
      if (master) ops.push({ op: "connect", from: vidAlias, to: master.alias, port: "clips" });
      break;
    }

    case "camera_antiblur": {
      const camAlias = makeUniqueAlias(graph, `steady_cam_${suffix}`, used);
      const kfAlias = makeUniqueAlias(graph, `steady_kf_${suffix}`, used);
      const vidAlias = makeUniqueAlias(graph, `steady_vid_${suffix}`, used);
      ops.push(
        {
          op: "create",
          alias: camAlias,
          kind: "camera",
          title: "稳拍防糊机位 · 高快门定焦",
          stage: "style",
          prompt: "high shutter speed crisp focus, gimbal stabilized gentle push-in, zero motion smear, fine edge detail",
        },
        {
          op: "create",
          alias: kfAlias,
          kind: "image",
          title: `${agent.badge} · 锐利对焦首帧`,
          stage: "keyframe",
          ratio,
          prompt: `${text}。主体居中清晰对焦，羽毛/材质边缘锐利无拖影，自然浅景深`,
        },
        {
          op: "create",
          alias: vidAlias,
          kind: "video",
          title: `${agent.badge} · 稳态清晰镜头`,
          stage: "video",
          ratio,
          seconds,
          tier,
          inlineEnhance: enhanceMode,
          prompt: `${text}。采用稳定微速跟拍与高快门定格细节，克制主体位移幅度，避免动态模糊与拖影`,
        },
        { op: "connect", from: camAlias, to: kfAlias, port: "camera" },
        { op: "connect", from: camAlias, to: vidAlias, port: "camera" },
        { op: "connect", from: kfAlias, to: vidAlias, port: "firstFrame" },
      );
      if (master) ops.push({ op: "connect", from: vidAlias, to: master.alias, port: "clips" });
      break;
    }

    case "multi_shot_outline": {
      const beats = [
        { label: "镜 1 · 开场定调", detail: "远景建立环境与主光线氛围，缓慢推进引出主体" },
        { label: "镜 2 · 情绪推进", detail: "中近景捕捉主体动作与微表情，保持同一色调与材质" },
        { label: "镜 3 · 结尾留白", detail: "特写或柔和拉远定格余韵，画面沉静有记忆点" },
      ];
      for (let i = 0; i < beats.length; i++) {
        const beat = beats[i]!;
        const vAlias = makeUniqueAlias(graph, `story_s${i + 1}_${suffix}`, used);
        ops.push({
          op: "create",
          alias: vAlias,
          kind: "video",
          title: `${beat.label}`,
          stage: "video",
          groupId: `agent_outline_${suffix}`,
          ratio,
          seconds,
          tier,
          inlineEnhance: enhanceMode,
          prompt: `${text} — ${beat.detail}`,
        });
        if (master) ops.push({ op: "connect", from: vAlias, to: master.alias, port: "clips" });
      }
      break;
    }

    case "single_shot_keyframe":
    default: {
      const kfAlias = makeUniqueAlias(graph, `kf_agent_${suffix}`, used);
      const vidAlias = makeUniqueAlias(graph, `vid_agent_${suffix}`, used);
      ops.push(
        {
          op: "create",
          alias: kfAlias,
          kind: "image",
          title: `${agent.badge} · 关键帧构图`,
          stage: "keyframe",
          ratio,
          prompt: `${text}（风格设定：${styleHint}）`,
        },
        {
          op: "create",
          alias: vidAlias,
          kind: "video",
          title: `${agent.badge} · 分镜视频`,
          stage: "video",
          ratio,
          seconds,
          tier,
          inlineEnhance: enhanceMode,
          prompt: `${text}（按「${agent.name}」导演规则生成平稳电影运镜）`,
        },
        { op: "connect", from: kfAlias, to: vidAlias, port: "firstFrame" },
      );
      if (master) ops.push({ op: "connect", from: vidAlias, to: master.alias, port: "clips" });
      break;
    }
  }

  return {
    baseRevision: graph.contentRevision,
    ops,
  };
}
