import { NextResponse } from 'next/server';
import { requireRole, toErrorResponse } from '@/lib/auth/account';
import { requireModule } from '@/adapto/entitlements/server';
import {
  checkRateLimit,
  rateLimitResponse,
  RATE_LIMITS,
} from '@/lib/rate-limit';
import { loadAiConfig } from '@/lib/ai/config';
import { retrieveKnowledge } from '@/lib/ai/knowledge';
import { generateReply } from '@/lib/ai/generate';
import { logAiUsage } from '@/lib/ai/usage';
import { ensureTranscriptsForRows } from '@/lib/ai/ensure-transcript';
import { supabaseAdmin } from '@/lib/ai/admin-client';
import { AiError } from '@/lib/ai/types';
import { getT } from '@/lib/i18n/translate';
import {
  buildConversationTranscript,
  type TranscriptMessageInput,
} from '@/adapto/inbox/conversation-summary/rules';
import {
  buildCopilotSystemPrompt,
  parseCopilotOutput,
} from '@/adapto/inbox/copilot/rules';
import type { CopilotApiResponse } from '@/adapto/inbox/copilot/types';

const t = getT('Api');

/** Quantas mensagens entram na análise. O custo já é limitado pelo teto de
 *  caracteres abaixo, então a janela pode ser generosa: o problema que o
 *  cliente descreveu pode estar no começo de um atendimento longo, e cortá-lo
 *  faz o Copilot resumir só o último movimento do atendente. */
const COPILOT_MESSAGE_LIMIT = 50;

/** Teto de caracteres da transcrição enviada ao modelo. Mantém o custo
 *  previsível mesmo com mensagens muito longas. */
const COPILOT_MAX_TRANSCRIPT_CHARS = 14_000;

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
 * POST /api/ai/copilot  (agent+)
 *
 * Body: { conversation_id }
 * Returns: { analysis } — diagnóstico interno, orientação de condução e
 * resposta sugerida para o atendente revisar.
 *
 * Somente leitura: não envia, não salva e não altera a conversa. Cada
 * chamada gera uma análise nova — o painel é o "atualizar análise".
 */
