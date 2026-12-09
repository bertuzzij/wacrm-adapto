import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  webhookPost: vi.fn(),
  dbFrom: vi.fn(),
  fetchGroupName: vi.fn(),
  findExistingContact: vi.fn(),
}))

vi.mock('@/app/api/whatsapp/webhook/route', () => ({
  POST: h.webhookPost,
}))

vi.mock('./server', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./server')>()
  return {
    ...actual,
    gatewayDb: () => ({ from: h.dbFrom }),
  }
})

vi.mock('./astracalls', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./astracalls')>()
  return {
    ...actual,
    fetchAstraGroupName: h.fetchGroupName,
  }
})

vi.mock('@/lib/contacts/dedupe', () => ({
  findExistingContact: h.findExistingContact,
}))

import { clearInteractivePromptFor, markInteractivePromptSent } from '@/adapto/webhook-perf/open-prompt'
import { parseAstraEvent, processAstraEvent } from './events'
import type { GatewayBinding } from './server'

const BINDING: GatewayBinding = {
  account_id: 'acct-1',
  active_gateway: 'astracalls',
  astra_session_id: 'sess-1',
}

function makeChain(result: { data: unknown; error: unknown }) {
  const chain: Record<string, unknown> = {}
  for (const method of ['select', 'eq', 'neq', 'like', 'or', 'order', 'limit', 'update', 'upsert']) {
    chain[method] = vi.fn(() => chain)
  }
  chain.maybeSingle = vi.fn(async () => result)
  chain.then = (resolve: (v: unknown) => void) => resolve(result)
  return chain
}

beforeEach(() => {
  process.env.META_APP_SECRET = 'test-meta-secret'
  h.webhookPost.mockReset().mockResolvedValue(new Response(JSON.stringify({ ok: true }), { status: 200 }))
  h.fetchGroupName.mockReset().mockResolvedValue('Grupo Vendas')
  h.findExistingContact.mockReset().mockResolvedValue(null)
  h.dbFrom.mockReset().mockImplementation((table: string) => {
    if (table === 'whatsapp_config') {
      return makeChain({ data: { phone_number_id: '5511999990000' }, error: null })
    }
    if (table === 'waha_lid_map') {
      return makeChain({ data: { phone: '5511988887777' }, error: null })
    }
    return makeChain({ data: [], error: null })
  })
  clearInteractivePromptFor('5511988887777')
})

afterEach(() => {
  vi.restoreAllMocks()
})

async function forwardedBody() {
  expect(h.webhookPost).toHaveBeenCalledTimes(1)
  const req = h.webhookPost.mock.calls[0][0] as Request
  const json = await req.json()
  return {
    headers: req.headers,
    entry: json.entry[0],
    value: json.entry[0].changes[0].value,
  }
}

describe('parseAstraEvent', () => {
  it('parses valid Standard Webhooks envelope and rejects malformed payloads', () => {
    const valid = parseAstraEvent(JSON.stringify({
      type: 'message',
      timestamp: '2026-12-07T12:00:00Z',
      data: { session: 'sess_1', id: 'm1' },
    }))
    expect(valid?.data.session).toBe('sess_1')

    expect(parseAstraEvent('not json')).toBeNull()
    expect(parseAstraEvent(JSON.stringify({ type: 'message', timestamp: '2026-12-07T12:00:00Z', data: { session: '../bad' } }))).toBeNull()
    expect(parseAstraEvent(JSON.stringify({ type: 123, timestamp: '2026-12-07T12:00:00Z', data: { session: 'sess_1' } }))).toBeNull()
  })
})

