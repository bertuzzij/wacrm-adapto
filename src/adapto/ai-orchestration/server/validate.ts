// ============================================================
// Helpers de validação de payloads das APIs de Orquestração IA.
// ============================================================

import type { SupabaseClient } from '@supabase/supabase-js';
import { isUuid } from '@/lib/api/v1/pagination';
import type {
  AgentKbMode,
  ErrorFallbackAction,
  LimitReachedAction,
  NoMatchFallbackAction,
  RoutingMatchType,
  RoutingTargetType,
} from '../types';

export function cleanOptionalText(
  value: unknown,
  maxLen: number,
): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  return trimmed.slice(0, maxLen);
}

export function cleanRequiredText(
  value: unknown,
  maxLen: number,
): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  return trimmed.slice(0, maxLen);
}

export function cleanUuidList(value: unknown, maxItems = 50): string[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of value) {
    if (typeof item !== 'string') continue;
    const trimmed = item.trim();
    if (!isUuid(trimmed) || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
    if (out.length >= maxItems) break;
  }
  return out;
}

export function cleanKeywordList(value: unknown, maxItems = 40): string[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of value) {
    if (typeof item !== 'string') continue;
    const trimmed = item.trim().slice(0, 80);
    const key = trimmed.toLowerCase();
    if (!trimmed || seen.has(key)) continue;
    seen.add(key);
    out.push(trimmed);
    if (out.length >= maxItems) break;
  }
  return out;
}

export function cleanOptionalUuid(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return isUuid(trimmed) ? trimmed : null;
}

export function isValidKbMode(value: unknown): value is AgentKbMode {
  return value === 'all' || value === 'selected' || value === 'none';
}

export function isValidMatchType(value: unknown): value is RoutingMatchType {
  return value === 'intent' || value === 'keyword' || value === 'tag';
}

export function isValidTargetType(value: unknown): value is RoutingTargetType {
  return (
    value === 'ai_agent' || value === 'human_agent' || value === 'human_queue'
  );
}

export function isValidNoMatchAction(
  value: unknown,
): value is NoMatchFallbackAction {
  return (
    value === 'default_agent' ||
    value === 'legacy_prompt' ||
    value === 'handoff_human'
  );
}

export function isValidLimitAction(
  value: unknown,
): value is LimitReachedAction {
  return value === 'silent_pause' || value === 'handoff_with_message';
}

export function isValidErrorAction(
  value: unknown,
): value is ErrorFallbackAction {
  return value === 'silent' || value === 'handoff_with_message';
}

/**
 * Filtra UUIDs mantendo apenas registros que pertencem à conta do caller
 * (defesa contra injeção de UUID de outro tenant em arrays de FK).
 */
export async function filterOwnedIds(
  db: SupabaseClient,
  table: 'ai_knowledge_documents' | 'tags' | 'adapto_ai_agents',
  accountId: string,
  ids: readonly string[],
): Promise<string[]> {
  if (ids.length === 0) return [];
  const { data } = await db
    .from(table)
    .select('id')
    .eq('account_id', accountId)
    .in('id', [...ids]);
  const owned = new Set(((data ?? []) as { id: string }[]).map((r) => r.id));
  return ids.filter((id) => owned.has(id));
}

/** Garante que um `user_id` pertence à conta antes de gravá-lo como destino humano. */
export async function verifyAccountMember(
  db: SupabaseClient,
  accountId: string,
  userId: string | null,
): Promise<string | null> {
  if (!userId) return null;
  const { data } = await db
    .from('account_members')
    .select('user_id')
    .eq('account_id', accountId)
    .eq('user_id', userId)
    .maybeSingle();
  return data?.user_id ?? null;
}
