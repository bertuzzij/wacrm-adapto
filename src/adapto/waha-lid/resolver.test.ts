import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import { clearLidMemoryCache, resolveWahaPhone } from './resolver';

function makeMockDb(cachedPhone: string | null = null) {
  const upsert = vi.fn().mockResolvedValue({ error: null });
  const maybeSingle = vi.fn().mockResolvedValue({
    data: cachedPhone ? { phone: cachedPhone } : null,
    error: null,
  });
  const eq2 = vi.fn().mockReturnValue({ maybeSingle });
  const eq1 = vi.fn().mockReturnValue({ eq: eq2 });
  const select = vi.fn().mockReturnValue({ eq: eq1 });
  const from = vi.fn().mockReturnValue({ upsert, select });
  return {
    db: { from } as unknown as SupabaseClient,
    upsert,
    select,
  };
}

describe('resolveWahaPhone', () => {
  beforeEach(() => {
    clearLidMemoryCache();
  });

  it('Camada 1: resolve via SenderAlt sem chamar WAHA e alimenta o cache waha_lid_map', async () => {
    const { db, upsert } = makeMockDb();
    const wahaLookup = vi.fn();

    const res = await resolveWahaPhone({
      db,
      accountId: 'acc-1',
      chatId: '25229342556178@lid',
      payload: {
        from: '25229342556178@lid',
        _data: {
          Info: {
            SenderAlt: '554991559280:0@s.whatsapp.net',
          },
        },
      },
      direction: 'inbound',
      myPhone: '5511000000009',
      wahaLookup,
    });

    expect(res.phone).toBe('554991559280');
    expect(res.resolvedVia).toBe('payload');
    expect(wahaLookup).not.toHaveBeenCalled();
    expect(upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        account_id: 'acc-1',
        lid: '25229342556178@lid',
        phone: '554991559280',
        source: 'payload',
      }),
      { onConflict: 'account_id,lid' },
    );
  });

  it('Camada 2: resolve via cache local quando payload não tem SenderAlt (túnel fora do ar)', async () => {
    const { db } = makeMockDb('5511977776666');
    const wahaLookup = vi.fn();

    const res = await resolveWahaPhone({
      db,
      accountId: 'acc-1',
      chatId: '25229342556178@lid',
      payload: { from: '25229342556178@lid' },
      direction: 'inbound',
      wahaLookup,
    });

    expect(res.phone).toBe('5511977776666');
    expect(res.resolvedVia).toBe('cache');
    expect(res.diagnostics.cacheHit).toBe(true);
    expect(wahaLookup).not.toHaveBeenCalled();
  });

  it('Camada 3: faz retry em erro transitório (timeout/502) e resolve na 2ª tentativa', async () => {
    const { db, upsert } = makeMockDb(null);
    const wahaLookup = vi
      .fn()
      .mockResolvedValueOnce({
        ok: false,
        code: 'timeout',
        detail: 'Timeout after 5000ms',
        retryable: true,
      })
      .mockResolvedValueOnce({
        ok: true,
        phone: '5511988885555',
      });
    const sleep = vi.fn().mockResolvedValue(undefined);

    const res = await resolveWahaPhone({
      db,
      accountId: 'acc-1',
      chatId: '25229342556178@lid',
      payload: { from: '25229342556178@lid' },
      direction: 'inbound',
      wahaLookup,
      sleep,
    });

    expect(res.phone).toBe('5511988885555');
    expect(res.resolvedVia).toBe('waha_api');
    expect(res.diagnostics.wahaAttempts).toBe(2);
    expect(sleep).toHaveBeenCalledTimes(1);
    expect(upsert).toHaveBeenCalledTimes(1);
  });

  it('Camada 4: retorna diagnóstico detalhado quando todas as camadas falham', async () => {
    const { db } = makeMockDb(null);
    const wahaLookup = vi.fn().mockResolvedValue({
      ok: false,
      code: 'unreachable',
      detail: 'fetch failed',
      retryable: true,
    });
    const sleep = vi.fn().mockResolvedValue(undefined);

    const res = await resolveWahaPhone({
      db,
      accountId: 'acc-1',
      chatId: '25229342556178@lid',
      payload: { from: '25229342556178@lid' },
      direction: 'inbound',
      wahaLookup,
      sleep,
    });

    expect(res.phone).toBeNull();
    expect(res.diagnostics.wahaAttempts).toBe(3);
    expect(res.failure?.code).toBe('waha_unreachable');
    expect(res.failure?.message).toContain('WAHA');
  });

  it('não faz retry quando WAHA retorna not_found (404)', async () => {
    const { db } = makeMockDb(null);
    const wahaLookup = vi.fn().mockResolvedValue({
      ok: false,
      code: 'not_found',
      httpStatus: 404,
      retryable: false,
    });
    const sleep = vi.fn().mockResolvedValue(undefined);

    const res = await resolveWahaPhone({
      db,
      accountId: 'acc-1',
      chatId: '25229342556178@lid',
      payload: { from: '25229342556178@lid' },
      direction: 'inbound',
      wahaLookup,
      sleep,
    });

    expect(res.phone).toBeNull();
    expect(res.diagnostics.wahaAttempts).toBe(1);
    expect(sleep).not.toHaveBeenCalled();
    expect(res.failure?.code).toBe('lid_not_found');
  });

  it('evita UPSERT repetido e resolve Camada 2 em memória sem tocar no Supabase', async () => {
    const { db, upsert, select } = makeMockDb(null);
    const wahaLookup = vi.fn();

    // 1ª mensagem: aprende LID -> telefone via payload e grava 1x no banco.
    await resolveWahaPhone({
      db,
      accountId: 'acc-1',
      chatId: '99999999999999@lid',
      payload: {
        from: '99999999999999@lid',
        _data: { Info: { SenderAlt: '5511987654321@s.whatsapp.net' } },
      },
      direction: 'inbound',
      wahaLookup,
    });
    expect(upsert).toHaveBeenCalledTimes(1);

    // 2ª mensagem do mesmo contato com SenderAlt: memória já sabe -> 0 UPSERTs!
    await resolveWahaPhone({
      db,
      accountId: 'acc-1',
      chatId: '99999999999999@lid',
      payload: {
        from: '99999999999999@lid',
        _data: { Info: { SenderAlt: '5511987654321@s.whatsapp.net' } },
      },
      direction: 'inbound',
      wahaLookup,
    });
    expect(upsert).toHaveBeenCalledTimes(1);

    // 3ª mensagem sem SenderAlt: resolve em 0ms pela memória -> 0 SELECTs!
    const fromMem = await resolveWahaPhone({
      db,
      accountId: 'acc-1',
      chatId: '99999999999999@lid',
      payload: { from: '99999999999999@lid' },
      direction: 'inbound',
      wahaLookup,
    });
    expect(fromMem.phone).toBe('5511987654321');
    expect(fromMem.resolvedVia).toBe('cache');
    expect(select).not.toHaveBeenCalled();
    expect(wahaLookup).not.toHaveBeenCalled();
  });
});
