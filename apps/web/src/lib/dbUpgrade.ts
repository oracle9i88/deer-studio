/**
 * Pure row transforms for the IndexedDB v3 upgrade, which folds the old per-tenant workspaces
 * ("内测客户 A/B") into the single local workspace. Kept free of Dexie so Bun tests run them.
 */

export interface MetaRowLike {
  key: string;
  value: unknown;
  updatedAt: number;
}

const DROPPED_RUN_FIELDS = ["tenantId", "ledgerEnv", "ledgerInstanceId", "approvalId", "quotedWeightedMs", "reservations"];

/** Drops tenant and fee fields from a project row, in place. */
export function upgradeProjectRowToV3(row: Record<string, unknown>): void {
  delete row.tenantId;
}

/** Renames the backend binding and drops tenant and fee fields from a run row, in place. */
export function upgradeRunRowToV3(row: Record<string, unknown>): void {
  if (row.ledgerEnv !== undefined) row.backendEnv = row.ledgerEnv;
  if (row.ledgerInstanceId !== undefined) row.backendInstanceId = row.ledgerInstanceId;
  // Older runs marked enhancement only through an "enhance" fee reservation.
  const reservations = Array.isArray(row.reservations) ? (row.reservations as Array<{ feeKind?: unknown }>) : [];
  if (row.enhanceMode === undefined && reservations.some((r) => r?.feeKind === "enhance")) row.enhanceMode = "4k";
  for (const k of DROPPED_RUN_FIELDS) delete row[k];
}

/** Drops tenant ownership from an artifact row, in place. */
export function upgradeArtifactRowToV3(row: Record<string, unknown>): void {
  delete row.tenantId;
  const meta = row.meta as Record<string, unknown> | undefined;
  if (meta) delete meta.ownerTenantId;
}

/**
 * Plans the meta-table changes: per-tenant agent lists merge into one (first copy of an id wins),
 * the active agent comes from the former default workspace, cached balances are removed and the
 * last BFF binding is renamed.
 */
export function planMetaUpgradeToV3(rows: MetaRowLike[], now: number): { remove: string[]; put: MetaRowLike[] } {
  const remove: string[] = [];
  const mergedAgents = new Map<string, unknown>();
  let activeAgentId: unknown;
  let lastBff: unknown;
  for (const row of rows) {
    if (row.key.startsWith("custom_agents_v1::")) {
      for (const agent of Array.isArray(row.value) ? row.value : []) {
        const id = (agent as { id?: unknown })?.id;
        if (typeof id === "string" && !mergedAgents.has(id)) mergedAgents.set(id, agent);
      }
      remove.push(row.key);
    } else if (row.key.startsWith("active_agent_id_v1::")) {
      if (row.key.endsWith("::tenant_alpha") || activeAgentId === undefined) activeAgentId = row.value;
      remove.push(row.key);
    } else if (row.key.startsWith("cached_usage_")) {
      remove.push(row.key);
    } else if (row.key === "last_bff_ledger_v1") {
      lastBff = row.value;
      remove.push(row.key);
    }
  }
  const put: MetaRowLike[] = [];
  if (mergedAgents.size > 0) put.push({ key: "custom_agents_v1", value: [...mergedAgents.values()], updatedAt: now });
  if (activeAgentId !== undefined) put.push({ key: "active_agent_id_v1", value: activeAgentId, updatedAt: now });
  const lastId = (lastBff as { ledgerInstanceId?: unknown } | undefined)?.ledgerInstanceId;
  if (typeof lastId === "string") {
    const lastSeenAt = (lastBff as { lastSeenAt?: unknown }).lastSeenAt;
    put.push({
      key: "last_bff_backend_v1",
      value: { instanceId: lastId, lastSeenAt: typeof lastSeenAt === "number" ? lastSeenAt : now },
      updatedAt: now,
    });
  }
  return { remove, put };
}
