import { NextResponse } from 'next/server';
import { requireRole, toErrorResponse } from '@/lib/auth/account';
import { requireModule } from '@/adapto/entitlements/server';
import {
  checkRateLimit,
  rateLimitResponse,
  RATE_LIMITS,
} from '@/lib/rate-limit';
import { loadAiConfig } from '@/lib/ai/config';
import { AiError, type ChatMessage } from '@/lib/ai/types';
import { getT } from '@/lib/i18n/translate';
import {
  loadOrchestrationData,
  runOrchestratedTurn,
} from '@/adapto/ai-orchestration/server/orchestrator';
import {
  cleanOptionalUuid,
  cleanUuidList,
} from '@/adapto/ai-orchestration/server/validate';

const t = getT('Api');
const MAX_TURNS = 20;

/**
 * POST /api/adapto/ai/orchestration/playground  (agent+)
 *
 * Simula um turno completo do motor multi-agente sem tocar no WhatsApp nem
 * alterar dados reais (modo `dryRun`), devolvendo a resposta e todo o trace
 * de roteamento, transferência, tags simuladas e fallback.
 */
export async function POST(request: Request) {
  try {
    const { supabase, accountId, userId } = await requireRole('agent');
    await requireModule(accountId, 'ai_agents');

    const limit = checkRateLimit(`ai-playground:${userId}`, RATE_LIMITS.aiDraft);
    if (!limit.success) return rateLimitResponse(limit);

    const body = (await request.json().catch(() => null)) as {
      messages?: unknown;
      activeAgentId?: unknown;
      contactTagIds?: unknown;
    } | null;

    const rawMessages = Array.isArray(body?.messages) ? body.messages : null;
    if (!rawMessages) {
      return NextResponse.json(
        { error: t('ai.messagesRequired') },
        { status: 400 },
      );
    }

    const messages: ChatMessage[] = rawMessages
      .filter(
        (m: unknown): m is ChatMessage =>
          !!m &&
          typeof m === 'object' &&
          ((m as ChatMessage).role === 'user' ||
            (m as ChatMessage).role === 'assistant') &&
          typeof (m as ChatMessage).content === 'string' &&
          (m as ChatMessage).content.trim().length > 0,
      )
      .slice(-MAX_TURNS);

    if (messages.length === 0) {
      return NextResponse.json(
        { error: t('ai.sendMessageToTest') },
        { status: 400 },
      );
    }

    const config = await loadAiConfig(supabase, accountId, {
      requireActive: false,
    }).catch((err) => {
      console.error('[adapto/ai/orchestration/playground] loadAiConfig error:', err);
      throw new AiError(t('ai.storedKeyUndecryptable'), {
        code: 'key_decrypt_failed',
        status: 400,
      });
    });

    if (!config) {
      return NextResponse.json(
        {
          error: t('ai.noAgentConfigured'),
          code: 'ai_not_configured',
        },
        { status: 400 },
      );
    }

    const orchestration = await loadOrchestrationData(supabase, accountId);
    const activeAgentId = cleanOptionalUuid(body?.activeAgentId);
    const contactTagIds = cleanUuidList(body?.contactTagIds);
    const assistantCount = messages.filter((m) => m.role === 'assistant').length;

    const result = await runOrchestratedTurn({
      db: supabase,
      accountId,
      conversationId: null,
      config,
      data: orchestration,
      messages,
      activeAgentId,
      contactTagIds,
      replyCount: assistantCount,
      dryRun: true,
    });

    return NextResponse.json({
      reply: result.reply,
      handoff: result.handoff,
      activeAgentId: result.activeAgentId,
      activeAgentName: result.activeAgentName,
      trace: result.trace,
    });
  } catch (err) {
    if (err instanceof AiError) {
      return NextResponse.json(
        { error: err.message, code: err.code },
        { status: err.status },
      );
    }
    return toErrorResponse(err);
  }
}
