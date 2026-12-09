/**
 * Classifica o payload cru de uma mensagem do WhatsApp que o AstraCalls
 * entrega com `type: "unknown"`.
 *
 * O WhatsApp usa esse mesmo canal para mensagens de protocolo — sincronização
 * de histórico, distribuição de chave de grupo, estado da conversa — que não
 * são mensagens que alguém escreveu. O AstraCalls não as classifica, então
 * elas chegavam ao CRM como `[WhatsApp: unknown]` numa conversa que nunca
 * recebeu nada de fato.
 *
 * Aqui separamos "ruído de protocolo" (descartar) de "mensagem real que o
 * gateway não soube classificar" (preservar como texto). Só descartamos o
 * que comprovadamente não tem conteúdo exibível.
 */

/**
 * Chaves cujo conteúdo o WhatsApp mostra como mensagem na conversa.
 * Se alguma estiver presente (mesmo que parcialmente suportada), a
 * mensagem existe e não pode ser descartada.
 */
const VISIBLE_CONTENT_KEYS = [
  'conversation',
  'extendedTextMessage',
  'imageMessage',
  'videoMessage',
  'audioMessage',
  'pttMessage',
  'documentMessage',
  'documentWithCaptionMessage',
  'stickerMessage',
  'locationMessage',
  'liveLocationMessage',
  'contactMessage',
  'contactsArrayMessage',
  'pollCreationMessage',
  'pollCreationMessageV2',
  'pollCreationMessageV3',
  'eventMessage',
  'albumMessage',
  'buttonsResponseMessage',
  'listResponseMessage',
  'templateButtonReplyMessage',
  'interactiveResponseMessage',
  'highlyStructuredMessage',
] as const

/**
 * Chaves de controle/protocolo. Presentes sem nenhuma chave visível ao lado,
 * significam que o payload é infraestrutura do WhatsApp, não uma mensagem.
 */
const PROTOCOL_KEYS = [
  'protocolMessage',
  'senderKeyDistributionMessage',
  'messageContextInfo',
  'pinInChatMessage',
  'keepInChatMessage',
  'peerDataOperationRequestMessage',
  'peerDataOperationRequestResponseMessage',
  'appStateSyncKeyRequestMessage',
  'appStateSyncKeyShareMessage',
  'initialSecurityNotificationSettingSync',
  'historySyncNotification',
  'deviceSentMessage',
  'deviceSyncMessage',
  'stickerSyncRmrMessage',
  'reactionMessage',
  'pollUpdateMessage',
  'encReactionMessage',
] as const

function isObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function hasAnyKey(payload: Record<string, unknown>, keys: readonly string[]): boolean {
  return keys.some((key) => {
    const value = payload[key]
    if (value === undefined || value === null) return false
    // `conversation` vazio é texto vazio; as demais são objetos com dados.
    if (typeof value === 'string') return value.trim().length > 0
    return isObject(value)
  })
}

/**
 * `true` quando o payload NÃO contém nada que o usuário veria na conversa.
 *
 * Retorna `false` na dúvida: descartar uma mensagem real é pior do que
 * mostrar uma linha esquisita, e o caminho seguro é preservar.
 */
export function isProtocolNoise(raw: unknown): boolean {
  if (!isObject(raw)) return false

  // Envelopes (`ephemeralMessage`, `viewOnceMessageV2`, …) são desembrulhados
  // pelo chamador; aqui só decidimos sobre o conteúdo final.
  if (hasAnyKey(raw, VISIBLE_CONTENT_KEYS)) return false

  // Sem conteúdo visível: se há marcador de protocolo, é ruído.
  if (hasAnyKey(raw, PROTOCOL_KEYS)) return true

  // Payload sem nenhuma chave conhecida e sem corpo de texto é vazio —
  // também não vira mensagem.
  const keys = Object.keys(raw)
  if (keys.length === 0) return true
  return false
}

/**
 * Texto legível para um tipo que o gateway entregou mas o CRM não sabe
 * renderizar com anexo. Evita o `[WhatsApp: unknown]` cru na tela.
 */
export function describeUnsupportedType(type: string): string {
  switch (type.trim().toLowerCase()) {
    case 'contact':
      return '[Contato compartilhado]'
    case 'contacts':
      return '[Contatos compartilhados]'
    case 'poll':
      return '[Enquete]'
    case 'unknown':
      return '[Mensagem não suportada]'
    default:
      return `[${type}]`
  }
}
