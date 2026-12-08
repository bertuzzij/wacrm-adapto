import { astraConfigured } from '@/adapto/whatsapp-gateways/astracalls'
import { gatewayDb, getGatewayBinding } from '@/adapto/whatsapp-gateways/server'
import { handleAstraCallReceived } from '@/adapto/call-auto-reject/server'
import {
  LIVE_CALL_STATUSES,
  computeCallDurationSeconds,
  mapAstraStatusToCallStatus,
  normalizeCallPeerPhone,
  parseAstraClientId,
  parseSseChunk,
  resolveEndedCallStatus,
} from './rules'
import { getCallByAstraKey, upsertCallState } from './server'
import type { AstraCallListItem, CallDirection, CallMetadata, CallVideoState } from './types'

const BRIDGE_GLOBAL_KEY = '__adaptoAstraCallsBridgeStarted'
const MIN_BACKOFF_MS = 2_000
const MAX_BACKOFF_MS = 30_000

function str(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function bool(value: unknown): boolean | undefined {
  return typeof value === 'boolean' ? value : undefined
}

function isoFromEpoch(value: unknown): string | undefined {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    const ms = value > 1e12 ? value : value * 1000
    return new Date(ms).toISOString()
  }
  if (typeof value === 'string' && value.trim()) {
    const parsed = Date.parse(value)
    if (Number.isFinite(parsed)) return new Date(parsed).toISOString()
  }
  return undefined
}

async function resolveActiveBinding(sessionId: string) {
  if (!sessionId) return null
  const binding = await getGatewayBinding('astra_session_id', sessionId)
  if (!binding || binding.active_gateway !== 'astracalls') return null
  return binding
}

/**
 * Processa um único evento JSON vindo do SSE `/api/events` do AstraCalls.
 * Exportado para testes unitários diretos sem precisar de conexão TCP real.
 */
