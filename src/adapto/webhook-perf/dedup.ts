// ============================================================
// Deduplicação em memória para eventos de mensagem do WAHA.
//
// O WAHA frequentemente dispara `message` E `message.any` para a mesma
// mensagem recebida no mesmo milissegundo. Sem deduplicação na porta de
// entrada, os dois POSTs rodam todo o pipeline (consultas ao banco,
// resolução de LID, download/upload de mídia) em paralelo até colidirem
// no `ON CONFLICT DO NOTHING` do INSERT em `messages`.
//
// Este cache TTL evita o trabalho dobrado sem precisar reiniciar a sessão
// WAHA e sem impedir reprocessamento manual pela Central de Erros.
// ============================================================

const DEFAULT_TTL_MS = 60_000
const MAX_ENTRIES = 2_000

const seen = new Map<string, number>()

function prune(nowMs: number): void {
  for (const [key, expiresAt] of seen) {
    if (expiresAt <= nowMs) {
      seen.delete(key)
    } else if (seen.size <= MAX_ENTRIES) {
      break
    }
  }
  while (seen.size > MAX_ENTRIES) {
    const oldest = seen.keys().next().value
    if (oldest === undefined) break
    seen.delete(oldest)
  }
}

export function buildWahaDedupKey(args: {
  session?: string | null
  messageId: string
  fromMe?: boolean | null
}): string {
  const session = (args.session ?? 'default').trim() || 'default'
  return `${session}:${args.messageId}:${args.fromMe ? '1' : '0'}`
}

/**
 * Tenta reivindicar o processamento de uma entrega WAHA.
 * Devolve `true` na primeira entrega (pode processar) e `false` se o mesmo
 * evento já foi aceito dentro da janela de TTL.
 */
export function claimWahaMessageDedup(
  key: string,
  opts: { ttlMs?: number; now?: () => number } = {},
): boolean {
  const nowMs = (opts.now ?? Date.now)()
  const ttlMs = opts.ttlMs ?? DEFAULT_TTL_MS

  const existing = seen.get(key)
  if (existing !== undefined && existing > nowMs) {
    return false
  }

  if (seen.size >= MAX_ENTRIES) {
    prune(nowMs)
  }

  seen.set(key, nowMs + ttlMs)
  return true
}

/**
 * Libera a chave se a tradução do evento falhou (ex.: erro de LID), para
 * permitir retry ou reprocessamento sem esperar o TTL expirar.
 */
export function releaseWahaMessageDedup(key: string): void {
  seen.delete(key)
}

/** Apenas para testes unitários. */
export function clearWahaMessageDedup(): void {
  seen.clear()
}
