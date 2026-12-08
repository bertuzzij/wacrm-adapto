// ============================================================
// Rastreamento em memória de prompts interativos abertos (WAHA).
//
// Antes, `openPromptFor()` executava 4 consultas sequenciais ao Supabase
// (~600ms Brasil <-> US-East) em TODA mensagem de texto recebida, mesmo
// quando nenhuma lista/botão interativo havia sido enviado para o contato.
//
// Como todos os envios interativos em modo WAHA passam por `wahaSendButtons`
// e `wahaSendList` neste mesmo processo Docker:
//   - marcar o telefone ao enviar botões/lista permite responder 0ms (0
//     queries) para 99%+ das conversas normais;
//   - enviar texto/mídia comum ou receber resposta do cliente limpa o estado
//     (mantendo a regra original: só casa se o prompt for a ÚLTIMA mensagem);
//   - no cold start após restart do container, checa 1 única vez se existem
//     execuções ativas de Flow (`flow_runs`) ou `automation_pending_executions`
//     aguardando resposta — duas tabelas pequenas e indexadas — para não
//     perder respostas de menus enviados antes do restart.
// ============================================================

import type { SupabaseClient } from '@supabase/supabase-js'
import { normalizePhone } from '@/lib/whatsapp/phone-utils'
import { matchOption, type ReplyOption } from '@/lib/whatsapp/waha-reply'

const PROMPT_TTL_MS = 24 * 60 * 60 * 1000
const MAX_PROMPTS = 2_000
/** Mensagens longas nunca são resposta a um item de menu/botão. */
export const MAX_INTERACTIVE_REPLY_CHARS = 160

interface TrackedPrompt {
  options: ReplyOption[]
  expiresAt: number
}

const activePrompts = new Map<string, TrackedPrompt>()

/**
 * Flag de cold start por conta: quando `null`, ainda não verificamos após
 * o boot se havia runs ativos de Flow/Automação aguardando resposta.
 * `false` = confirmado que não há runs pendentes do boot anterior;
 * `true`  = existem runs pendentes do boot anterior (faz fallback no DB até
 *           esses contatos responderem ou o cache expirar).
 */
const coldStartHasWaitingRuns = new Map<string, { hasWaiting: boolean; checkedAt: number }>()
const COLD_START_CHECK_TTL_MS = 5 * 60 * 1000

function phoneKey(phoneOrChatId: string): string {
  const withoutDomain = phoneOrChatId.split('@')[0].split(':')[0]
  return normalizePhone(withoutDomain)
}

function prunePrompts(nowMs: number): void {
  for (const [key, entry] of activePrompts) {
    if (entry.expiresAt <= nowMs) {
      activePrompts.delete(key)
    } else if (activePrompts.size <= MAX_PROMPTS) {
      break
    }
  }
  while (activePrompts.size > MAX_PROMPTS) {
    const oldest = activePrompts.keys().next().value
    if (oldest === undefined) break
    activePrompts.delete(oldest)
  }
}

function promptKey(phoneOrChatId: string, accountId?: string | null): string {
  const phone = phoneKey(phoneOrChatId)
  if (!phone) return ''
  return `${accountId?.trim() || '_default'}:${phone}`
}

/**
 * Registra que o CRM acabou de enviar um prompt interativo para `to`.
 * Chamado em `wahaSendButtons`, `wahaSendList` e envios interativos AstraCalls.
 */
export function markInteractivePromptSent(
  to: string,
  options: ReplyOption[],
  now: () => number = Date.now,
  accountId?: string | null,
): void {
  const key = promptKey(to, accountId)
  if (!key || options.length === 0) return
  const nowMs = now()
  if (activePrompts.size >= MAX_PROMPTS) {
    prunePrompts(nowMs)
  }
  activePrompts.set(key, {
    options,
    expiresAt: nowMs + PROMPT_TTL_MS,
  })
}