export async function handleAstraSseEvent(event: Record<string, unknown>, snapshotStartedAt: number | null = Date.now()): Promise<void> {
  const type = str(event.type)
  if (!type) return

  if (type === 'call-list') {
    if (snapshotStartedAt !== null && Array.isArray(event.calls)) {
      await reconcileActiveCallList(event.calls as AstraCallListItem[], snapshotStartedAt)
    }
    return
  }

  const sessionId = str(event.sessionId) || str(event.session)
  const callId = str(event.id) || str(event.callId)
  if (!sessionId || !callId) return

  const binding = await resolveActiveBinding(sessionId)
  if (!binding) return
  const accountId = binding.account_id

  if (type === 'incoming') {
    const peer = str(event.peer)
    const phone = str(event.phone)
    const peerPhone = normalizeCallPeerPhone(phone, peer)
    const peerName = str(event.name) || null
    const isVideo = event.video === true
    const isGroup = peer.endsWith('@g.us')
    const source = str(event.source) || 'whatsapp'
    if (isGroup || source === 'sip') return
    if (await getCallByAstraKey(sessionId, callId)) return
    const startedAt = isoFromEpoch(event.offeredAt) ?? new Date().toISOString()

    // Coordena com a recusa automática de ligações: fora do horário ou trava manual
    // ligada → recusa no AstraCalls + envia mensagem automática + registra `auto_rejected`.
    const replyTarget = peerPhone !== 'unknown' ? peerPhone : peer
    const rejectResult = await handleAstraCallReceived({
      db: gatewayDb(),
      accountId,
      sessionId,
      callId,
      callerTarget: replyTarget,
      isGroup,
    })

    if (rejectResult.action === 'rejected') {
      const nowIso = new Date().toISOString()
      await upsertCallState({
        accountId,
        astraSessionId: sessionId,
        astraCallId: callId,
        direction: 'inbound',
        callType: isVideo ? 'video' : 'voice',
        peerPhone,
        peerName,
        status: 'auto_rejected',
        startedAt,
        endedAt: nowIso,
        endReason: rejectResult.reason ?? 'auto_rejected',
        metadataPatch: {
          source,
          autoRejectReason: rejectResult.reason === 'manual_force' ? 'manual_force' : 'outside_hours',
          autoReplied: Boolean(rejectResult.replied),
        },
      })
      return
    }

    await upsertCallState({
      accountId,
      astraSessionId: sessionId,
      astraCallId: callId,
      direction: 'inbound',
      callType: isVideo ? 'video' : 'voice',
      peerPhone,
      peerName,
      status: 'ringing',
      startedAt,
      metadataPatch: { source },
    })
    return
  }

  if (type === 'incoming-claimed') {
    const existing = await getCallByAstraKey(sessionId, callId)
    if (!existing) return
    const parsedOwner = parseAstraClientId(str(event.owner))
    const handledBy =
      parsedOwner && parsedOwner.accountId === accountId ? parsedOwner.userId : existing.handled_by_user_id
    await upsertCallState({
      accountId,
      astraSessionId: sessionId,
      astraCallId: callId,
      direction: existing.direction,
      callType: existing.call_type,
      peerPhone: existing.peer_phone,
      peerName: existing.peer_name,
      status: existing.status,
      handledByUserId: handledBy,
      metadataPatch: { claimed: Boolean(str(event.owner)) },
    })
    return
  }

  if (type === 'call-status') {
    const existing = await getCallByAstraKey(sessionId, callId)
    // The first status arrives before the richer incoming event or the
    // outbound start response. It does not carry direction or video.
    if (!existing) return
    const parsedOwner = parseAstraClientId(str(event.owner))
    const direction: CallDirection = existing.direction
    const peerPhone = existing?.peer_phone ?? normalizeCallPeerPhone(str(event.phone), str(event.peer))
    const nextStatus = mapAstraStatusToCallStatus({
      rawStatus: str(event.status),
      direction,
      held: event.held === true,
      currentStatus: existing?.status,
    })
    const handledBy =
      parsedOwner && parsedOwner.accountId === accountId ? parsedOwner.userId : existing?.handled_by_user_id ?? null

    await upsertCallState({
      accountId,
      astraSessionId: sessionId,
      astraCallId: callId,
      direction,
      callType: existing?.call_type ?? (event.video === true ? 'video' : 'voice'),
      peerPhone,
      peerName: existing?.peer_name ?? (str(event.name) || null),
      status: nextStatus,
      handledByUserId: handledBy,
      startedAt: existing?.started_at ?? isoFromEpoch(event.startedAt),
      answeredAt: nextStatus === 'active' ? (existing?.answered_at ?? new Date().toISOString()) : existing?.answered_at,
    })
    return
  }

  if (type === 'call-webrtc-failed') {
    const existing = await getCallByAstraKey(sessionId, callId)
    if (!existing) return
    const reloadSafe = event.reloadSafe === true
    const graceSeconds = typeof event.graceSeconds === 'number' ? event.graceSeconds : 60
    await upsertCallState({
      accountId,
      astraSessionId: sessionId,
      astraCallId: callId,
      direction: existing.direction,
      callType: existing.call_type,
      peerPhone: existing.peer_phone,
      peerName: existing.peer_name,
      status: reloadSafe ? 'reconnecting' : existing.status,
      metadataPatch: {
        reloadSafe,
        graceSeconds,
      },
    })
    return
  }

  if (type === 'call-agent-reconnected') {
    const existing = await getCallByAstraKey(sessionId, callId)
    if (!existing) return
    await upsertCallState({
      accountId,
      astraSessionId: sessionId,
      astraCallId: callId,
      direction: existing.direction,
      callType: existing.call_type,
      peerPhone: existing.peer_phone,
      peerName: existing.peer_name,
      status: 'active',
    })
    return
  }

  if (type === 'call-action') {
    const existing = await getCallByAstraKey(sessionId, callId)
    if (!existing) return
    const kind = str(event.kind)
    const state = bool(event.state)
    const patch: CallMetadata = {}
    if (kind === 'peer-mute' && state !== undefined) patch.peerMute = state
    if (kind === 'peer-hand' && state !== undefined) patch.peerHand = state
    if (kind === 'silence' && state !== undefined) patch.silenced = state
    if (Object.keys(patch).length === 0) return
    await upsertCallState({
      accountId,
      astraSessionId: sessionId,
      astraCallId: callId,
      direction: existing.direction,
      callType: existing.call_type,
      peerPhone: existing.peer_phone,
      peerName: existing.peer_name,
      status: existing.status,
      metadataPatch: patch,
    })
    return
  }

  if (type === 'video-state') {
    const existing = await getCallByAstraKey(sessionId, callId)
    if (!existing) return
    const videoState: CallVideoState = {
      ...(existing.metadata?.videoState ?? {}),
      ...(bool(event.peerVideo) !== undefined ? { peerVideo: bool(event.peerVideo) } : {}),
      ...(bool(event.localVideo) !== undefined ? { localVideo: bool(event.localVideo) } : {}),
      ...(bool(event.upgradeIncoming) !== undefined ? { upgradeIncoming: bool(event.upgradeIncoming) } : {}),
      ...(bool(event.upgradeOutgoing) !== undefined ? { upgradeOutgoing: bool(event.upgradeOutgoing) } : {}),
      ...(typeof event.peerOrientation === 'number' ? { peerOrientation: event.peerOrientation } : {}),
    }
    const upgradedToVideo =
      existing.call_type === 'video' || videoState.peerVideo === true || videoState.localVideo === true
    await upsertCallState({
      accountId,
      astraSessionId: sessionId,
      astraCallId: callId,
      direction: existing.direction,
      callType: upgradedToVideo ? 'video' : 'voice',
      peerPhone: existing.peer_phone,
      peerName: existing.peer_name,
      status: existing.status,
      metadataPatch: { videoState },
    })
    return
  }

  if (type === 'call-ended') {
    const existing = await getCallByAstraKey(sessionId, callId)
    if (!existing) return
    const reason = str(event.reason) || null
    const endedAt = isoFromEpoch(event.endedAt) ?? new Date().toISOString()
    const finalStatus = resolveEndedCallStatus({
      currentStatus: existing.status,
      direction: existing.direction,
      answeredAt: existing.answered_at,
      reason,
    })
    await upsertCallState({
      accountId,
      astraSessionId: sessionId,
      astraCallId: callId,
      direction: existing.direction,
      callType: existing.call_type,
      peerPhone: existing.peer_phone,
      peerName: existing.peer_name,
      status: finalStatus,
      endedAt,
      endReason: reason,
    })
  }
}

