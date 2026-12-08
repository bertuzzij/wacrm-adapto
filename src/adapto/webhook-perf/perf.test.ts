import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'
import {
  buildWahaDedupKey,
  claimWahaMessageDedup,
  clearWahaMessageDedup,
  releaseWahaMessageDedup,
} from './dedup'
import {
  getCachedAccountIdByPhone,
  getCachedWhatsappConfigRows,
  invalidateWhatsappConfigCache,
} from './cache'
import {
  clearInteractivePromptFor,
  clearInteractivePromptTracker,
  markInteractivePromptSent,
  matchOpenPromptFast,
} from './open-prompt'
import { formatWebhookPerfLine } from './perf-log'
import { findExistingContactWithConversation } from './fast-lookup'

describe('webhook-perf/dedup', () => {
  beforeEach(() => {
    clearWahaMessageDedup()
  })

  it('reivindica a primeira entrega e rejeita a duplicata simultânea (message + message.any)', () => {
    let clock = 1_000
    const key = buildWahaDedupKey({
      session: 'default',
      messageId: 'false_5511999@c.us_3EB0ABC',
      fromMe: false,
    })

    expect(claimWahaMessageDedup(key, { now: () => clock })).toBe(true)
    expect(claimWahaMessageDedup(key, { now: () => clock + 50 })).toBe(false)

    // Após expirar o TTL, aceita novamente.
    clock += 61_000
    expect(claimWahaMessageDedup(key, { now: () => clock })).toBe(true)
  })

  it('permite retry imediato quando releaseWahaMessageDedup é chamado após falha', () => {
    const key = buildWahaDedupKey({
      session: 'default',
      messageId: 'false_123@lid_3EB0FAIL',
      fromMe: false,
    })

    expect(claimWahaMessageDedup(key)).toBe(true)
    releaseWahaMessageDedup(key)
    expect(claimWahaMessageDedup(key)).toBe(true)
  })
})

describe('webhook-perf/cache', () => {
  beforeEach(() => {
    invalidateWhatsappConfigCache()
  })

  it('cacheia whatsapp_config por phone_number_id e reaproveita entre waha-webhook e webhook', async () => {
    const eq = vi.fn().mockResolvedValue({
      data: [
        {
          account_id: 'acc-1',
          user_id: 'usr-1',
          access_token: 'enc',
          phone_number_id: '5511999999999',
          mirror_inbound_media: true,
        },
      ],
      error: null,
    })
    const db = {
      from: vi.fn().mockReturnValue({
        select: vi.fn().mockReturnValue({ eq }),
      }),
    } as unknown as SupabaseClient

    let clock = 10_000
    const accountId = await getCachedAccountIdByPhone(db, '5511999999999', {
      now: () => clock,
    })
    expect(accountId).toBe('acc-1')

    // Segunda leitura logo em seguida (webhook/route.ts) vem do cache (0 queries).
    const rows = await getCachedWhatsappConfigRows(db, '5511999999999', {
      now: () => clock + 100,
    })
    expect(rows.data).toHaveLength(1)
    expect(eq).toHaveBeenCalledTimes(1)

    // Após invalidação explícita, consulta novamente.
    invalidateWhatsappConfigCache('5511999999999')
    clock += 500
    await getCachedWhatsappConfigRows(db, '5511999999999', {
      now: () => clock,
    })
    expect(eq).toHaveBeenCalledTimes(2)
  })

  it('não cacheia erro nem resultado vazio', async () => {
    const eq = vi
      .fn()
      .mockResolvedValueOnce({ data: [], error: null })
      .mockResolvedValueOnce({
        data: [{ account_id: 'acc-1', user_id: 'u1', access_token: 'enc' }],
        error: null,
      })
    const db = {
      from: vi.fn().mockReturnValue({
        select: vi.fn().mockReturnValue({ eq }),
      }),
    } as unknown as SupabaseClient

    const first = await getCachedAccountIdByPhone(db, '5511888888888')
    expect(first).toBeNull()

    const second = await getCachedAccountIdByPhone(db, '5511888888888')
    expect(second).toBe('acc-1')
    expect(eq).toHaveBeenCalledTimes(2)
  })
})

