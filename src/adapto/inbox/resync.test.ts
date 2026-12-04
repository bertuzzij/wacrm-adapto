import { describe, expect, it, vi } from 'vitest'
import {
  buildResyncWebhookEnvelope,
  resolveWahaChatIdForContact,
  runConversationResync,
  selectMissingWahaMessages,
} from './resync'

describe('inbox/resync', () => {
  it('resolve chatId para contato individual e para grupo', () => {
    expect(resolveWahaChatIdForContact('5511999990000')).toBe('5511999990000@c.us')
    expect(resolveWahaChatIdForContact('+55 (11) 99999-0000')).toBe('5511999990000@c.us')
    expect(resolveWahaChatIdForContact('group:1203630123456@g.us')).toBe('1203630123456@g.us')
    expect(resolveWahaChatIdForContact('')).toBeNull()
  })

  it('filtra mensagens já existentes (incluindo variante com participante) e ordena cronologicamente', () => {
    const wahaMessages = [
      { id: 'false_5511999@c.us_NEW2', timestamp: 200, body: 'segunda' },
      { id: 'false_120363@g.us_EXIST1_5511888@c.us', timestamp: 150, body: 'já existe' },
      { id: 'false_5511999@c.us_NEW1', timestamp: 100, body: 'primeira' },
      { id: 'false_5511999@c.us_EMPTY', timestamp: 120, body: '   ' },
    ]
    const existing = new Set(['false_120363@g.us_EXIST1'])

    const missing = selectMissingWahaMessages(wahaMessages, existing)
    expect(missing.map((m) => m.id)).toEqual([
      'false_5511999@c.us_NEW1',
      'false_5511999@c.us_NEW2',
    ])
  })

  it('preenche `to` em mensagens fromMe individuais quando ausente', () => {
    const env = buildResyncWebhookEnvelope({
      session: 'default',
      myPhone: '5511000000000',
      chatId: '5511999990000@c.us',
      message: {
        id: 'true_5511999990000@c.us_ABC1',
        fromMe: true,
        body: 'oi do celular',
      },
    })

    expect(env.event).toBe('message.any')
    expect((env.payload as { to?: string }).to).toBe('5511999990000@c.us')
  })

  it('contabiliza checked, recovered, skipped e failed corretamente', async () => {
    const ingest = vi
      .fn()
      .mockResolvedValueOnce(true)
      .mockResolvedValueOnce(false)

    const result = await runConversationResync({
      wahaMessages: [
        { id: 'false_5511999@c.us_OLD', timestamp: 10, body: 'velha' },
        { id: 'false_5511999@c.us_M1', timestamp: 20, body: 'perdida 1' },
        { id: 'false_5511999@c.us_M2', timestamp: 30, body: 'perdida 2' },
      ],
      existingMessageIds: new Set(['false_5511999@c.us_OLD']),
      session: 'default',
      myPhone: '5511000000000',
      chatId: '5511999990000@c.us',
      ingest,
    })

    expect(result).toEqual({
      checked: 3,
      recovered: 1,
      skipped: 1,
      failed: 1,
    })
    expect(ingest).toHaveBeenCalledTimes(2)
  })
})
