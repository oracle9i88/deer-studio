import { BRAND } from "@deer-studio/core";
import { studioDb } from "./db";
import type { RuntimeAppInfo } from "./appMode";

export const FEEDBACK_DRAFT_META_KEY = "feedback_draft_v1";
export const FEEDBACK_HISTORY_META_KEY = "feedback_history_v1";

export const FEEDBACK_TAGS = [
  "改镜头顺手度",
  "样片预览节奏",
  "工程导入导出",
  "手机界面与键盘",
  "卡顿或异常",
  "下一步最想要",
] as const;

export interface FeedbackDraft {
  tags: string[];
  message: string;
  contact: string;
  updatedAt: number;
}

export interface FeedbackContextSnapshot {
  pageLabel: string;
  selectedShotTitle?: string | null;
  deviceModelHint?: string;
}

export interface FeedbackEntryRecord {
  id: string;
  createdAt: number;
  versionName: string;
  versionCode: number;
  platform: string;
  pageLabel: string;
  tags: string[];
  message: string;
  contact: string;
  formattedText: string;
  lastAction: "saved" | "copied" | "shared";
}

export interface SanitizedFeedbackPayload {
  app: string;
  appId: string;
  version: string;
  build: number;
  platform: string;
  page: string;
  selectedNode: string | null;
  tags: string[];
  message: string;
  contact: string;
  autoAttachedProjectOrSecrets: false;
}

export function buildSanitizedFeedbackPayload(params: {
  draft: FeedbackDraft;
  appInfo: Pick<RuntimeAppInfo, "appName" | "appId" | "versionName" | "versionCode" | "platform">;
  context: FeedbackContextSnapshot;
}): SanitizedFeedbackPayload {
  return {
    app: params.appInfo.appName || BRAND.displayName,
    appId: params.appInfo.appId,
    version: params.appInfo.versionName,
    build: params.appInfo.versionCode,
    platform: params.appInfo.platform,
    page: params.context.pageLabel,
    selectedNode: params.context.selectedShotTitle?.trim() || null,
    tags: [...params.draft.tags],
    message: params.draft.message.trim().slice(0, 1500),
    contact: params.draft.contact.trim().slice(0, 120),
    autoAttachedProjectOrSecrets: false,
  };
}

/**
 * Formats a clean, human-readable text block ready for clipboard copy or Android system Share.
 * Strictly excludes any project JSON, keys, credentials, or media files.
 */
export function formatFeedbackShareText(params: {
  draft: FeedbackDraft;
  appInfo: Pick<RuntimeAppInfo, "appName" | "appId" | "versionName" | "versionCode" | "platform">;
  context: FeedbackContextSnapshot;
}): string {
  const p = buildSanitizedFeedbackPayload(params);
  // Replace dots with middots in human-readable share text so WeChat doesn't turn package IDs into clickable URLs
  const safeDisplayAppId = p.appId.replace(/\./g, "·");
  const lines = [
    `【${p.app} 试用反馈】`,
    `版本：${p.version} (build ${p.build})`,
    `端与包名：${p.platform} · ${safeDisplayAppId}`,
    `所在页面：${p.page}${p.selectedNode ? ` / ${p.selectedNode}` : ""}`,
  ];
  if (p.tags.length > 0) {
    lines.push(`反馈标签：${p.tags.join("、")}`);
  }
  lines.push(`详细说明：${p.message || "（未填写正文）"}`);
  if (p.contact) {
    lines.push(`联系方式：${p.contact}`);
  }
  lines.push("说明：仅含上述用户填写文本，未自动附带工程、素材或任何密钥。");
  return lines.join("\n");
}

export async function loadFeedbackDraft(): Promise<FeedbackDraft> {
  try {
    const row = await studioDb.meta.get(FEEDBACK_DRAFT_META_KEY);
    if (row && row.value && typeof row.value === "object") {
      const v = row.value as Partial<FeedbackDraft>;
      return {
        tags: Array.isArray(v.tags) ? v.tags.filter((x): x is string => typeof x === "string") : [],
        message: typeof v.message === "string" ? v.message : "",
        contact: typeof v.contact === "string" ? v.contact : "",
        updatedAt: typeof v.updatedAt === "number" ? v.updatedAt : row.updatedAt,
      };
    }
  } catch {
    // ignore storage probe errors
  }
  return { tags: [], message: "", contact: "", updatedAt: 0 };
}

export async function saveFeedbackDraft(draft: FeedbackDraft): Promise<boolean> {
  try {
    const now = draft.updatedAt || Date.now();
    await studioDb.meta.put({
      key: FEEDBACK_DRAFT_META_KEY,
      value: {
        tags: draft.tags,
        message: draft.message,
        contact: draft.contact,
        updatedAt: now,
      },
      updatedAt: now,
    });
    return true;
  } catch {
    return false;
  }
}

export async function clearFeedbackDraft(): Promise<void> {
  try {
    await studioDb.meta.delete(FEEDBACK_DRAFT_META_KEY);
  } catch {
    // ignore
  }
}

export async function loadFeedbackHistory(): Promise<FeedbackEntryRecord[]> {
  try {
    const row = await studioDb.meta.get(FEEDBACK_HISTORY_META_KEY);
    if (row && Array.isArray(row.value)) {
      return row.value as FeedbackEntryRecord[];
    }
  } catch {
    // ignore
  }
  return [];
}

export async function appendFeedbackHistory(
  entry: Omit<FeedbackEntryRecord, "id" | "createdAt">,
): Promise<FeedbackEntryRecord[]> {
  const existing = await loadFeedbackHistory();
  const now = Date.now();
  const next: FeedbackEntryRecord[] = [
    {
      ...entry,
      id: `fb_${now.toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
      createdAt: now,
    },
    ...existing,
  ].slice(0, 20);
  try {
    await studioDb.meta.put({
      key: FEEDBACK_HISTORY_META_KEY,
      value: next,
      updatedAt: now,
    });
  } catch {
    // ignore
  }
  return next;
}
