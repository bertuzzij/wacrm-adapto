import { NextResponse } from 'next/server';
import { requireRole, toErrorResponse } from '@/lib/auth/account';
import { requireModule } from '@/adapto/entitlements/server';
import {
  checkRateLimit,
  rateLimitResponse,
  RATE_LIMITS,
} from '@/lib/rate-limit';
import { loadAiConfig } from '@/lib/ai/config';
import { generateReply } from '@/lib/ai/generate';
import { logAiUsage } from '@/lib/ai/usage';
import { ensureTranscriptsForRows } from '@/lib/ai/ensure-transcript';
import { supabaseAdmin } from '@/lib/ai/admin-client';
import { AiError } from '@/lib/ai/types';
import { getT } from '@/lib/i18n/translate';
import {
  buildConversationTranscript,
  buildSummarySystemPrompt,
  normalizeSummaryLimit,
  parseSummaryOutput,
  type TranscriptMessageInput,
} from '@/adapto/inbox/conversation-summary/rules';
import type { ConversationSummaryRecord } from '@/adapto/inbox/conversation-summary/types';

const t = getT('Api');

interface DbMessageRow extends TranscriptMessageInput {
  id: string;
  /** Colunas lidas só para a transcrição sob demanda. */
  media_url: string | null;
  media_type: string | null;
}

interface ConversationContactJoin {
  name?: string | null;
  company?: string | null;
  phone?: string | null;
}

function unwrapContact(raw: unknown): ConversationContactJoin | null {
  if (!raw) return null;
  if (Array.isArray(raw)) {
    return (raw[0] as ConversationContactJoin | undefined) ?? null;
  }
  return raw as ConversationContactJoin;
}

/**
 * GET /api/adapto/ai/conversation-summary?conversation_id=<uuid> (viewer+)
 *
 * Retorna o último resumo salvo para a conversa, quantas mensagens novas
 * chegaram depois dele e se a conta já possui uma chave de IA configurada.
 */
export async function GET(request: Request) {
  try {
    const { supabase, accountId } = await requireRole('viewer');
    await requireModule(accountId, 'ai_agents');

    const { searchParams } = new URL(request.url);
    const conversationId = searchParams.get('conversation_id')?.trim() ?? '';
    if (!conversationId) {
      return NextResponse.json(
        { error: t('ai.conversationIdRequired') },
        { status: 400 },
      );
    }

    const { data: conversation, error: convErr } = await supabase
      .from('conversations')
      .select('id')
      .eq('id', conversationId)
      .maybeSingle();

    if (convErr) {
      console.error('[adapto/ai/conversation-summary] GET conv error:', convErr);
      return NextResponse.json(
        { error: t('common.failedToLoadConversation') },
        { status: 500 },
      );
    }
    if (!conversation) {
      return NextResponse.json(
        { error: t('common.conversationNotFound') },
        { status: 404 },
      );
    }

    const [summaryRes, aiCfgRes] = await Promise.all([
      supabase
        .from('adapto_conversation_summaries')
        .select(
          'id, conversation_id, summary, message_limit, messages_analyzed, last_message_id, last_message_at, provider, model, generated_by, generated_at',
        )
        .eq('conversation_id', conversationId)
        .maybeSingle(),
      supabase
        .from('ai_configs')
        .select('api_key')
        .eq('account_id', accountId)
        .maybeSingle(),
    ]);

    if (summaryRes.error) {
      console.error(
        '[adapto/ai/conversation-summary] GET summary error:',
        summaryRes.error,
      );
      return NextResponse.json(
        { error: 'Failed to load conversation summary' },
        { status: 500 },
      );
    }

    const summary = (summaryRes.data as ConversationSummaryRecord | null) ?? null;
    const aiConfigured = Boolean(
      aiCfgRes.data &&
        typeof aiCfgRes.data.api_key === 'string' &&
        aiCfgRes.data.api_key.trim().length > 0,
    );

    let newMessagesCount = 0;
    if (summary?.last_message_at) {
      const { count } = await supabase
        .from('messages')
        .select('id', { count: 'exact', head: true })
        .eq('conversation_id', conversationId)
        .eq('sender_type', 'customer')
        .neq('content_type', 'deleted')
        .gt('created_at', summary.last_message_at);

      newMessagesCount = count ?? 0;
    }

    return NextResponse.json({
      summary,
      new_messages_count: newMessagesCount,
      ai_configured: aiConfigured,
    });
  } catch (err) {
    return toErrorResponse(err);
  }
}

/**
 * POST /api/adapto/ai/conversation-summary (agent+)
 *
 * Body: { conversation_id: string, limit?: 15 | 20 | 30 | 50 }
 * Gera (ou atualiza) o resumo estruturado das últimas N mensagens usando a
 * chave de IA configurada na conta (mesmo com Auto-Reply desligado) e salva
 * em `adapto_conversation_summaries` para compartilhamento com a equipe.
 */