export async function POST(request: Request) {
  try {
    const { supabase, accountId, userId } = await requireRole('agent');
    await requireModule(accountId, 'ai_agents');

    const userLimit = checkRateLimit(
      `ai-copilot:${userId}`,
      RATE_LIMITS.aiDraft
    );
    if (!userLimit.success) return rateLimitResponse(userLimit);
    // O Copilot divide a mesma chave BYO da conta com o rascunho e o resumo;
    // o teto por conta evita que várias abas abertas estourem o provedor.
    const accountLimit = checkRateLimit(
      `ai-copilot-acct:${accountId}`,
      RATE_LIMITS.aiDraftAccount
    );
    if (!accountLimit.success) return rateLimitResponse(accountLimit);

    const body = await request.json().catch(() => null);
    const conversationId =
      body && typeof body.conversation_id === 'string'
        ? body.conversation_id.trim()
        : '';
    if (!conversationId) {
      return NextResponse.json(
        { error: t('ai.conversationIdRequired') },
        { status: 400 }
      );
    }

    // RLS limita o cliente SSR à conta do chamador — linha ausente é
    // "não existe ou não é sua".
    const { data: conversation, error: convErr } = await supabase
      .from('conversations')
      .select('id, kind, contact:contacts(name, company, phone)')
      .eq('id', conversationId)
      .maybeSingle();

    if (convErr) {
      console.error('[ai/copilot] conversation lookup error:', convErr);
      return NextResponse.json(
        { error: t('common.failedToLoadConversation') },
        { status: 500 }
      );
    }
    if (!conversation) {
      return NextResponse.json(
        { error: t('common.conversationNotFound') },
        { status: 404 }
      );
    }

    const config = await loadAiConfig(supabase, accountId, {
      // O Copilot é uma ferramenta do atendente, não do bot: funciona
      // mesmo com o Auto-Reply desligado, como o Resumo IA.
      requireActive: false,
    }).catch((err) => {
      console.error('[ai/copilot] loadAiConfig error:', err);
      throw new AiError(t('ai.storedKeyUndecryptable'), {
        code: 'key_decrypt_failed',
        status: 400,
      });
    });

    if (!config) {
      return NextResponse.json(
        { error: t('ai.notConfigured'), code: 'ai_not_configured' },
        { status: 400 }
      );
    }

    const { data: rawMessages, error: msgErr } = await supabase
      .from('messages')
      .select(
        'id, sender_type, sender_id, content_type, content_text, media_url, media_type, transcript, template_name, author_name, author_phone, created_at'
      )
      .eq('conversation_id', conversationId)
      .neq('content_type', 'deleted')
      .order('created_at', { ascending: false })
      .limit(COPILOT_MESSAGE_LIMIT);

    if (msgErr) {
      console.error('[ai/copilot] messages error:', msgErr);
      return NextResponse.json(
        { error: t('ai.copilotLoadMessagesFailed') },
        { status: 500 }
      );
    }

    const orderedMessages = ((rawMessages ?? []) as DbMessageRow[]).reverse();

    // Áudios sem transcrição são transcritos agora, com teto por chamada.
    // A transcrição fica gravada, então a próxima análise já não paga.
    const transcripts = await ensureTranscriptsForRows(
      supabase,
      accountId,
      orderedMessages
    );
    for (const row of orderedMessages) {
      const text = transcripts.get(row.id);
      if (text) row.transcript = text;
    }

    if (orderedMessages.length === 0) {
      return NextResponse.json(
        { error: t('ai.noMessages'), code: 'no_messages' },
        { status: 400 }
      );
    }

    // Nomes dos atendentes enriquecem a transcrição (mostra quem disse o
    // quê em conversas de grupo e em equipes com vários atendentes).
    const agentIds = Array.from(
      new Set(
        orderedMessages
          .filter((m) => m.sender_type === 'agent' && m.sender_id)
          .map((m) => m.sender_id as string)
      )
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

    const contact = unwrapContact(conversation.contact);
    const isGroup = conversation.kind === 'group';

    const { transcript, count } = buildConversationTranscript(
      orderedMessages,
      {
        isGroup,
        contactName: contact?.name ?? null,
        agentNamesById,
      },
      COPILOT_MAX_TRANSCRIPT_CHARS
    );

    if (count === 0 || !transcript) {
      return NextResponse.json(
        { error: t('ai.noMessages'), code: 'no_messages' },
        { status: 400 }
      );
    }

    const lastMessage = orderedMessages[orderedMessages.length - 1] ?? null;

    // A base de conhecimento ancora o "needs_check" e a resposta sugerida:
    // o Copilot consulta o mesmo acervo do rascunho, com a última fala do
    // cliente como consulta. Best-effort — [] quando não há KB.
    // A fala mais recente do cliente pode ser um áudio — nesse caso o
    // texto está em `transcript`, não em `content_text`. Sem isto a busca
    // na base de conhecimento ficaria sem consulta numa conversa de voz.
    const lastCustomerText = [...orderedMessages]
      .reverse()
      .find(
        (m) =>
          m.sender_type === 'customer' &&
          (m.content_text?.trim() || m.transcript?.trim())
      );
    const knowledgeQuery =
      lastCustomerText?.content_text?.trim() ||
      lastCustomerText?.transcript?.trim() ||
      '';

    const knowledge = knowledgeQuery
      ? await retrieveKnowledge(
          supabase,
          accountId,
          config,
          knowledgeQuery
        ).catch((err) => {
          console.error('[ai/copilot] knowledge retrieval failed:', err);
          return [] as string[];
        })
      : [];

    // Mídias do cliente que entraram na janela sem texto legível. O modelo
    // não as vê, mas precisa saber que existem: o vídeo que o cliente
    // mandou mostrando o erro muda a conclusão, e ignorá-lo faz o
    // diagnóstico se apoiar só na última fala do atendente.
    const unreadMediaCount = orderedMessages.filter(
      (m) =>
        m.sender_type === 'customer' &&
        (m.content_type === 'video' || m.content_type === 'image') &&
        !m.content_text?.trim()
    ).length;

    const systemPrompt = buildCopilotSystemPrompt({
      isGroup,
      contactName: contact?.name ?? null,
      company: contact?.company ?? null,
      businessContext: config.systemPrompt,
      unreadMediaCount,
    });

    const knowledgeBlock =
      knowledge.length > 0
        ? `\n\nBase de conhecimento da empresa (referência para preço/prazo/política; NÃO invente além dela):\n${knowledge
            .map((k, i) => `[${i + 1}] ${k}`)
            .join('\n\n---\n\n')}`
        : '';

    // O Copilot devolve um JSON com 7 campos de prosa. Modelos de raciocínio
    // (gpt-oss, o1-likes) gastam completion tokens pensando antes de emitir
    // o JSON — com o teto padrão de 1024 a resposta chegava cortada no meio
    // do primeiro campo e o painel caía no fallback. 3072 dá folga para o
    // raciocínio e para o JSON completo num painel de atendimento.
    const { text: rawOutput, usage } = await generateReply({
      config,
      systemPrompt: systemPrompt + knowledgeBlock,
      messages: [{ role: 'user', content: transcript }],
      maxOutputTokens: 3072,
    });

    const parsed = parseCopilotOutput(rawOutput);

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
      console.error('[ai/copilot] usage log skipped:', logErr);
    }

    const response: CopilotApiResponse = {
      analysis: {
        ...parsed,
        messages_analyzed: count,
        analyzed_through: lastMessage?.created_at ?? null,
        generated_at: new Date().toISOString(),
      },
    };

    return NextResponse.json(response);
  } catch (err) {
    if (err instanceof AiError) {
      return NextResponse.json(
        { error: err.message, code: err.code },
        { status: err.status }
      );
    }
    return toErrorResponse(err);
  }
}
