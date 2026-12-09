import { describe, expect, it } from 'vitest'
import { describeUnsupportedType, isProtocolNoise } from './message-classify'

/**
 * Os payloads abaixo são reduzidos a partir das 14 linhas reais com
 * `type='unknown'` que existiam no banco do AstraCalls em produção.
 * Nenhuma delas era uma mensagem escrita por alguém.
 */
describe('isProtocolNoise — ruído real de protocolo do WhatsApp', () => {
  it('descarta notificação de sincronização de histórico', () => {
    expect(isProtocolNoise({
      protocolMessage: {
        type: 'HISTORY_SYNC_NOTIFICATION',
        historySyncNotification: { progress: 100, syncType: 'RECENT' },
      },
    })).toBe(true)
  })

  it('descarta distribuição de chave de grupo (sender key)', () => {
    expect(isProtocolNoise({
      messageContextInfo: { deviceListMetadataVersion: 2 },
      senderKeyDistributionMessage: {
        groupID: '5516997222644-1612366296@g.us',
        axolotlSenderKeyDistributionMessage: 'AAAA',
      },
    })).toBe(true)
  })

  it('descarta fixação de mensagem no chat', () => {
    expect(isProtocolNoise({
      pinInChatMessage: { key: { ID: '3EB0', fromMe: false }, type: 'PIN_FOR_ALL' },
      messageContextInfo: {},
    })).toBe(true)
  })

  it('descarta compartilhamento de chave de estado do app', () => {
    expect(isProtocolNoise({
      protocolMessage: { type: 'APP_STATE_SYNC_KEY_SHARE' },
    })).toBe(true)
  })

  it('descarta sincronização inicial de segurança', () => {
    expect(isProtocolNoise({
      protocolMessage: { type: 'INITIAL_SECURITY_NOTIFICATION_SETTING_SYNC' },
    })).toBe(true)
  })

  it('descarta resposta a operação entre dispositivos', () => {
    expect(isProtocolNoise({
      protocolMessage: { type: 'PEER_DATA_OPERATION_REQUEST_RESPONSE_MESSAGE' },
    })).toBe(true)
  })

  it('descarta payload vazio', () => {
    expect(isProtocolNoise({})).toBe(true)
  })
})

describe('isProtocolNoise — nunca descarta mensagem real', () => {
  // Descartar uma mensagem de verdade é pior do que mostrar uma linha
  // esquisita, então qualquer conteúdo visível vence o marcador de protocolo.
  it('preserva texto', () => {
    expect(isProtocolNoise({ conversation: 'Bom dia' })).toBe(false)
  })

  it('preserva texto estendido', () => {
    expect(isProtocolNoise({ extendedTextMessage: { text: 'Oi' } })).toBe(false)
  })

  it('preserva mídia', () => {
    for (const key of [
      'imageMessage',
      'videoMessage',
      'audioMessage',
      'documentMessage',
      'stickerMessage',
    ]) {
      expect(isProtocolNoise({ [key]: { mimetype: 'application/octet-stream' } })).toBe(false)
    }
  })

  it('preserva localização, contato e enquete', () => {
    expect(isProtocolNoise({ locationMessage: { degreesLatitude: -23 } })).toBe(false)
    expect(isProtocolNoise({ contactMessage: { displayName: 'Maria' } })).toBe(false)
    expect(isProtocolNoise({ pollCreationMessage: { name: 'Almoço?' } })).toBe(false)
  })

  it('preserva resposta de botão/lista', () => {
    expect(isProtocolNoise({ buttonsResponseMessage: { selectedButtonID: 'sim' } })).toBe(false)
    expect(isProtocolNoise({ listResponseMessage: { title: 'Opção 1' } })).toBe(false)
  })

  it('preserva conteúdo visível mesmo com metadados de protocolo ao lado', () => {
    // O WhatsApp costuma anexar `messageContextInfo` a mensagens reais —
    // descartar por causa dele apagaria conversas inteiras.
    expect(isProtocolNoise({
      messageContextInfo: { deviceListMetadataVersion: 2 },
      extendedTextMessage: { text: 'mensagem de verdade' },
    })).toBe(false)
  })

  it('não descarta texto vazio como ruído de protocolo', () => {
    // `conversation: ''` sozinho não é prova de protocolo; quem decide é
    // a ausência total de conteúdo exibível.
    expect(isProtocolNoise({ conversation: '' })).toBe(false)
  })

  it('tolera payload ausente ou de tipo inesperado', () => {
    expect(isProtocolNoise(null)).toBe(false)
    expect(isProtocolNoise(undefined)).toBe(false)
    expect(isProtocolNoise('texto')).toBe(false)
    expect(isProtocolNoise(42)).toBe(false)
  })
})

describe('describeUnsupportedType', () => {
  it('dá rótulo legível para tipos conhecidos sem render próprio', () => {
    expect(describeUnsupportedType('contact')).toBe('[Contato compartilhado]')
    expect(describeUnsupportedType('contacts')).toBe('[Contatos compartilhados]')
    expect(describeUnsupportedType('poll')).toBe('[Enquete]')
    expect(describeUnsupportedType('unknown')).toBe('[Mensagem não suportada]')
  })

  it('cai no nome do tipo para o que não conhece', () => {
    expect(describeUnsupportedType('album')).toBe('[album]')
  })
})