export async function POST(request: Request) {
  try {
    const { supabase, accountId, userId } = await requireRole('agent');
    await requireModule(accountId, 'ai_agents');

    const userLimit = checkRateLimit(
      `ai-summary:${userId}`,
      RATE_LIMITS.aiDraft,
    );
    if (!userLimit.success) return rateLimitResponse(userLimit);

    const accountLimit = checkRateLimit(
      `ai-summary-acct:${accountId}`,
      RATE_LIMITS.aiDraftAccount,
    );
    if (!accountLimit.success) return rateLimitResponse(accountLimit);

    const body = (await request.json().catch(() => null)) as {
      conversation_id?: unknown;
      limit?: unknown;
    } | null;

    const conversationId =
      typeof body?.conversation_id === 'string'
        ? body.conversation_id.trim()
        : '';
    if (!conversationId) {
      return NextResponse.json(
        { error: t('ai.conversationIdRequired') },
        { status: 400 },
      );
    }

    const messageLimit = normalizeSummaryLimit(body?.limit);

    const { data: conversation, error: convErr } = await supabase
      .from('conversations')
      .select('id, kind, contact:contacts(name, company, phone)')
      .eq('id', conversationId)
      .maybeSingle();

    if (convErr) {
      console.error('[adapto/ai/conversation-summary] POST conv error:', convErr);
      return NextResponse.json(
        { error: t('common.failedToLoadConversation') },
        { status: 500 },
      );
    }
    if (!conversation) {
      return NextResponse.json(
        { error: t('common.conversationNotFound') },
        { status: 404 },
      );
    }

    const config = await loadAiConfig(supabase, accountId, {
      requireActive: false,
    }).catch((err) => {
      console.error(
        '[adapto/ai/conversation-summary] loadAiConfig error:',
        err,
      );
      throw new AiError(t('ai.storedKeyUndecryptable'), {
        code: 'key_decrypt_failed',
        status: 400,
      });
    });

    if (!config) {
      return NextResponse.json(
        {
          error: t('ai.notConfigured'),
          code: 'ai_not_configured',
        },
        { status: 400 },
      );
    }

    const { data: rawMessages, error: msgErr } = await supabase
      .from('messages')
      .select(
        'id, sender_type, sender_id, content_type, content_text, media_url, media_type, transcript, template_name, author_name, author_phone, created_at',
      )
      .eq('conversation_id', conversationId)
      .neq('content_type', 'deleted')
      .order('created_at', { ascending: false })
      .limit(messageLimit);

    if (msgErr) {
      console.error('[adapto/ai/conversation-summary] messages error:', msgErr);
      return NextResponse.json(
        { error: 'Failed to load conversation messages' },
        { status: 500 },
      );
    }

    const orderedMessages = ((rawMessages ?? []) as DbMessageRow[]).reverse();

    // Áudios entram no resumo pela transcrição persistida; o que ainda
    // não tem texto é transcrito agora, com teto por chamada.
    const transcripts = await ensureTranscriptsForRows(
      supabase,
      accountId,
      orderedMessages,
    );
    for (const row of orderedMessages) {
      const text = transcripts.get(row.id);
      if (text) row.transcript = text;
    }

    // Resolve nomes dos atendentes para enriquecer a transcrição em equipes e grupos.
    const agentIds = Array.from(
      new Set(
        orderedMessages
          .filter((m) => m.sender_type === 'agent' && m.sender_id)
          .map((m) => m.sender_id as string),
      ),
    );

    const agentNamesById: Record<string, string> = {};
    if (agentIds.length > 0) {
      const { data: profiles } = await supabase
        .from('profiles')
        .select('user_id, full_name')
        .in('user_id', agentIds);

      for (const p of (profiles ?? []) as {
        user_id: string;
        full_name: string | null;
      }[]) {
        if (p.full_name?.trim()) {
          agentNamesById[p.user_id] = p.full_name.trim();
        }
      }
    }

    const isGroup = conversation.kind === 'group';
    const contact = unwrapContact(conversation.contact);

    const { transcript, count } = buildConversationTranscript(orderedMessages, {
      isGroup,
      contactName: contact?.name ?? null,
      agentNamesById,
    });

    if (count === 0 || !transcript) {
      return NextResponse.json(
        {
          error: t('ai.noMessages'),
          code: 'no_messages',
        },
        { status: 400 },
      );
    }

    const systemPrompt = buildSummarySystemPrompt({
      isGroup,
      contactName: contact?.name ?? null,
      company: contact?.company ?? null,
      businessContext: config.systemPrompt,
    });

    const { text: rawOutput, usage } = await generateReply({
      config,
      systemPrompt,
      messages: [{ role: 'user', content: transcript }],
    });

    const parsedSummary = parseSummaryOutput(rawOutput);
    const lastMessage = orderedMessages[orderedMessages.length - 1] ?? null;
    const nowIso = new Date().toISOString();

    const { data: saved, error: upsertErr } = await supabase
      .from('adapto_conversation_summaries')
      .upsert(
        {
          account_id: accountId,
          conversation_id: conversationId,
          summary: parsedSummary,
          message_limit: messageLimit,
          messages_analyzed: count,
          last_message_id: lastMessage?.id ?? null,
          last_message_at: lastMessage?.created_at ?? null,
          provider: config.provider,
          model: config.model,
          generated_by: userId,
          generated_at: nowIso,
        },
        { onConflict: 'conversation_id' },
      )
      .select(
        'id, conversation_id, summary, message_limit, messages_analyzed, last_message_id, last_message_at, provider, model, generated_by, generated_at',
      )
      .single();

    if (upsertErr || !saved) {
      console.error(
        '[adapto/ai/conversation-summary] upsert error:',
        upsertErr,
      );
      return NextResponse.json(
        { error: 'Failed to save conversation summary' },
        { status: 500 },
      );
    }

    try {
      void logAiUsage(supabaseAdmin(), {
        accountId,
        conversationId,
        mode: 'draft',
        provider: config.provider,
        model: config.model,
        usage,
      });
    } catch (logErr) {
      console.error(
        '[adapto/ai/conversation-summary] usage log skipped:',
        logErr,
      );
    }

    return NextResponse.json({
      summary: saved as ConversationSummaryRecord,
      new_messages_count: 0,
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