/**
 * Reconcilia chamadas ao vivo no banco com o snapshot `call-list` enviado pelo
 * AstraCalls ao conectar/reconectar: encerra registros órfãos caso o servidor
 * tenha reiniciado no meio de uma ligação.
 */
async function reconcileActiveCallList(calls: AstraCallListItem[], snapshotStartedAt: number): Promise<void> {
  const activeKeys = new Set<string>()
  for (const item of calls) {
    if (!item || typeof item !== 'object') continue
    const sid = str(item.sessionId) || str(item.session)
    const cid = str(item.id) || str(item.callId)
    if (!sid || !cid) continue
    activeKeys.add(`${sid}:${cid}`)
    const binding = await resolveActiveBinding(sid)
    if (!binding) continue
    const existing = await getCallByAstraKey(sid, cid)
    if (existing && Date.parse(existing.updated_at) >= snapshotStartedAt) continue
    const direction = existing?.direction ?? (item.direction === 'inbound' ? 'inbound' : 'outbound')
    const status = mapAstraStatusToCallStatus({ rawStatus: item.status, direction, held: item.held, currentStatus: existing?.status })
    const owner = parseAstraClientId(item.owner)
    const handledBy = owner?.accountId === binding.account_id ? owner.userId : null
    if (!existing && status === 'ringing' && !item.owner) {
      await handleAstraSseEvent({
        type: 'incoming', sessionId: sid, id: cid, phone: item.phone,
        peer: item.peer, name: item.name, video: item.video, offeredAt: item.startedAt,
      })
    } else if (existing || handledBy) {
      await upsertCallState({
        accountId: binding.account_id, astraSessionId: sid, astraCallId: cid,
        direction, status, handledByUserId: handledBy,
        peerPhone: normalizeCallPeerPhone(item.phone, item.peer),
        callType: existing?.call_type ?? (item.video ? 'video' : 'voice'),
        startedAt: isoFromEpoch(item.startedAt),
        metadataPatch: { claimed: Boolean(item.owner) },
        snapshotStartedAt,
      })
    }
  }

  const db = gatewayDb()
  const { data: liveRows, error } = await db
    .from('adapto_whatsapp_calls')
    .select('id, astra_session_id, astra_call_id, direction, status, answered_at, updated_at')
    .in('status', [...LIVE_CALL_STATUSES])

  if (error || !Array.isArray(liveRows)) return

  const nowIso = new Date().toISOString()
  for (const row of liveRows) {
    const key = `${row.astra_session_id}:${row.astra_call_id}`
    if (activeKeys.has(key)) continue
    if (Date.parse(row.updated_at) >= snapshotStartedAt) continue
    const finalStatus = resolveEndedCallStatus({
      currentStatus: row.status,
      direction: row.direction,
      answeredAt: row.answered_at,
      reason: 'reconciled_after_reconnect',
    })
    await db
      .from('adapto_whatsapp_calls')
      .update({
        status: finalStatus,
        ended_at: nowIso,
        duration_seconds: computeCallDurationSeconds(row.answered_at, nowIso),
        end_reason: 'reconciled_after_reconnect',
      })
      .eq('id', row.id).eq('updated_at', row.updated_at)
  }
}

