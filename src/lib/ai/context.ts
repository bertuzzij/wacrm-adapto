import type { SupabaseClient } from '@supabase/supabase-js'
import type { ChatMessage } from './types'
import { aiContextMessageLimit } from './defaults'
import { ensureTranscriptsForRows } from './ensure-transcript'

interface DbMessage {
  id: string
  sender_type: 'customer' | 'agent' | 'bot'
  content_type: string
  content_text: string | null
  media_url: string | null
  media_type: string | null
  transcript: string | null
}

/** Colunas lidas em toda chamada: texto e áudio são o que a IA consome. */
const CONTEXT_COLUMNS =
  'id, sender_type, content_type, content_text, media_url, media_type, transcript'

const CONTEXT_CONTENT_TYPES = ['text', 'audio']

/** Rótulo para áudio que não pôde ser transcrito. */
const AUDIO_WITHOUT_TRANSCRIPT = '[Áudio sem transcrição]'

/**
 * Fetch the last N messages of a conversation and map them to the
 * provider-neutral chat shape. Customer messages become `user`; agent
 * and bot messages become `assistant`.
 *
 * Text messages use `content_text`. Audio messages use `transcript` —
 * the text the CRM already generated and cached for that row (migration
 * 101). Rows without one are transcribed on the way in, bounded so a
 * thread with 40 voice notes doesn't open 40 Whisper calls on the first
 * analysis. When transcription isn't possible the audio still appears
 * as `[Áudio sem transcrição]`, so the model knows a voice message
 * exists without inventing what it said.
 *
 * Media, templates and interactive messages are excluded — they carry
 * no text to model beyond a label.
 *
 * Ordered oldest-first (chronological) so the transcript reads
 * naturally and the most recent customer message lands last.
 *
 * `opts.accountId` enables the on-demand transcription (it's what lets
 * the caller's provider key be decrypted). Without it — e.g. a caller
 * that only has the conversation — audio rows render with the
 * placeholder instead.
 */
export async function buildConversationContext(
  db: SupabaseClient,
  conversationId: string,
  limit: number = aiContextMessageLimit(),
  opts: { accountId?: string } = {},
): Promise<ChatMessage[]> {
  const { data, error } = await db
    .from('messages')
    .select(CONTEXT_COLUMNS)
    .eq('conversation_id', conversationId)
    .in('content_type', CONTEXT_CONTENT_TYPES)
    .order('created_at', { ascending: false })
    .limit(limit)

  if (error) throw error

  const rows = ((data ?? []) as unknown as DbMessage[]).reverse()

  if (opts.accountId) {
    const transcripts = await ensureTranscriptsForRows(
      db,
      opts.accountId,
      rows,
    )
    for (const row of rows) {
      const text = transcripts.get(row.id)
      if (text) row.transcript = text
    }
  }

  const out: ChatMessage[] = []
  for (const row of rows) {
    const text =
      row.content_type === 'audio'
        ? row.transcript?.trim() || AUDIO_WITHOUT_TRANSCRIPT
        : row.content_text?.trim()

    if (!text) continue

    out.push({
      role: row.sender_type === 'customer' ? 'user' : 'assistant',
      content: text,
    })
  }

  return out
}
