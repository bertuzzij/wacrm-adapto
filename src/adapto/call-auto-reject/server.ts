import { rejectWahaCall, wahaSendText } from '@/lib/whatsapp/waha'
import {
  DEFAULT_CALL_AUTO_REJECT_CONFIG,
  isCooldownActive,
  normalizeCallAutoRejectConfig,
  shouldRejectCall,
  type CallAutoRejectConfig,
} from './rules'

export interface HandleCallInput {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  db: any
  myPhone: string
  callId?: string
  from?: string
  fromMe?: boolean
  isGroup?: boolean
  /** Telefone resolvido (para @lid) ou JID para envio da resposta automática. */
  replyTarget?: string | null
  now?: Date
}

export interface HandleCallResult {
  action: 'ignored' | 'allowed' | 'rejected'
  reason?: 'manual_force' | 'outside_hours' | 'within_hours'
  replied?: boolean
  cooldownSkipped?: boolean
}

const memoryCooldowns = new Map<string, string>()

async function resolveAccountForCall(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  db: any,
  myPhone: string,
): Promise<{ accountId: string | null; config: CallAutoRejectConfig }> {
  const { data: cfg } = await db
    .from('whatsapp_config')
    .select('account_id')
    .eq('phone_number_id', myPhone)
    .maybeSingle()

  let accountId: string | null = (cfg?.account_id as string | undefined) ?? null

  if (!accountId) {
    // Em instalações WAHA com uma única conta onde `whatsapp_config` ainda
    // não foi preenchida, usa a única conta existente.
    const { data: accounts } = await db.from('accounts').select('id').limit(2)
    if (Array.isArray(accounts) && accounts.length === 1) {
      accountId = accounts[0].id as string
    }
  }

  if (!accountId) {
    return { accountId: null, config: normalizeCallAutoRejectConfig(DEFAULT_CALL_AUTO_REJECT_CONFIG) }
  }

  const { data: account } = await db
    .from('accounts')
    .select('call_auto_reject')
    .eq('id', accountId)
    .maybeSingle()

  return {
    accountId,
    config: normalizeCallAutoRejectConfig(account?.call_auto_reject),
  }
}

async function checkAndStampCooldown(args: {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  db: any
  accountId: string | null
  callerKey: string
  cooldownMinutes: number
  now: Date
}): Promise<{ canReply: boolean; markSent: () => Promise<void> }> {
  const { db, accountId, callerKey, cooldownMinutes, now } = args
  if (cooldownMinutes <= 0) {
    return { canReply: true, markSent: async () => {} }
  }

  const memKey = `${accountId ?? 'default'}:${callerKey}`
  const memLast = memoryCooldowns.get(memKey)
  if (isCooldownActive(memLast, cooldownMinutes, now)) {
    return { canReply: false, markSent: async () => {} }
  }

  if (accountId) {
    try {
      const { data: row } = await db
        .from('waha_call_cooldowns')
        .select('last_replied_at')
        .eq('account_id', accountId)
        .eq('caller_phone', callerKey)
        .maybeSingle()

      if (isCooldownActive(row?.last_replied_at as string | undefined, cooldownMinutes, now)) {
        memoryCooldowns.set(memKey, row.last_replied_at as string)
        return { canReply: false, markSent: async () => {} }
      }
    } catch (err) {
      console.warn('[waha-call] cooldown lookup failed, falling back to memory:', err)
    }
  }

  return {
    canReply: true,
    markSent: async () => {
      const iso = now.toISOString()
      memoryCooldowns.set(memKey, iso)
      if (!accountId) return
      try {
        await db.from('waha_call_cooldowns').upsert(
          {
            account_id: accountId,
            caller_phone: callerKey,
            last_replied_at: iso,
          },
          { onConflict: 'account_id,caller_phone' },
        )
      } catch (err) {
        console.warn('[waha-call] cooldown upsert failed:', err)
      }
    },
  }
}

export async function handleWahaCallReceived(
  input: HandleCallInput,
): Promise<HandleCallResult> {
  const { db, myPhone, callId, from, fromMe, isGroup, replyTarget, now = new Date() } = input

  if (!callId || !from || fromMe || isGroup) {
    return { action: 'ignored' }
  }

  const { accountId, config } = await resolveAccountForCall(db, myPhone)
  const decision = shouldRejectCall(config, now)

  if (!decision.reject) {
    return { action: 'allowed', reason: decision.reason }
  }

  try {
    await rejectWahaCall({ from, id: callId })
  } catch (err) {
    console.warn('[waha-call] rejectWahaCall failed:', err)
  }

  const text = config.autoReplyText.trim()
  if (!text) {
    return { action: 'rejected', reason: decision.reason, replied: false, cooldownSkipped: false }
  }

  const target = (replyTarget && replyTarget.trim()) || from
  const cooldown = await checkAndStampCooldown({
    db,
    accountId,
    callerKey: target,
    cooldownMinutes: config.cooldownMinutes,
    now,
  })

  if (!cooldown.canReply) {
    return { action: 'rejected', reason: decision.reason, replied: false, cooldownSkipped: true }
  }

  try {
    await wahaSendText({ to: target, text })
    await cooldown.markSent()
    return { action: 'rejected', reason: decision.reason, replied: true, cooldownSkipped: false }
  } catch (err) {
    console.warn('[waha-call] auto-reply send failed:', err)
    return { action: 'rejected', reason: decision.reason, replied: false, cooldownSkipped: false }
  }
}
