import {
  agentPackSchema,
  BUILTIN_AGENT_IDS,
  BUILTIN_AGENT_PACKS,
  type AgentPack,
} from "@deer-studio/core";
import { studioDb } from "./db";

function customAgentsMetaKey(tenantId: string): string {
  return `custom_agents_v1::${tenantId}`;
}

function activeAgentMetaKey(tenantId: string): string {
  return `active_agent_id_v1::${tenantId}`;
}

export async function loadCustomAgents(tenantId: string): Promise<AgentPack[]> {
  try {
    const row = await studioDb.meta.get(customAgentsMetaKey(tenantId));
    if (!row || !Array.isArray(row.value)) return [];
    const valid: AgentPack[] = [];
    for (const item of row.value) {
      const parsed = agentPackSchema.safeParse(item);
      if (parsed.success && !BUILTIN_AGENT_IDS.has(parsed.data.id)) {
        valid.push(parsed.data);
      }
    }
    return valid;
  } catch {
    return [];
  }
}

export async function saveCustomAgents(tenantId: string, agents: AgentPack[]): Promise<boolean> {
  try {
    const clean = agents.filter((a) => !BUILTIN_AGENT_IDS.has(a.id)).slice(0, 50);
    const now = Date.now();
    await studioDb.meta.put({
      key: customAgentsMetaKey(tenantId),
      value: clean,
      updatedAt: now,
    });
    return true;
  } catch {
    return false;
  }
}

export async function loadActiveAgentId(tenantId: string): Promise<string> {
  try {
    const row = await studioDb.meta.get(activeAgentMetaKey(tenantId));
    if (row && typeof row.value === "string" && row.value.trim()) {
      return row.value.trim();
    }
  } catch {
    // ignore storage errors
  }
  return BUILTIN_AGENT_PACKS[0]!.id;
}

export async function saveActiveAgentId(tenantId: string, agentId: string): Promise<void> {
  try {
    await studioDb.meta.put({
      key: activeAgentMetaKey(tenantId),
      value: agentId,
      updatedAt: Date.now(),
    });
  } catch {
    // ignore
  }
}

/**
 * Combines user-imported/custom agents (newest first) with official built-in agents.
 */
export function getAllAgents(customAgents: AgentPack[]): AgentPack[] {
  return [...customAgents, ...BUILTIN_AGENT_PACKS];
}

export function resolveAgentById(customAgents: AgentPack[], agentId: string): AgentPack {
  const all = getAllAgents(customAgents);
  return all.find((a) => a.id === agentId) ?? BUILTIN_AGENT_PACKS[0]!;
}
