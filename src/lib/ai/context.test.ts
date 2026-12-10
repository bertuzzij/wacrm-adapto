import { describe, it, expect } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'
import { buildConversationContext } from './context'

/** Minimal fake matching the query chain in buildConversationContext:
 *  from().select().eq().in().order().limit() → { data, error }. */
function fakeDb(rows: unknown[]): SupabaseClient {
  const chain = {
    from: () => chain,
    select: () => chain,
    eq: () => chain,
    in: () => chain,
    order: () => chain,
    limit: () => Promise.resolve({ data: rows, error: null }),
  }
  return chain as unknown as SupabaseClient
}

/** Row shape the context query selects, with sane defaults. */
function row(overrides: Partial<Record<string, unknown>>) {
  return {
    id: `m-${Math.random().toString(36).slice(2)}`,
    sender_type: 'customer',
    content_type: 'text',
    content_text: null,
    media_url: null,
    media_type: null,
    transcript: null,
    ...overrides,
  }
}

describe('buildConversationContext', () => {
  it('maps sender_type to role and returns chronological order', async () => {
    // DB returns newest-first (created_at DESC); the fn reverses it.
    const rows = [
      row({ sender_type: 'customer', content_text: 'third' }),
      row({ sender_type: 'agent', content_text: 'second' }),
      row({ sender_type: 'customer', content_text: 'first' }),
    ]
    const out = await buildConversationContext(fakeDb(rows), 'conv-1')
    expect(out).toEqual([
      { role: 'user', content: 'first' },
      { role: 'assistant', content: 'second' },
      { role: 'user', content: 'third' },
    ])
  })

  it('treats bot messages as assistant', async () => {
    const out = await buildConversationContext(
      fakeDb([row({ sender_type: 'bot', content_text: 'auto reply' })]),
      'conv-1',
    )
    expect(out).toEqual([{ role: 'assistant', content: 'auto reply' }])
  })

  it('drops empty / whitespace-only messages', async () => {
    const out = await buildConversationContext(
      fakeDb([
        row({ content_text: '   ' }),
        row({ content_text: null }),
        row({ content_text: 'real' }),
      ]),
      'conv-1',
    )
    expect(out).toEqual([{ role: 'user', content: 'real' }])
  })

  it('uses the stored transcript for audio messages', async () => {
    const out = await buildConversationContext(
      fakeDb([
        row({
          sender_type: 'customer',
          content_type: 'audio',
          media_url: 'https://cdn.example/a.ogg',
          transcript: '  Quero saber o preço do plano anual.  ',
        }),
      ]),
      'conv-1',
    )
    expect(out).toEqual([
      { role: 'user', content: 'Quero saber o preço do plano anual.' },
    ])
  })

  it('keeps an untranscribed audio visible as a placeholder, without a key', async () => {
    // No accountId → no on-demand transcription; the model still learns
    // an audio exists so it can ask the agent to check it.
    const out = await buildConversationContext(
      fakeDb([
        row({
          sender_type: 'customer',
          content_type: 'audio',
          media_url: 'https://cdn.example/a.ogg',
        }),
      ]),
      'conv-1',
    )
    expect(out).toEqual([
      { role: 'user', content: '[Áudio sem transcrição]' },
    ])
  })
})
