/**
 * Bring-your-own-key model providers. Deer Studio itself is free: the only thing a user may pay
 * for is tokens at the provider they choose. Any OpenAI-compatible endpoint works; the presets
 * below only pre-fill the base URL. Keys live in memory for the session and are sent straight
 * from the browser to that provider — never to the Deer Studio BFF, never to storage.
 */

export interface LlmProviderPreset {
  id: string;
  label: string;
  /** OpenAI-compatible base URL (the part before `/chat/completions`). Empty for custom. */
  baseUrl: string;
  /** Example model name shown as a placeholder; the user types the one they want. */
  modelPlaceholder: string;
}

export const CUSTOM_PROVIDER_ID = "custom";

export const LLM_PROVIDER_PRESETS: readonly LlmProviderPreset[] = [
  { id: "deepseek", label: "DeepSeek", baseUrl: "https://api.deepseek.com/v1", modelPlaceholder: "deepseek-chat" },
  { id: "moonshot", label: "Kimi（Moonshot）", baseUrl: "https://api.moonshot.cn/v1", modelPlaceholder: "kimi-latest" },
  {
    id: "dashscope",
    label: "通义千问（阿里云百炼）",
    baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1",
    modelPlaceholder: "qwen-plus",
  },
  { id: "zhipu", label: "智谱 GLM", baseUrl: "https://open.bigmodel.cn/api/paas/v4", modelPlaceholder: "glm-4-plus" },
  { id: "siliconflow", label: "硅基流动", baseUrl: "https://api.siliconflow.cn/v1", modelPlaceholder: "deepseek-ai/DeepSeek-V3" },
  { id: "openrouter", label: "OpenRouter", baseUrl: "https://openrouter.ai/api/v1", modelPlaceholder: "openai/gpt-4o-mini" },
  { id: "openai", label: "OpenAI", baseUrl: "https://api.openai.com/v1", modelPlaceholder: "gpt-4o-mini" },
  { id: CUSTOM_PROVIDER_ID, label: "自定义（OpenAI 兼容）", baseUrl: "", modelPlaceholder: "模型名称" },
];

export interface LlmConfig {
  providerId: string;
  baseUrl: string;
  model: string;
  apiKey: string;
}

export const DEFAULT_LLM_CONFIG: LlmConfig = {
  providerId: LLM_PROVIDER_PRESETS[0]!.id,
  baseUrl: LLM_PROVIDER_PRESETS[0]!.baseUrl,
  model: "",
  apiKey: "",
};

export function findLlmPreset(providerId: string): LlmProviderPreset {
  return LLM_PROVIDER_PRESETS.find((p) => p.id === providerId) ?? LLM_PROVIDER_PRESETS[LLM_PROVIDER_PRESETS.length - 1]!;
}

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

/**
 * Accepts an https base URL, or plain http only for a model server on this machine
 * (e.g. Ollama / LM Studio). Credentials, query strings and fragments are refused so a key
 * can never ride along in the URL. Returns the URL without a trailing slash.
 */
export function validateLlmBaseUrl(raw: string): { ok: true; url: string } | { ok: false; reason: string } {
  const trimmed = raw.trim();
  if (!trimmed) return { ok: false, reason: "请填写服务地址。" };
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return { ok: false, reason: "服务地址不是合法的 URL。" };
  }
  const local = LOCAL_HOSTS.has(url.hostname);
  if (url.protocol !== "https:" && !(url.protocol === "http:" && local)) {
    return { ok: false, reason: "服务地址必须使用 https（仅本机 localhost / 127.0.0.1 可用 http）。" };
  }
  if (url.username || url.password) return { ok: false, reason: "服务地址里不能包含用户名或密码。" };
  if (url.search || url.hash) return { ok: false, reason: "服务地址里不能带 ? 查询参数或 # 片段。" };
  return { ok: true, url: `${url.origin}${url.pathname}`.replace(/\/+$/, "") };
}

/**
 * Optional connection test: lists models at `{baseUrl}/models` with the user's key, straight from
 * the browser. Some providers do not allow browser (CORS) requests; that does not mean the key is bad.
 */
export async function testLlmConnection(
  cfg: LlmConfig,
  timeoutMs = 10_000,
): Promise<{ ok: true; modelCount: number } | { ok: false; reason: string }> {
  const base = validateLlmBaseUrl(cfg.baseUrl);
  if (!base.ok) return base;
  if (!cfg.apiKey.trim()) return { ok: false, reason: "请先填写 API Key。" };
  try {
    const res = await fetch(`${base.url}/models`, {
      headers: { Authorization: `Bearer ${cfg.apiKey.trim()}` },
      signal: AbortSignal.timeout(timeoutMs),
      credentials: "omit",
      referrerPolicy: "no-referrer",
    });
    if (res.status === 401 || res.status === 403) {
      return { ok: false, reason: `服务商拒绝了该 Key（HTTP ${res.status}），请检查 Key 是否正确、是否已在服务商处开通。` };
    }
    if (!res.ok) return { ok: false, reason: `服务商返回 HTTP ${res.status}。` };
    const data = (await res.json().catch(() => null)) as { data?: unknown[] } | null;
    return { ok: true, modelCount: Array.isArray(data?.data) ? data!.data!.length : 0 };
  } catch (e) {
    const name = e instanceof Error ? e.name : "";
    return {
      ok: false,
      reason:
        name === "TimeoutError"
          ? "连接超时。"
          : "无法从浏览器直连该服务商（可能是网络问题，或它不允许浏览器跨域请求）；这不代表 Key 无效。",
    };
  }
}
