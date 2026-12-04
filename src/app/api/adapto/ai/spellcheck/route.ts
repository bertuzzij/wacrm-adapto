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
import { supabaseAdmin } from '@/lib/ai/admin-client';
import { AiError } from '@/lib/ai/types';
import { getT } from '@/lib/i18n/translate';
import {
  SPELLCHECK_MAX_LENGTH,
  buildSpellcheckSystemPrompt,
  normalizeSpellcheckOutput,
  validateSpellcheckInput,
} from '@/adapto/inbox/spellcheck/rules';

const t = getT('Api');

/**
 * POST /api/adapto/ai/spellcheck (agent+)
 *
 * Body: { text: string, conversation_id?: string }
 * Returns: { corrected: string, changed: boolean }
 *
 * Aplica correção ortográfica e gramatical usando o provedor de IA já
 * configurado na conta (BYO). Somente leitura: nunca envia mensagem.
 * Contabiliza tokens em `ai_usage_log` no modo `draft`.
 */
export async function POST(request: Request) {
  try {
    const { supabase, accountId, userId } = await requireRole('agent');
    await requireModule(accountId, 'ai_agents');

    const userLimit = checkRateLimit(
      `ai-spellcheck:${userId}`,
      RATE_LIMITS.aiDraft,
    );
    if (!userLimit.success) return rateLimitResponse(userLimit);

    const accountLimit = checkRateLimit(
      `ai-spellcheck-acct:${accountId}`,
      RATE_LIMITS.aiDraftAccount,
    );
    if (!accountLimit.success) return rateLimitResponse(accountLimit);

    const body = (await request.json().catch(() => null)) as {
      text?: unknown;
      conversation_id?: unknown;
    } | null;

    const validationError = validateSpellcheckInput(body?.text);
    if (validationError) {
      const message =
        validationError === 'too_long'
          ? t('edit.textTooLong', { max: SPELLCHECK_MAX_LENGTH })
          : t('edit.textRequired');
      return NextResponse.json(
        { error: message, code: `spellcheck_${validationError}` },
        { status: 400 },
      );
    }

    const originalText = (body!.text as string).trim();
    const conversationId =
      typeof body?.conversation_id === 'string' && body.conversation_id.trim()
        ? body.conversation_id.trim()
        : null;

    const config = await loadAiConfig(supabase, accountId).catch((err) => {
      console.error('[adapto/ai/spellcheck] loadAiConfig error:', err);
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

    const { text: rawOutput, usage } = await generateReply({
      config,
      systemPrompt: buildSpellcheckSystemPrompt(),
      messages: [{ role: 'user', content: originalText }],
    });

    const result = normalizeSpellcheckOutput(originalText, rawOutput);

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
      console.error('[adapto/ai/spellcheck] usage log skipped:', logErr);
    }

    return NextResponse.json(result);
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
