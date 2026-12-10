import { NextResponse } from 'next/server';
import { requireRole, toErrorResponse } from '@/lib/auth/account';
import {
  checkRateLimit,
  rateLimitResponse,
  RATE_LIMITS,
} from '@/lib/rate-limit';
import { getT } from '@/lib/i18n/translate';
import { ensureMessageTranscript } from '@/lib/ai/ensure-transcript';
import { AiError } from '@/lib/ai/types';

const t = getT('Api');

/**
 * POST /api/whatsapp/transcribe
 *
 * Body: { message_id: <internal UUID> }
 *
 * Transcreve o áudio de uma mensagem usando a Groq configurada na conta
 * (provider openai_compatible + base_url api.groq.com).
 *
 * A transcrição é GRAVADA em `messages.transcript` (migration 101): a
 * bolha de todo mundo passa a mostrá-la e a IA passa a ler o áudio. Uma
 * segunda chamada devolve o texto salvo sem gastar outra requisição.
 */
export async function POST(request: Request) {
  try {
    const { supabase, accountId, userId } = await requireRole('agent');

    const limit = checkRateLimit(`transcribe:${userId}`, RATE_LIMITS.aiDraft);
    if (!limit.success) {
      return rateLimitResponse(limit);
    }

    const body = (await request.json()) as { message_id?: string };
    if (!body.message_id) {
      return NextResponse.json(
        { error: t('transcribe.idRequired') },
        { status: 400 },
      );
    }

    const { data: message, error: msgError } = await supabase
      .from('messages')
      .select('id, content_type, media_url, media_type, transcript')
      .eq('id', body.message_id)
      .maybeSingle();

    if (msgError || !message) {
      return NextResponse.json(
        { error: t('transcribe.messageNotFound') },
        { status: 404 },
      );
    }

    if (message.content_type !== 'audio' || !message.media_url) {
      return NextResponse.json(
        { error: t('transcribe.notAudio') },
        { status: 400 },
      );
    }

    // Já transcrito antes: devolve o texto salvo sem chamar a Groq.
    const saved = (
      message as { transcript?: string | null }
    ).transcript?.trim();
    if (saved) {
      return NextResponse.json({ text: saved, durationMs: 0 });
    }

    try {
      // O helper grava `transcript` na própria linha — a partir daqui a
      // bolha, o Copilot e o Resumo leem o mesmo texto.
      const text = await ensureMessageTranscript(supabase, accountId, message);
      if (!text) {
        return NextResponse.json(
          { error: t('transcribe.failed') },
          { status: 400 },
        );
      }
      return NextResponse.json({ text, durationMs: 0 });
    } catch (err) {
      if (err instanceof AiError) {
        // Erros conhecidos têm mensagem pronta para a UI.
        return NextResponse.json({ error: err.message }, { status: 400 });
      }
      throw err;
    }
  } catch (error) {
    console.error('Error in WhatsApp transcribe:', error);
    return toErrorResponse(error);
  }
}
