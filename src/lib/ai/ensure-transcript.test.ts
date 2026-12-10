import { describe, expect, it, vi, beforeEach } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';

const transcribe = vi.fn();

vi.mock('./transcribe-audio', () => ({
  transcribeMessageAudio: (...args: unknown[]) => transcribe(...args),
}));

// Import depois do mock para o módulo pegar a implementação falsa.
const { ensureMessageTranscript, ensureTranscriptsForRows } =
  await import('./ensure-transcript');

/** Chain mínima para `.from().update().eq()`. */
function fakeDb(updateError: { message: string } | null = null) {
  const calls: { table?: string; payload?: unknown; id?: string }[] = [];
  const chain = {
    from(table: string) {
      calls.push({ table });
      return chain;
    },
    update(payload: unknown) {
      calls[calls.length - 1].payload = payload;
      return chain;
    },
    eq(_column: string, id: string) {
      calls[calls.length - 1].id = id;
      return Promise.resolve({ error: updateError });
    },
  };
  return { db: chain as unknown as SupabaseClient, calls };
}

beforeEach(() => {
  transcribe.mockReset();
});

describe('ensureMessageTranscript', () => {
  it('transcreve e grava o texto na linha', async () => {
    transcribe.mockResolvedValue({
      text: '  Olá, quero um orçamento.  ',
      durationMs: 900,
    });
    const { db, calls } = fakeDb();

    const text = await ensureMessageTranscript(db, 'acct-1', {
      id: 'm-1',
      media_url: 'https://cdn/x.ogg',
      media_type: 'audio/ogg',
    });

    expect(text).toBe('Olá, quero um orçamento.');
    expect(transcribe).toHaveBeenCalledWith(
      'acct-1',
      'https://cdn/x.ogg',
      'audio/ogg'
    );
    expect(calls[0].payload).toMatchObject({
      transcript: 'Olá, quero um orçamento.',
    });
    expect(calls[0].id).toBe('m-1');
  });

  it('devolve null sem áudio, sem chamar a Groq', async () => {
    const { db } = fakeDb();
    const text = await ensureMessageTranscript(db, 'acct-1', {
      id: 'm-2',
      media_url: null,
      media_type: null,
    });
    expect(text).toBeNull();
    expect(transcribe).not.toHaveBeenCalled();
  });

  it('engole falha de transcrição em vez de derrubar a chamada', async () => {
    transcribe.mockRejectedValue(new Error('groq fora'));
    const { db } = fakeDb();
    const text = await ensureMessageTranscript(db, 'acct-1', {
      id: 'm-3',
      media_url: 'https://cdn/y.ogg',
      media_type: 'audio/ogg',
    });
    expect(text).toBeNull();
  });

  it('devolve o texto mesmo quando a gravação falha', async () => {
    transcribe.mockResolvedValue({ text: 'texto ok', durationMs: 100 });
    const { db } = fakeDb({ message: 'rls negou' });
    const text = await ensureMessageTranscript(db, 'acct-1', {
      id: 'm-4',
      media_url: 'https://cdn/z.ogg',
      media_type: 'audio/ogg',
    });
    expect(text).toBe('texto ok');
  });
});

describe('ensureTranscriptsForRows', () => {
  it('não chama a Groq para linhas que já têm transcrição', async () => {
    const { db } = fakeDb();
    const out = await ensureTranscriptsForRows(db, 'acct-1', [
      {
        id: 'a',
        media_url: 'https://cdn/a.ogg',
        media_type: null,
        transcript: 'já tem',
      },
    ]);
    expect(out.get('a')).toBe('já tem');
    expect(transcribe).not.toHaveBeenCalled();
  });

  it('transcreve só as mensagens sem texto', async () => {
    transcribe.mockResolvedValue({ text: 'nova', durationMs: 100 });
    const { db } = fakeDb();
    const out = await ensureTranscriptsForRows(db, 'acct-1', [
      {
        id: 'a',
        media_url: 'https://cdn/a.ogg',
        media_type: null,
        transcript: 'antiga',
      },
      {
        id: 'b',
        media_url: 'https://cdn/b.ogg',
        media_type: null,
        transcript: null,
      },
    ]);
    expect(out.get('a')).toBe('antiga');
    expect(out.get('b')).toBe('nova');
    expect(transcribe).toHaveBeenCalledTimes(1);
  });

  it('prioriza os áudios mais recentes quando o teto corta o lote', async () => {
    transcribe.mockImplementation(async (_acct: string, url: string) => ({
      text: `texto de ${url}`,
      durationMs: 1,
    }));
    const { db } = fakeDb();

    // 10 áudios sem texto, em ordem cronológica, teto de 6.
    const rows = Array.from({ length: 10 }, (_, i) => ({
      id: `m-${i}`,
      media_url: `https://cdn/${i}.ogg`,
      media_type: null,
      transcript: null,
    }));

    const out = await ensureTranscriptsForRows(db, 'acct-1', rows);

    expect(transcribe).toHaveBeenCalledTimes(6);
    // Os quatro primeiros (mais antigos) ficam de fora.
    expect(out.has('m-0')).toBe(false);
    expect(out.has('m-3')).toBe(false);
    expect(out.get('m-4')).toBe('texto de https://cdn/4.ogg');
    expect(out.get('m-9')).toBe('texto de https://cdn/9.ogg');
  });

  it('ignora linhas sem media_url', async () => {
    const { db } = fakeDb();
    const out = await ensureTranscriptsForRows(db, 'acct-1', [
      { id: 'a', media_url: null, media_type: null, transcript: null },
    ]);
    expect(out.size).toBe(0);
    expect(transcribe).not.toHaveBeenCalled();
  });
});
