import { NextResponse } from 'next/server'
import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { requireModule } from '@/adapto/entitlements/server'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'
import { decrypt } from '@/lib/whatsapp/encryption'
import { listProviderModels } from '@/lib/ai/list-models'
import { AiError, type AiProvider } from '@/lib/ai/types'
import { normalizeOpenAiCompatibleBaseUrl } from '@/lib/ai/providers/openai-compatible'
import { canReuseStoredAiKey } from '@/lib/ai/stored-key'
import { getT } from '@/lib/i18n/translate'

const t = getT('Api')

/**
 * POST /api/ai/models  (admin+)
 *
 * Body: { provider, base_url?, api_key? }
 * Returns: { models: [{ id, label }] }
 *
 * Alimenta o seletor de modelo do formulário de IA: consulta o
 * `GET /models` do provider com a chave informada. Quando `api_key` é
 * omitido, reusa a chave salva — assim o admin pode listar os modelos
 * de uma configuração existente sem redigitar a chave.
 */
export async function POST(request: Request) {
  try {
    const { supabase, accountId, userId } = await requireRole('admin')
    await requireModule(accountId, 'ai_agents')

    const limit = checkRateLimit(`ai-models:${userId}`, RATE_LIMITS.adminAction)
    if (!limit.success) return rateLimitResponse(limit)

    const body = await request.json().catch(() => null)
    if (!body || typeof body !== 'object') {
      return NextResponse.json(
        { error: t('common.invalidRequestBody') },
        { status: 400 },
      )
    }

    const provider = body.provider as AiProvider
    if (
      provider !== 'openai' &&
      provider !== 'anthropic' &&
      provider !== 'openai_compatible'
    ) {
      return NextResponse.json(
        { error: t('ai.providerInvalid') },
        { status: 400 },
      )
    }

    const baseUrlProvided = 'base_url' in body
    const requestedBaseUrl =
      typeof body.base_url === 'string' ? body.base_url.trim() : ''

    const rawKey = typeof body.api_key === 'string' ? body.api_key.trim() : ''

    interface StoredConfig {
      api_key: string
      provider: AiProvider
      base_url: string | null
    }

    let existing: StoredConfig | null = null

    let apiKeyPlain = rawKey
    if (!apiKeyPlain || provider === 'openai_compatible') {
      const { data } = await supabase
        .from('ai_configs')
        .select('api_key, provider, base_url')
        .eq('account_id', accountId)
        .maybeSingle()
      existing = data as unknown as StoredConfig | null
    }

    let baseUrl: string | null = null
    if (provider === 'openai_compatible') {
      const candidate = baseUrlProvided
        ? requestedBaseUrl
        : existing?.provider === 'openai_compatible'
          ? (existing.base_url ?? '').trim()
          : ''
      if (!candidate) {
        return NextResponse.json(
          { error: t('ai.baseUrlRequired'), code: 'invalid_base_url' },
          { status: 400 },
        )
      }
      try {
        normalizeOpenAiCompatibleBaseUrl(candidate)
      } catch (err) {
        return NextResponse.json(
          {
            error:
              err instanceof AiError ? err.message : t('ai.baseUrlInvalid'),
            code: 'invalid_base_url',
          },
          { status: 400 },
        )
      }
      baseUrl = candidate
    }

    if (!apiKeyPlain) {
      if (
        !existing?.api_key ||
        !canReuseStoredAiKey(existing, provider, baseUrl)
      ) {
        return NextResponse.json(
          { error: t('ai.enterApiKey'), code: 'api_key_required' },
          { status: 400 },
        )
      }
      try {
        apiKeyPlain = decrypt(existing.api_key)
      } catch {
        return NextResponse.json(
          { error: t('ai.storedKeyReenter'), code: 'key_decrypt_failed' },
          { status: 400 },
        )
      }
    }

    const models = await listProviderModels({
      provider,
      apiKey: apiKeyPlain,
      baseUrl,
    })

    return NextResponse.json({ models })
  } catch (err) {
    if (err instanceof AiError) {
      return NextResponse.json(
        { error: err.message, code: err.code },
        { status: err.status },
      )
    }
    return toErrorResponse(err)
  }
}
