// ============================================================
// Extração pura de telefone e LID a partir de payloads do WAHA.
//
// Por que este módulo existe:
//   O motor GOWS (`whatsmeow`) envia o telefone real do remetente
//   diretamente no payload do webhook em `_data.Info.SenderAlt`
//   (mensagens recebidas) e `_data.Info.RecipientAlt` (`fromMe`/ack),
//   enquanto `from` vem como `@lid`.
//
//   Antes, o webhook olhava apenas `_data.key.remoteJidAlt` (Baileys)
//   e caía direto numa chamada HTTP `GET /api/{session}/lids/{lid}`.
//   Qualquer oscilação no túnel fazia a conversão falhar e a mensagem
//   era descartada silenciosamente.
//
//   Além disso, JIDs do GOWS frequentemente trazem sufixo de dispositivo
//   (`5511999999999:12@s.whatsapp.net`). Remover `:device` antes de
//   extrair dígitos evita corromper o número de telefone.
// ============================================================

export interface LidExtractionPayload {
  from?: string | null;
  to?: string | null;
  participant?: string | null;
  _data?: {
    key?: {
      remoteJid?: string;
      remoteJidAlt?: string;
      participant?: string;
      participantAlt?: string;
    };
    Info?: {
      Chat?: string;
      Sender?: string;
      SenderAlt?: string;
      RecipientAlt?: string;
      IsGroup?: boolean;
    };
    [key: string]: unknown;
  };
}

export type ResolutionDirection = 'inbound' | 'outbound';

/**
 * Normaliza um identificador `@lid`, removendo eventual sufixo `:device`
 * (ex.: `25229342556178:2@lid` -> `25229342556178@lid`).
 */
export function normalizeLid(value: string | null | undefined): string | null {
  const raw = (value ?? '').trim();
  if (!raw || !raw.endsWith('@lid')) return null;
  const userPart = raw.slice(0, -4).split(':')[0].trim();
  if (!userPart) return null;
  return `${userPart}@lid`;
}

/**
 * Extrai apenas os dígitos de telefone de um JID (`@s.whatsapp.net`, `@c.us`
 * ou número puro), descartando sufixo `:device` e rejeitando `@lid`,
 * `@g.us`, `@newsletter` e `status@`.
 */
export function sanitizeJidToPhone(jid: string | null | undefined): string | null {
  const raw = (jid ?? '').trim();
  if (!raw) return null;
  if (raw.endsWith('@lid')) return null;
  if (raw.endsWith('@g.us')) return null;
  if (raw.endsWith('@newsletter')) return null;
  if (raw.startsWith('status@')) return null;

  const userPart = raw.split('@')[0].split(':')[0];
  const digits = userPart.replace(/\D/g, '');
  if (digits.length < 8 || digits.length > 15) return null;
  return digits;
}

/**
 * Tenta extrair o telefone real diretamente do payload do webhook,
 * sem precisar chamar a API do WAHA.
 */
export function extractPhoneFromPayload(
  chatId: string | null | undefined,
  payload: LidExtractionPayload | null | undefined,
  opts: {
    direction: ResolutionDirection;
    myPhone?: string | null;
  },
): { phone: string; source: string } | null {
  const myDigits = opts.myPhone ? opts.myPhone.replace(/\D/g, '') : '';
  const info = payload?._data?.Info;
  const key = payload?._data?.key;

  const candidates: Array<{ value: string | null | undefined; source: string }> =
    opts.direction === 'outbound'
      ? [
          { value: chatId, source: 'chatId' },
          { value: info?.RecipientAlt, source: '_data.Info.RecipientAlt' },
          { value: info?.Chat, source: '_data.Info.Chat' },
          { value: payload?.to, source: 'payload.to' },
          { value: key?.remoteJidAlt, source: '_data.key.remoteJidAlt' },
        ]
      : [
          { value: chatId, source: 'chatId' },
          { value: info?.SenderAlt, source: '_data.Info.SenderAlt' },
          { value: info?.Sender, source: '_data.Info.Sender' },
          { value: key?.remoteJidAlt, source: '_data.key.remoteJidAlt' },
          { value: key?.participantAlt, source: '_data.key.participantAlt' },
          { value: payload?.from, source: 'payload.from' },
        ];

  for (const candidate of candidates) {
    const phone = sanitizeJidToPhone(candidate.value);
    if (!phone) continue;
    // Evita associar a conversa ao próprio número da sessão quando o `chatId`
    // veio como `@lid` e um campo auxiliar (SenderAlt/RecipientAlt) trouxe o
    // próprio número por engano. Quando o próprio `chatId` JÁ é o JID
    // telefônico da sessão (conversa consigo mesmo / "Mensagens salvas", usada
    // pelo sms-relay de códigos 2FA), permitimos para que chegue na caixa de
    // entrada normalmente.
    if (myDigits && phone === myDigits && candidate.source !== 'chatId') continue;
    return { phone, source: candidate.source };
  }

  return null;
}

/**
 * Extrai o `@lid` canônico associado ao remetente/destinatário do evento,
 * mesmo quando o telefone também já veio no payload (usado para alimentar
 * o cache `waha_lid_map` proativamente).
 */
export function extractLidFromPayload(
  chatId: string | null | undefined,
  payload: LidExtractionPayload | null | undefined,
  direction: ResolutionDirection,
): string | null {
  const info = payload?._data?.Info;
  const key = payload?._data?.key;

  const candidates: Array<string | null | undefined> =
    direction === 'outbound'
      ? [chatId, info?.Chat, payload?.to, key?.remoteJid]
      : [chatId, payload?.from, info?.Sender, info?.Chat, key?.remoteJid];

  for (const candidate of candidates) {
    const lid = normalizeLid(candidate);
    if (lid) return lid;
  }

  return null;
}
