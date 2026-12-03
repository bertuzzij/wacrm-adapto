// ============================================================
// Telemetria leve de latência para mensagens recebidas via WAHA.
//
// Emite 1 linha compacta por mensagem no stdout do container para separar
// exatamente onde está cada milissegundo:
//   - wa_to_srv   : timestamp da mensagem no WhatsApp -> chegada no servidor
//   - bridge      : processamento dentro de /api/whatsapp/waha-webhook
//   - insert      : entrada no /api/whatsapp/webhook até INSERT em `messages`
//   - total_to_crm: chegada no servidor até INSERT em `messages` (Realtime)
//   - push        : tempo após INSERT até o OneSignal aceitar o push
//   - mirror_bg   : tempo do espelhamento de mídia em background (quando há)
//
// Silenciosa em testes (`NODE_ENV === 'test'`) ou com `WEBHOOK_PERF_LOG=false`.
// ============================================================

export interface WebhookPerfMetrics {
  messageId: string
  contentType: string
  senderType: 'customer' | 'agent'
  /** Timestamp da mensagem no WhatsApp (segundos epoch), se disponível. */
  waTimestampSec?: number | null
  /** Instante (Date.now()) em que o request chegou no waha-webhook. */
  wahaReceivedAtMs?: number | null
  /** Instante (Date.now()) em que o webhook principal começou a processar. */
  webhookStartedAtMs: number
  /** Instante (Date.now()) logo após o INSERT em `messages` concluir. */
  insertedAtMs: number
  /** Duração (ms) do envio de push OneSignal após o INSERT, se disparado. */
  pushMs?: number | null
  /** Duração (ms) do espelhamento assíncrono de mídia, se houve. */
  mirrorBgMs?: number | null
}

export function shouldLogWebhookPerf(): boolean {
  if (process.env.NODE_ENV === 'test') return false
  const flag = process.env.WEBHOOK_PERF_LOG?.trim().toLowerCase()
  if (flag === 'false' || flag === '0' || flag === 'off') return false
  return true
}

export function formatWebhookPerfLine(m: WebhookPerfMetrics): string {
  const parts: string[] = [
    `[waha-perf]`,
    `msg=${m.messageId.slice(-12)}`,
    `type=${m.contentType}`,
    `sender=${m.senderType}`,
  ]

  const receivedAt = m.wahaReceivedAtMs ?? m.webhookStartedAtMs
  if (typeof m.waTimestampSec === 'number' && Number.isFinite(m.waTimestampSec)) {
    const waToSrv = Math.max(0, Math.round(receivedAt - m.waTimestampSec * 1000))
    parts.push(`wa_to_srv=${waToSrv}ms`)
  }

  if (typeof m.wahaReceivedAtMs === 'number' && Number.isFinite(m.wahaReceivedAtMs)) {
    const bridgeMs = Math.max(0, Math.round(m.webhookStartedAtMs - m.wahaReceivedAtMs))
    parts.push(`bridge=${bridgeMs}ms`)
  }

  const insertMs = Math.max(0, Math.round(m.insertedAtMs - m.webhookStartedAtMs))
  const totalToCrmMs = Math.max(0, Math.round(m.insertedAtMs - receivedAt))
  parts.push(`insert=${insertMs}ms`)
  parts.push(`total_to_crm=${totalToCrmMs}ms`)

  if (typeof m.pushMs === 'number' && Number.isFinite(m.pushMs)) {
    parts.push(`push=${Math.max(0, Math.round(m.pushMs))}ms`)
  }
  if (typeof m.mirrorBgMs === 'number' && Number.isFinite(m.mirrorBgMs)) {
    parts.push(`mirror_bg=${Math.max(0, Math.round(m.mirrorBgMs))}ms`)
  }

  return parts.join(' ')
}

export function logWebhookPerf(m: WebhookPerfMetrics): void {
  if (!shouldLogWebhookPerf()) return
  console.info(formatWebhookPerfLine(m))
}
