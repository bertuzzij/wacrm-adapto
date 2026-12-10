// ============================================================
// Transcrição sob demanda, persistida.
//
// Antes, cada clique em "Transcrever" chamava a Groq de novo e o texto
// morria na resposta. As ferramentas de IA (Copilot, Resumo, rascunho,
// auto-reply) não enxergavam nada disso: um áudio era só `[Áudio]`.
//
// Aqui a transcrição é gravada em `messages.transcript` e reusada:
//   - se a linha já tem texto, devolve sem tocar na Groq;
//   - se ainda não tem, transcreve, grava e devolve.
//
// A IA chama `ensureMessageTranscript` ao montar o contexto, mas com
// TRANSCRIPT_CONCURRENCY limitado: um lote de áudios de uma vez viraria
// dezenas de chamadas simultâneas na chave da conta.
// ============================================================

import type { SupabaseClient } from '@supabase/supabase-js';
import {
  transcribeMessageAudio,
  type TranscriptionResult,
} from './transcribe-audio';

/** Quantos áudios sem transcrição uma análise converte por chamada. */
export const MAX_TRANSCRIPTS_PER_CONTEXT = 6;

/** Chamadas simultâneas à Groq quando uma análise encontra vários áudios. */
const TRANSCRIPT_CONCURRENCY = 2;

export interface TranscribableRow {
  id: string;
  media_url: string | null;
  media_type: string | null;
}

export interface EnsureTranscriptOptions {
  /** Orçamento total, em ms, para transcrever o lote. */
  budgetMs?: number;
}

/**
 * Garante a transcrição de UMA mensagem.
 *
 * Devolve `null` quando a mensagem não tem áudio, já não tem texto ou a
 * transcrição falhou (falha é silenciosa de propósito: a análise segue
 * com `[Áudio]` em vez de derrubar a tela do atendente).
 */
export async function ensureMessageTranscript(
  db: SupabaseClient,
  accountId: string,
  message: TranscribableRow,
  opts: { persist?: boolean } = {}
): Promise<string | null> {
  if (!message.media_url) return null;

  const { persist = true } = opts;

  try {
    const result: TranscriptionResult = await transcribeMessageAudio(
      accountId,
      message.media_url,
      message.media_type
    );

    const text = result.text.trim();
    if (!text) return null;

    if (persist) {
      // Qualquer coluna de texto que falhe aqui não pode custar a
      // transcrição que a IA está esperando: update best-effort.
      const { error } = await db
        .from('messages')
        .update({
          transcript: text,
          transcribed_at: new Date().toISOString(),
        })
        .eq('id', message.id);

      if (error) {
        console.error('[transcript] persist failed:', error.message);
      }
    }

    return text;
  } catch (err) {
    console.warn(
      '[transcript] skipped message',
      message.id,
      err instanceof Error ? err.message : err
    );
    return null;
  }
}

/**
 * Completa um conjunto de mensagens com transcrições.
 *
 * Recebe as linhas que a análise carregou e devolve um `Map` id → texto
 * para as que têm/tinha `transcript`. As que já vinham com texto no
 * banco não geram chamada.
 */
export async function ensureTranscriptsForRows(
  db: SupabaseClient,
  accountId: string,
  rows: (TranscribableRow & { transcript?: string | null })[],
  opts: EnsureTranscriptOptions = {}
): Promise<Map<string, string>> {
  const { budgetMs = 25_000 } = opts;
  const out = new Map<string, string>();
  if (rows.length === 0) return out;

  const pending: TranscribableRow[] = [];

  for (const row of rows) {
    const existing = row.transcript?.trim();
    if (existing) {
      out.set(row.id, existing);
      continue;
    }
    if (row.media_url) pending.push(row);
  }

  if (pending.length === 0) return out;

  const startedAt = Date.now();
  // As linhas chegam em ordem cronológica. Quando o teto corta o lote,
  // vale mais a fala recente — é ela que o atendente precisa entender
  // para responder agora — do que a primeira de um thread longo.
  const queue = pending.slice(-MAX_TRANSCRIPTS_PER_CONTEXT);

  // Concorrência fixa sem `Promise.all` de N: um thread com 40 áudios
  // não pode abrir 40 requisições simultâneas na Groq.
  for (let i = 0; i < queue.length; i += TRANSCRIPT_CONCURRENCY) {
    if (Date.now() - startedAt > budgetMs) break;

    const batch = queue.slice(i, i + TRANSCRIPT_CONCURRENCY);
    const texts = await Promise.all(
      batch.map((row) => ensureMessageTranscript(db, accountId, row))
    );

    for (let j = 0; j < batch.length; j += 1) {
      const text = texts[j];
      if (text) out.set(batch[j].id, text);
    }
  }

  return out;
}
