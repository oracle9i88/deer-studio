/** Field names that belonged to the removed pricing, quota and tenant model. */
export const MONEY_KEY = /weighted|price|fee|quota|tenant|approval|quote|reservation|ledger/i;

/**
 * Returns every object key under `value` that names a money concept. Only keys are checked:
 * values such as hex digests can contain "fee" by chance.
 */
export function moneyKeys(value: unknown, out: string[] = []): string[] {
  if (Array.isArray(value)) {
    for (const v of value) moneyKeys(v, out);
  } else if (value && typeof value === "object") {
    for (const [k, v] of Object.entries(value)) {
      if (MONEY_KEY.test(k)) out.push(k);
      moneyKeys(v, out);
    }
  }
  return out;
}