describe('webhook-perf/open-prompt', () => {
  beforeEach(() => {
    clearInteractivePromptTracker()
  })

  function makeColdStartDb(hasActiveFlow: boolean) {
    const from = vi.fn((table: string) => ({
      select: vi.fn().mockReturnValue({
        eq: vi.fn().mockReturnValue({
          eq: vi.fn().mockReturnValue({
            limit: vi.fn().mockResolvedValue({
              data:
                table === 'flow_runs' && hasActiveFlow ? [{ id: 'run-1' }] : [],
              error: null,
            }),
          }),
        }),
      }),
    }))
    return { db: { from } as unknown as SupabaseClient, from }
  }

  it('casa resposta de menu rastreado em memória com ZERO consultas ao banco e consome depois', async () => {
    const { db, from } = makeColdStartDb(false)
    const fallbackLookup = vi.fn()

    markInteractivePromptSent('5511999990000@c.us', [
      { id: 'opt_sim', title: 'Sim' },
      { id: 'opt_nao', title: 'Não' },
    ], undefined, 'acc-1')

    const picked = await matchOpenPromptFast({
      db,
      accountId: 'acc-1',
      phone: '5511999990000',
      text: '1',
      fallbackLookup,
    })

    expect(picked).toEqual({ id: 'opt_sim', title: 'Sim' })
    expect(from).not.toHaveBeenCalled()
    expect(fallbackLookup).not.toHaveBeenCalled()

    // Segunda mensagem do cliente não dispara o mesmo prompt novamente.
    const second = await matchOpenPromptFast({
      db,
      accountId: 'acc-1',
      phone: '5511999990000',
      text: '1',
      fallbackLookup,
    })
    expect(second).toBeNull()
    expect(fallbackLookup).not.toHaveBeenCalled()
  })

  it('limpa o prompt quando o CRM envia uma mensagem comum depois', async () => {
    const { db } = makeColdStartDb(false)
    const fallbackLookup = vi.fn()

    markInteractivePromptSent('5511999990000', [{ id: 'opt_1', title: 'Agendar' }], undefined, 'acc-1')
    clearInteractivePromptFor('5511999990000', 'acc-1')

    const picked = await matchOpenPromptFast({
      db,
      accountId: 'acc-1',
      phone: '5511999990000',
      text: '1',
      fallbackLookup,
    })
    expect(picked).toBeNull()
    expect(fallbackLookup).not.toHaveBeenCalled()
  })

  it('pula fallback quando não há flows nem automações aguardando resposta', async () => {
    const { db, from } = makeColdStartDb(false)
    const fallbackLookup = vi.fn()

    const first = await matchOpenPromptFast({
      db,
      accountId: 'acc-1',
      phone: '5511911112222',
      text: 'Oi, tudo bem?',
      fallbackLookup,
    })
    expect(first).toBeNull()
    expect(fallbackLookup).not.toHaveBeenCalled()
    // Checou cold start 1x (2 tabelas em paralelo)
    expect(from).toHaveBeenCalledTimes(2)

    // Próxima mensagem de outro contato usa o cache de cold start -> 0 queries!
    const second = await matchOpenPromptFast({
      db,
      accountId: 'acc-1',
      phone: '5511933334444',
      text: 'Bom dia',
      fallbackLookup,
    })
    expect(second).toBeNull()
    expect(from).toHaveBeenCalledTimes(2)
    expect(fallbackLookup).not.toHaveBeenCalled()
  })

  it('usa fallbackLookup quando há execução ativa pré-restart no banco', async () => {
    const { db } = makeColdStartDb(true)
    const fallbackLookup = vi
      .fn()
      .mockResolvedValue([{ id: 'support', title: 'Suporte' }])

    const picked = await matchOpenPromptFast({
      db,
      accountId: 'acc-1',
      phone: '5511911112222',
      text: '1',
      fallbackLookup,
    })

    expect(picked).toEqual({ id: 'support', title: 'Suporte' })
    expect(fallbackLookup).toHaveBeenCalledTimes(1)
  })
})

describe('webhook-perf/perf-log', () => {
  it('formata métricas em uma linha compacta legível', () => {
    const line = formatWebhookPerfLine({
      messageId: 'false_5511999@c.us_3EB012345678',
      contentType: 'text',
      senderType: 'customer',
      waTimestampSec: 1700000000,
      wahaReceivedAtMs: 1700000000_650,
      webhookStartedAtMs: 1700000000_655,
      insertedAtMs: 1700000000_980,
      pushMs: 210,
    })

    expect(line).toContain('[waha-perf]')
    expect(line).toContain('type=text')
    expect(line).toContain('wa_to_srv=650ms')
    expect(line).toContain('bridge=5ms')
    expect(line).toContain('insert=325ms')
    expect(line).toContain('total_to_crm=330ms')
    expect(line).toContain('push=210ms')
  })
})

describe('webhook-perf/fast-lookup', () => {
  it('retorna contato e conversa canônica (mais antiga) numa única consulta', async () => {
    const inFn = vi.fn().mockResolvedValue({
      data: [
        {
          id: 'c-1',
          phone: '5511999990000',
          name: 'Maria',
          conversations: [
            { id: 'conv-new', account_id: 'acc-1', created_at: '2026-12-02T10:00:00Z' },
            { id: 'conv-old', account_id: 'acc-1', created_at: '2026-11-01T10:00:00Z' },
            { id: 'conv-other', account_id: 'acc-other', created_at: '2025-01-01T10:00:00Z' },
          ],
        },
      ],
      error: null,
    })
    const db = {
      from: vi.fn().mockReturnValue({
        select: vi.fn().mockReturnValue({
          eq: vi.fn().mockReturnValue({ in: inFn }),
        }),
      }),
    } as unknown as SupabaseClient

    const res = await findExistingContactWithConversation(
      db,
      'acc-1',
      '5511999990000',
      false,
    )

    expect(res?.contact.id).toBe('c-1')
    expect(res?.contact.conversations).toBeUndefined()
    expect(res?.conversation?.id).toBe('conv-old')
    expect(inFn).toHaveBeenCalledTimes(1)
  })
})