describe('processAstraEvent — inbound messages, LID, groups, media, interactive', () => {
  it('normalizes 1:1 inbound text with @lid (including device suffix) via chatPhone and persists LID mapping', async () => {
    const upsertSpy = vi.fn(() => makeChain({ data: null, error: null }))
    h.dbFrom.mockImplementation((table: string) => {
      if (table === 'whatsapp_config') return makeChain({ data: { phone_number_id: '5511999990000' }, error: null })
      if (table === 'waha_lid_map') return { upsert: upsertSpy, select: vi.fn(() => makeChain({ data: null, error: null })) }
      return makeChain({ data: [], error: null })
    })

    await processAstraEvent({
      type: 'message',
      timestamp: '2026-12-07T12:00:00Z',
      data: {
        session: 'sess-1',
        id: '3EB0TEXT1',
        chat: '60838698344603:2@lid',
        sender: '60838698344603:2@lid',
        chatPhone: '5511988887777',
        pushName: 'Maria',
        fromMe: false,
        type: 'text',
        text: 'Olá!',
        timestamp: 1_765_000_000_000,
        quotedMessageId: '3EB0ORIG',
      },
    }, BINDING, 'deliv-1')

    expect(upsertSpy).toHaveBeenCalledWith(
      { account_id: 'acct-1', lid: '60838698344603@lid', phone: '5511988887777' },
      { onConflict: 'account_id,lid' },
    )
    const { entry, value, headers } = await forwardedBody()
    expect(entry.id).toBe('astracalls')
    expect(headers.get('x-hub-signature-256')).toMatch(/^sha256=[a-f0-9]{64}$/)
    expect(value.contacts[0]).toEqual({ wa_id: '5511988887777', profile: { name: 'Maria' } })
    expect(value.messages[0]).toMatchObject({
      id: '3EB0TEXT1',
      from: '5511988887777',
      type: 'text',
      text: { body: 'Olá!' },
      context: { id: '3EB0ORIG' },
    })
  })

  it('normalizes group messages with author metadata and fetched group name', async () => {
    await processAstraEvent({
      type: 'message',
      timestamp: '2026-12-07T12:00:00Z',
      data: {
        session: 'sess-1',
        id: '3EB0GRP1',
        chat: '120363000000000001@g.us',
        sender: '60838698344603@lid',
        senderPhone: '5511977776666',
        pushName: 'Carlos',
        fromMe: false,
        isGroup: true,
        type: 'text',
        text: 'Bom dia equipe',
        timestamp: 1_765_000_000_000,
      },
    }, BINDING, 'deliv-grp')

    const { value } = await forwardedBody()
    expect(h.fetchGroupName).toHaveBeenCalledWith('sess-1', '120363000000000001@g.us')
    expect(value.contacts[0]).toEqual({
      wa_id: 'group:120363000000000001@g.us',
      profile: { name: 'Grupo Vendas' },
    })
    expect(value.messages[0]).toMatchObject({
      from: 'group:120363000000000001@g.us',
      author_name: 'Carlos',
      author_wa_id: '60838698344603@lid',
      author_phone: '5511977776666',
    })
  })

  it('unwraps viewOnceMessageV2 and documentWithCaptionMessage media payloads', async () => {
    await processAstraEvent({
      type: 'message',
      timestamp: '2026-12-07T12:00:00Z',
      data: {
        session: 'sess-1',
        id: '3EB0DOC1',
        chat: '5511988887777@s.whatsapp.net',
        sender: '5511988887777@s.whatsapp.net',
        fromMe: false,
        type: 'document',
        text: 'Segue contrato',
        timestamp: 1_765_000_000_000,
        raw: {
          documentWithCaptionMessage: {
            message: {
              documentMessage: {
                mimetype: 'application/pdf',
                fileName: 'contrato.pdf',
              },
            },
          },
        },
      },
    }, BINDING, 'deliv-doc')

    const { value } = await forwardedBody()
    expect(value.messages[0].type).toBe('document')
    expect(value.messages[0].document).toMatchObject({
      mime_type: 'application/pdf',
      filename: 'contrato.pdf',
      caption: 'Segue contrato',
    })
    expect(value.messages[0].document.id).toMatch(/^astra_/)
  })

  it('converts typed reply to open interactive prompt into button_reply scoped per account (no cross-tenant leak)', async () => {
    // Prompt sent by ANOTHER account must NOT hijack acct-1
    markInteractivePromptSent('5511988887777', [
      { id: 'other_opt', title: 'Outra conta' },
    ], undefined, 'acct-other')

    await processAstraEvent({
      type: 'message',
      timestamp: '2026-12-07T12:00:00Z',
      data: {
        session: 'sess-1',
        id: '3EB0ANS0',
        chat: '5511988887777@s.whatsapp.net',
        sender: '5511988887777@s.whatsapp.net',
        fromMe: false,
        type: 'text',
        text: '1',
        timestamp: 1_765_000_000_000,
      },
    }, BINDING, 'deliv-ans0')
    expect((await forwardedBody()).value.messages[0]).toMatchObject({ type: 'text', text: { body: '1' } })

    h.webhookPost.mockClear()
    markInteractivePromptSent('5511988887777', [
      { id: 'opt_yes', title: 'Sim' },
      { id: 'opt_no', title: 'Não' },
    ], undefined, 'acct-1')

    await processAstraEvent({
      type: 'message',
      timestamp: '2026-12-07T12:00:00Z',
      data: {
        session: 'sess-1',
        id: '3EB0ANS1',
        chat: '5511988887777@s.whatsapp.net',
        sender: '5511988887777@s.whatsapp.net',
        fromMe: false,
        type: 'text',
        text: '1',
        timestamp: 1_765_000_000_000,
      },
    }, BINDING, 'deliv-ans')

    const { value } = await forwardedBody()
    expect(value.messages[0]).toMatchObject({
      type: 'interactive',
      interactive: {
        type: 'button_reply',
        button_reply: { id: 'opt_yes', title: 'Sim' },
      },
    })
  })

  it('unwraps ephemeralMessage and supports Go/whatsmeow uppercase interactive IDs', async () => {
    await processAstraEvent({
      type: 'message',
      timestamp: '2026-12-07T12:00:00Z',
      data: {
        session: 'sess-1',
        id: '3EB0EPH1',
        chat: '5511988887777@s.whatsapp.net',
        sender: '5511988887777@s.whatsapp.net',
        fromMe: false,
        type: 'text',
        text: 'Confirmar',
        timestamp: 1_765_000_000_000,
        raw: {
          ephemeralMessage: {
            message: {
              buttonsResponseMessage: {
                selectedButtonID: 'btn_confirm',
              },
            },
          },
        },
      },
    }, BINDING, 'deliv-eph')

    const { value } = await forwardedBody()
    expect(value.messages[0]).toMatchObject({
      type: 'interactive',
      interactive: {
        type: 'button_reply',
        button_reply: { id: 'btn_confirm', title: 'Confirmar' },
      },
    })
  })

  it.each(['reaction', 'message'])(
    'handles an unmapped LID for a %s without forwarding it to the inbox',
    async (type) => {
      h.dbFrom.mockImplementation((table: string) => makeChain({
        data: table === 'whatsapp_config' ? { phone_number_id: '5511999990000' } : null,
        error: null,
      }))

      const delivery = processAstraEvent({
        type,
        timestamp: '2026-12-07T12:00:00Z',
        data: {
          session: 'sess-1',
          chat: '60838698344603@lid',
          id: '3EB0EVENT1',
          messageId: '3EB0ORIG',
        },
      }, BINDING, 'deliv-unmapped-lid')

      if (type === 'reaction') {
        await expect(delivery).resolves.toBeUndefined()
      } else {
        await expect(delivery).rejects.toThrow('Evento sem vínculo com um telefone do WhatsApp.')
      }
      expect(h.dbFrom).toHaveBeenCalledWith('waha_lid_map')
      expect(h.webhookPost).not.toHaveBeenCalled()
    },
  )

  it('forwards a reaction when the chat LID maps to a phone', async () => {
    await processAstraEvent({
      type: 'reaction',
      timestamp: '2026-12-07T12:00:00Z',
      data: {
        session: 'sess-1',
        chat: '60838698344603@lid',
        id: '3EB0REACTION1',
        messageId: '3EB0ORIG',
        emoji: '👍',
      },
    }, BINDING, 'deliv-mapped-reaction')

    const { value } = await forwardedBody()
    expect(value.messages[0]).toMatchObject({
      from: '5511988887777',
      type: 'reaction',
      reaction: { message_id: '3EB0ORIG', emoji: '👍' },
    })
  })

  it('forwards receipts (delivered/read) and ignores self reactions', async () => {
    await processAstraEvent({
      type: 'receipt',
      timestamp: '2026-12-07T12:00:00Z',
      data: {
        session: 'sess-1',
        chat: '5511988887777@s.whatsapp.net',
        type: 'read',
        ids: ['3EB0M1', '3EB0M2'],
        timestamp: 1_765_000_000_000,
      },
    }, BINDING, 'deliv-rcpt')

    const { value } = await forwardedBody()
    expect(value.statuses).toHaveLength(2)
    expect(value.statuses[0]).toMatchObject({ id: '3EB0M1', status: 'read' })

    h.webhookPost.mockClear()
    await processAstraEvent({
      type: 'reaction',
      timestamp: '2026-12-07T12:00:00Z',
      data: {
        session: 'sess-1',
        chat: '5511988887777@s.whatsapp.net',
        reactor: '60838698344603@lid',
        fromMe: true,
        messageId: '3EB0M1',
        emoji: '👍',
        timestamp: 1_765_000_000_000,
      },
    }, BINDING, 'deliv-react-self')
    expect(h.webhookPost).not.toHaveBeenCalled()
  })

  it('handles edits on legacy WAHA message IDs via escaped suffix fallback and updates preview', async () => {
    const updateMsg = vi.fn(() => makeChain({ data: [{ id: 'row-1' }], error: null }))
    const updateConv = vi.fn(() => makeChain({ data: null, error: null }))
    let messageSelectCalls = 0
    h.dbFrom.mockImplementation((table: string) => {
      if (table === 'whatsapp_config') return makeChain({ data: { phone_number_id: '5511999990000' }, error: null })
      if (table === 'messages') {
        return {
          select: vi.fn(() => {
            messageSelectCalls += 1
            // 1st call: exact .eq('message_id', id) returns empty
            if (messageSelectCalls === 1) return makeChain({ data: [], error: null })
            // 2nd call: legacy suffix/4-segment fallback returns match with message_id
            if (messageSelectCalls === 2) {
              return makeChain({
                data: [{
                  id: 'row-1',
                  message_id: 'true_120363@g.us_3EB0LEG_5511@c.us',
                  conversation_id: 'conv-1',
                  content_type: 'text',
                  interactive_payload: null,
                }],
                error: null,
              })
            }
            // 3rd call: latest message check
            return makeChain({ data: { id: 'row-1' }, error: null })
          }),
          update: updateMsg,
        }
      }
      if (table === 'conversations') {
        return { update: updateConv }
      }
      return makeChain({ data: [], error: null })
    })

    await processAstraEvent({
      type: 'message',
      timestamp: '2026-12-07T12:01:00Z',
      data: {
        session: 'sess-1',
        id: '3EB0EDIT',
        edited: true,
        editedId: '3EB0LEG',
        chat: '5511988887777@s.whatsapp.net',
        text: 'Texto editado',
        timestamp: 1_765_000_060_000,
      },
    }, BINDING, 'deliv-edit')

    expect(updateMsg).toHaveBeenCalledWith(expect.objectContaining({ content_text: 'Texto editado' }))
    expect(updateConv).toHaveBeenCalledWith({ last_message_text: 'Texto editado' })
    expect(h.webhookPost).not.toHaveBeenCalled()
  })

  it('logs operational events gracefully without forwarding to inbox webhook', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    for (const opType of ['session_status', 'session_warning', 'session_health', 'restriction', 'message_capping', 'message_unavailable']) {
      await processAstraEvent({
        type: opType,
        timestamp: '2026-12-07T12:00:00Z',
        data: { session: 'sess-1', code: 'devices_limit' },
      }, BINDING, `deliv-${opType}`)
    }
    expect(h.webhookPost).not.toHaveBeenCalled()
    expect(warn).toHaveBeenCalledTimes(6)
  })

  // Regressão: o AstraCalls entrega mensagens de protocolo do WhatsApp com
  // `type: "unknown"` e `raw` preenchido. Sem o filtro, cada uma virava uma
  // bolha "[WhatsApp: unknown]" na conversa (`lastType` "unknown" também
  // aparece na lista de chats do gateway).
  it('drops WhatsApp protocol payloads instead of forwarding "[WhatsApp: unknown]"', async () => {
    const protocolPayloads = [
      { protocolMessage: { type: 'HISTORY_SYNC_NOTIFICATION', historySyncNotification: { progress: 100 } } },
      { protocolMessage: { type: 'APP_STATE_SYNC_KEY_SHARE' } },
      { messageContextInfo: {}, senderKeyDistributionMessage: { groupID: '5516997222644-1612366296@g.us' } },
      { pinInChatMessage: { key: { ID: '3EB0' }, type: 'PIN_FOR_ALL' } },
    ]

    for (const [index, raw] of protocolPayloads.entries()) {
      await processAstraEvent({
        type: 'message',
        timestamp: '2026-12-07T12:00:00Z',
        data: {
          session: 'sess-1',
          id: `3EB0PROTO${index}`,
          chat: '5511988887777@s.whatsapp.net',
          sender: '5511988887777@s.whatsapp.net',
          fromMe: false,
          type: 'unknown',
          timestamp: 1_765_000_000_000,
          raw,
        },
      }, BINDING, `deliv-proto-${index}`)
    }

    expect(h.webhookPost).not.toHaveBeenCalled()
  })

  // O contrapeso: `messageContextInfo` acompanha mensagens reais com
  // frequência. Descartar por causa dele apagaria conversas inteiras.
  it('still forwards real text that carries messageContextInfo', async () => {
    await processAstraEvent({
      type: 'message',
      timestamp: '2026-12-07T12:00:00Z',
      data: {
        session: 'sess-1',
        id: '3EB0REAL1',
        chat: '5511988887777@s.whatsapp.net',
        sender: '5511988887777@s.whatsapp.net',
        fromMe: false,
        type: 'text',
        timestamp: 1_765_000_000_000,
        raw: {
          messageContextInfo: { deviceListMetadataVersion: 2 },
          extendedTextMessage: { text: 'mensagem de verdade' },
        },
      },
    }, BINDING, 'deliv-real-ctx')

    const { value } = await forwardedBody()
    expect(value.messages[0]).toMatchObject({ type: 'text' })
  })
})
