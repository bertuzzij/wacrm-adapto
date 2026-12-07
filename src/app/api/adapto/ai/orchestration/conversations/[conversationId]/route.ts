import { NextResponse } from 'next/server';
import { requireRole, toErrorResponse } from '@/lib/auth/account';
import { requireModule } from '@/adapto/entitlements/server';
import {
  checkRateLimit,
  rateLimitResponse,
  RATE_LIMITS,
} from '@/lib/rate-limit';
import { isUuid } from '@/lib/api/v1/pagination';
import {
  cleanOptionalUuid,
  filterOwnedIds,
} from '@/adapto/ai-orchestration/server/validate';
import { appendRoutingHistory } from '@/adapto/ai-orchestration/rules';
import type { RoutingEvent } from '@/adapto/ai-orchestration/types';

type Params = { params: Promise<{ conversationId: string }> };

/**
 * GET /api/adapto/ai/orchestration/conversations/[conversationId]  (viewer+)
 * Retorna se a orquestração está ativa, o agente ativo nesta conversa e os
 * agentes especialistas ativos disponíveis para troca manual na Inbox.
 */
export async function GET(_request: Request, { params }: Params) {
  try {
    const { supabase, accountId } = await requireRole('viewer');
    await requireModule(accountId, 'ai_agents');

    const { conversationId } = await params;
    if (!isUuid(conversationId)) {
      return NextResponse.json(
        { error: 'Invalid conversation id' },
        { status: 400 },
      );
    }

    const [settingsRes, stateRes, agentsRes] = await Promise.all([
      supabase
        .from('adapto_ai_routing_settings')
        .select('is_enabled')
        .eq('account_id', accountId)
        .maybeSingle(),
      supabase
        .from('adapto_ai_conversation_state')
        .select('active_agent_id, last_route_reason, updated_at')
        .eq('conversation_id', conversationId)
        .eq('account_id', accountId)
        .maybeSingle(),
      supabase
        .from('adapto_ai_agents')
        .select('id, name, slug, is_default')
        .eq('account_id', accountId)
        .eq('is_active', true)
        .order('sort_order', { ascending: true }),
    ]);

    return NextResponse.json({
      enabled: Boolean(settingsRes.data?.is_enabled),
      activeAgentId: stateRes.data?.active_agent_id ?? null,
      lastRouteReason: stateRes.data?.last_route_reason ?? null,
      agents: agentsRes.data ?? [],
    });
  } catch (err) {
    return toErrorResponse(err);
  }
}

/**
 * PATCH /api/adapto/ai/orchestration/conversations/[conversationId]  (agent+)
 * Troca manualmente o agente especialista ativo da conversa (ou limpa para
 * triagem automática com `active_agent_id: null`).
 */
export async function PATCH(request: Request, { params }: Params) {
  try {
    const { supabase, accountId, userId } = await requireRole('agent');
    await requireModule(accountId, 'ai_agents');

    const limit = checkRateLimit(`ai-conv-agent:${userId}`, RATE_LIMITS.send);
    if (!limit.success) return rateLimitResponse(limit);

    const { conversationId } = await params;
    if (!isUuid(conversationId)) {
      return NextResponse.json(
        { error: 'Invalid conversation id' },
        { status: 400 },
      );
    }

    const body = (await request.json().catch(() => null)) as {
      active_agent_id?: unknown;
    } | null;

    const { data: conv } = await supabase
      .from('conversations')
      .select('id')
      .eq('id', conversationId)
      .eq('account_id', accountId)
      .maybeSingle();
    if (!conv) {
      return NextResponse.json(
        { error: 'Conversation not found' },
        { status: 404 },
      );
    }

    const rawAgentId = cleanOptionalUuid(body?.active_agent_id);
    let targetAgentId: string | null = null;
    let targetAgentName: string | null = null;

    if (rawAgentId) {
      const owned = await filterOwnedIds(
        supabase,
        'adapto_ai_agents',
        accountId,
        [rawAgentId],
      );
      if (owned.length === 0) {
        return NextResponse.json({ error: 'Agent not found' }, { status: 404 });
      }
      targetAgentId = owned[0];
      const { data: ag } = await supabase
        .from('adapto_ai_agents')
        .select('name')
        .eq('id', targetAgentId)
        .maybeSingle();
      targetAgentName = ag?.name ?? null;
    }

    const { data: existing } = await supabase
      .from('adapto_ai_conversation_state')
      .select('routing_history, active_agent_id')
      .eq('conversation_id', conversationId)
      .maybeSingle();

    const reason = targetAgentName
      ? `Alterado manualmente para "${targetAgentName}"`
      : 'Redefinido manualmente para triagem automática';

    const event: RoutingEvent = {
      at: new Date().toISOString(),
      kind: 'manual_override',
      fromAgentId: existing?.active_agent_id ?? null,
      toAgentId: targetAgentId,
      toAgentName: targetAgentName,
      reason,
    };

    const history = appendRoutingHistory(
      (existing?.routing_history as RoutingEvent[] | undefined) ?? [],
      [event],
    );

    const { error } = await supabase.from('adapto_ai_conversation_state').upsert(
      {
        account_id: accountId,
        conversation_id: conversationId,
        active_agent_id: targetAgentId,
        last_route_reason: reason,
        routing_history: history,
      },
      { onConflict: 'conversation_id' },
    );

    if (error) {
      console.error('[ai-orchestration/conversations PATCH] error:', error);
      return NextResponse.json(
        { error: 'Failed to update active agent' },
        { status: 500 },
      );
    }

    return NextResponse.json({
      activeAgentId: targetAgentId,
      lastRouteReason: reason,
    });
  } catch (err) {
    return toErrorResponse(err);
  }
}