/**
 * Limpa o prompt aberto quando o CRM envia outra mensagem não-interativa
 * para o mesmo contato ou quando o contato já respondeu.
 */
export function clearInteractivePromptFor(to: string, accountId?: string | null): void {
  const key = promptKey(to, accountId)
  if (!key) return
  activePrompts.delete(key)
}

/**
 * Verifica em 0ms (memória) se o contato tem um prompt interativo aberto
 * enviado por este processo.
 */
export function getTrackedPromptOptions(
  phone: string,
  now: () => number = Date.now,
  accountId?: string | null,
): ReplyOption[] | null {
  const key = promptKey(phone, accountId)
  if (!key) return null
  const entry = activePrompts.get(key)
  if (!entry) return null
  if (entry.expiresAt <= now()) {
    activePrompts.delete(key)
    return null
  }
  return entry.options
}

/**
 * Verifica 1 única vez após o boot (por conta) se há Flows ativos ou
 * automações em `awaiting_reply` que podem ter enviado menu antes do restart.
 */
async function accountHasPreRestartWaitingPrompt(
  db: SupabaseClient,
  accountId: string,
  now: () => number = Date.now,
): Promise<boolean> {
  const nowMs = now()
  const cached = coldStartHasWaitingRuns.get(accountId)
  if (cached && nowMs - cached.checkedAt < COLD_START_CHECK_TTL_MS) {
    return cached.hasWaiting
  }

  try {
    const [flowRes, autoRes] = await Promise.all([
      db
        .from('flow_runs')
        .select('id')
        .eq('account_id', accountId)
        .eq('status', 'active')
        .limit(1),
      db
        .from('automation_pending_executions')
        .select('id')
        .eq('account_id', accountId)
        .eq('status', 'awaiting_reply')
        .limit(1),
    ])

    const hasWaiting =
      ((flowRes.data?.length ?? 0) > 0) || ((autoRes.data?.length ?? 0) > 0)
    coldStartHasWaitingRuns.set(accountId, { hasWaiting, checkedAt: nowMs })
    return hasWaiting
  } catch {
    // Em dúvida, não bloqueia nem quebra o fluxo.
    return false
  }
}

/**
 * Tenta casar uma resposta em texto com um prompt interativo aberto:
 * 1. Texto muito longo (>160 chars) -> limpa prompt do contato e sai em 0ms.
 * 2. Prompt rastreado em memória -> casa em 0ms (zero DB) e consome/limpa.
 * 3. Sem prompt em memória -> checa se há run ativo pré-restart (cacheado);
 *    se não houver (caso de 99%+ das mensagens), sai em 0ms sem tocar no DB.
 * 4. Se houver run ativo pré-restart -> delega para `fallbackLookup` (DB).
 */
export async function matchOpenPromptFast(args: {
  db: SupabaseClient
  accountId: string | null
  phone: string
  text: string
  fallbackLookup: () => Promise<ReplyOption[] | null>
  now?: () => number
}): Promise<ReplyOption | null> {
  const trimmed = args.text.trim()
  if (!trimmed) return null

  const tracked = getTrackedPromptOptions(args.phone, args.now, args.accountId)
  // A chegada de qualquer mensagem do cliente encerra a condição "a última
  // mensagem da conversa é o nosso prompt", então limpamos a entrada.
  clearInteractivePromptFor(args.phone, args.accountId)

  if (trimmed.length > MAX_INTERACTIVE_REPLY_CHARS) {
    return null
  }

  if (tracked) {
    return matchOption(tracked, trimmed)
  }

  if (!args.accountId) return null

  const hasWaiting = await accountHasPreRestartWaitingPrompt(
    args.db,
    args.accountId,
    args.now,
  )
  if (!hasWaiting) return null

  const options = await args.fallbackLookup()
  return options ? matchOption(options, trimmed) : null
}

/** Apenas para testes unitários. */
export function clearInteractivePromptTracker(): void {
  activePrompts.clear()
  coldStartHasWaitingRuns.clear()
}