async function consumeSseStream(): Promise<void> {
  const url = process.env.ASTRACALLS_URL?.trim()
  const apiKey = process.env.ASTRACALLS_API_KEY?.trim()
  if (!url || !apiKey) return

  const controller = new AbortController()
  const watchdog = () => setTimeout(() => controller.abort(), 60_000)
  let idleTimer = watchdog()
  let snapshotStartedAt: number | null = Date.now()
  try {
    const response = await fetch(new URL('/api/events', url), {
      headers: { 'X-API-Key': apiKey, Accept: 'text/event-stream' },
      cache: 'no-store',
      redirect: 'error',
      signal: controller.signal,
    })

    if (!response.ok || !response.body) {
      throw new Error(`AstraCalls SSE respondeu HTTP ${response.status}`)
    }
    const reader = response.body.getReader()
    const decoder = new TextDecoder()
    let buffer = ''

    try {
      while (true) {
        const { value, done } = await reader.read()
        if (done) break
        clearTimeout(idleTimer)
        idleTimer = watchdog()
        buffer += decoder.decode(value, { stream: true })
        const { events, rest } = parseSseChunk(buffer)
        buffer = rest
        for (const evt of events) {
          try {
            await handleAstraSseEvent(evt, snapshotStartedAt)
            if (evt.type === 'call-list') snapshotStartedAt = null
          } catch (err) {
            console.error('[astracalls-bridge] erro ao processar evento SSE:', err)
          }
        }
      }
    } finally {
      reader.releaseLock()
    }
  } finally {
    clearTimeout(idleTimer)
    controller.abort()
  }
}

async function runBridgeLoop(): Promise<void> {
  let backoff = MIN_BACKOFF_MS
  while (true) {
    if (!astraConfigured()) {
      await new Promise((r) => setTimeout(r, MAX_BACKOFF_MS))
      continue
    }
    try {
      console.info('[astracalls-bridge] conectando ao stream SSE de chamadas')
      await consumeSseStream()
      backoff = MIN_BACKOFF_MS
      console.warn('[astracalls-bridge] stream SSE encerrado; reconectando em breve')
    } catch (err) {
      console.warn('[astracalls-bridge] falha no stream SSE, tentando reconectar:', err instanceof Error ? err.message : err)
    }
    const jitter = Math.floor(Math.random() * 500)
    await new Promise((r) => setTimeout(r, backoff + jitter))
    backoff = Math.min(backoff * 2, MAX_BACKOFF_MS)
  }
}

/**
 * Inicia a ponte SSE server-side entre o `wacrm` e o AstraCalls.
 * Idempotente via `globalThis` (seguro contra hot-reload e chamadas múltiplas).
 */
export function startAstraCallsBridge(): void {
  if (!astraConfigured()) return
  const g = globalThis as Record<string, unknown>
  if (g[BRIDGE_GLOBAL_KEY]) return
  g[BRIDGE_GLOBAL_KEY] = true
  void runBridgeLoop()
}
