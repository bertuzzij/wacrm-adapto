export class AstraCallsError extends Error {
  constructor(public readonly status: number, message = 'Falha de comunicação com o AstraCalls.') {
    super(message)
    this.name = 'AstraCallsError'
  }
}

export function astraConfigured(): boolean {
  return Boolean(process.env.ASTRACALLS_URL?.trim() && process.env.ASTRACALLS_API_KEY?.trim()
    && process.env.ASTRACALLS_WEBHOOK_URL?.trim() && process.env.ASTRACALLS_WEBHOOK_SECRET?.trim())
}

export function astraSessionPath(session: string): string {
  return `/api/sessions/${encodeURIComponent(session)}`
}

export async function astraFetch(path: string, init?: RequestInit): Promise<Response> {
  const url = process.env.ASTRACALLS_URL?.trim()
  const apiKey = process.env.ASTRACALLS_API_KEY?.trim()
  if (!url || !apiKey) throw new AstraCallsError(503, 'AstraCalls indisponível nesta instalação.')
  const headers = new Headers(init?.headers)
  headers.set('X-API-Key', apiKey)
  try {
    return await fetch(new URL(path, url), {
      ...init, headers, redirect: 'error', cache: 'no-store',
      signal: init?.signal ?? AbortSignal.timeout(10_000),
    })
  } catch {
    throw new AstraCallsError(502)
  }
}

export async function astraRequest<T>(
  method: string, path: string, data?: object, messageId?: string,
): Promise<T> {
  const headers = new Headers()
  if (data) headers.set('Content-Type', 'application/json')
  if (messageId) headers.set('X-Message-ID', messageId)
  const response = await astraFetch(path, {
    method, headers, body: data ? JSON.stringify(data) : undefined,
  })
  if (!response.ok) throw new AstraCallsError(response.status)
  if (response.status === 204) return undefined as T
  return response.json() as Promise<T>
}

export function astraRecipient(value: string): string {
  return value.replace(/@c\.us$/, '@s.whatsapp.net')
}

export function astraPhone(jid: string | undefined): string | null {
  if (!jid) return null
  const match = /^(\d{8,15})(?::\d+)?(?:@s\.whatsapp\.net|@c\.us)?$/.exec(jid.trim())
  return match?.[1] ?? null
}

export async function astraSend(
  session: string, kind: string, to: string, data: object, messageId?: string,
): Promise<{ messageId: string }> {
  const result = await astraRequest<{ id?: string }>(
    'POST', `${astraSessionPath(session)}/messages/${kind}`, { to: astraRecipient(to), ...data }, messageId,
  )
  if (!result.id) throw new AstraCallsError(502, 'O AstraCalls não confirmou o ID da mensagem.')
  return { messageId: result.id }
}

/**
 * Extrai o ID nu da mensagem do WhatsApp (`3EB0...`), removendo o envelope
 * serializado do WAHA (`true_<jid>_<stanza>[_<participante>]`) quando existir.
 * IDs que já estão crus (AstraCalls / Meta `wamid.*`) voltam intactos.
 */
export function astraBareMessageId(messageId: string): string {
  const raw = (messageId ?? '').trim()
  if (!raw) return raw
  const match = /^(?:true|false)_[^_]+@(?:c\.us|s\.whatsapp\.net|g\.us|lid)_([^_]+)(?:_.*)?$/.exec(raw)
  return match?.[1] ?? raw
}

export function astraQuote(id: string | null | undefined) {
  return id ? { quotedMessageId: astraBareMessageId(id) } : {}
}

export const ASTRA_MEDIA_PREFIX = 'astra_'

export function astraMediaId(session: string, id: string): string {
  return ASTRA_MEDIA_PREFIX + Buffer.from(JSON.stringify([session, id])).toString('base64url')
}

export function astraMediaReference(mediaId: string): [string, string] | null {
  if (!mediaId.startsWith(ASTRA_MEDIA_PREFIX) || mediaId.length > 1024) return null
  try {
    const value: unknown = JSON.parse(Buffer.from(mediaId.slice(ASTRA_MEDIA_PREFIX.length), 'base64url').toString('utf8'))
    if (Array.isArray(value) && value.length === 2 && value.every((part) => typeof part === 'string' && /^[\w-]{1,200}$/.test(part))) {
      return [value[0], value[1]]
    }
  } catch {
    return null
  }
  return null
}

export function astraMediaPath(session: string, id: string): string {
  return `${astraSessionPath(session)}/messages/${encodeURIComponent(id)}/media`
}

const GROUP_NAME_TTL_MS = 10 * 60 * 1000
const GROUP_NAME_TIMEOUT_MS = 1_200
const astraGroupNameCache = new Map<string, { name: string; expiresAt: number }>()

export function clearAstraGroupNameCache(): void {
  astraGroupNameCache.clear()
}

export async function fetchAstraGroupName(session: string, groupJid: string): Promise<string | null> {
  const key = `${session}:${groupJid}`
  const now = Date.now()
  const cached = astraGroupNameCache.get(key)
  if (cached && cached.expiresAt > now) return cached.name
  try {
    const response = await astraFetch(
      `${astraSessionPath(session)}/groups/${encodeURIComponent(groupJid)}`,
      { method: 'GET', signal: AbortSignal.timeout(GROUP_NAME_TIMEOUT_MS) },
    )
    if (!response.ok) return cached?.name ?? null
    const data = (await response.json()) as { name?: string; subject?: string }
    const name = (data.name ?? data.subject ?? '').trim()
    if (!name) return cached?.name ?? null
    astraGroupNameCache.set(key, { name, expiresAt: now + GROUP_NAME_TTL_MS })
    return name
  } catch {
    return cached?.name ?? null
  }
}
