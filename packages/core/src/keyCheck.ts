export interface MaskedCharHint {
  position: number; // 1-based index
  maskedContext: string;
  suggestion: string;
}

export interface KeyCheckResult {
  cleaned: string;
  strippedBearer: boolean;
  strippedWhitespace: boolean;
  maskedPreview: string;
  confusableHints: MaskedCharHint[];
}

/**
 * Cleans accidental surrounding whitespace or pasted "Bearer " prefix, and produces
 * masked hints for visually confusable characters (O/0, l/1/I) on 401 failures.
 * NEVER auto-mutates characters or brute-forces candidate keys.
 */
export function inspectApiKeySafely(raw: string): KeyCheckResult {
  const hadOuterWs = raw !== raw.trim();
  let cleaned = raw.trim();
  let strippedBearer = false;
  if (/^bearer\s+/i.test(cleaned)) {
    cleaned = cleaned.replace(/^bearer\s+/i, "").trim();
    strippedBearer = true;
  }

  const maskedPreview =
    cleaned.length <= 10
      ? "•".repeat(cleaned.length)
      : `${cleaned.slice(0, 6)}${"•".repeat(Math.max(4, cleaned.length - 10))}${cleaned.slice(-4)}`;

  const confusableHints: MaskedCharHint[] = [];
  for (let i = 0; i < cleaned.length; i++) {
    const ch = cleaned[i]!;
    if (ch === "O" || ch === "0" || ch === "l" || ch === "I") {
      const left = i > 0 ? "•" : "";
      const right = i < cleaned.length - 1 ? "•" : "";
      const suggestion =
        ch === "O"
          ? `第 ${i + 1} 位是字母 O，若为手抄请核对是否为数字 0`
          : ch === "0"
            ? `第 ${i + 1} 位是数字 0，若为手抄请核对是否为字母 O`
            : ch === "l"
              ? `第 ${i + 1} 位是小写 l，请核对是否为数字 1 或大写 I`
              : `第 ${i + 1} 位是大写 I，请核对是否为数字 1 或小写 l`;
      confusableHints.push({
        position: i + 1,
        maskedContext: `${left}[${ch}]${right}`,
        suggestion,
      });
    }
  }

  return {
    cleaned,
    strippedBearer,
    strippedWhitespace: hadOuterWs,
    maskedPreview,
    confusableHints: confusableHints.slice(0, 6),
  };
}
