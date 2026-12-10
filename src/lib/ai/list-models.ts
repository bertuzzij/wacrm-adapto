// ============================================================
// Lista os modelos disponíveis na chave da conta.
//
// O formulário de IA guarda o modelo como texto livre — quem chega de
// outro provider não sabe o id exato ("gpt-4o-mini"? "gpt-5.4-mini"?
// "meta-llama/..."? "llama-3.3-70b-versatile"?). Cada provider expõe os
// ids via `GET /models`; aqui isso vira uma lista para o seletor.
//
// É LEITURA apenas: usa a mesma chave configurada (ou a que o admin
// acabou de digitar no formulário) e não valida credencial por geração.
// ============================================================

import { AiError, type AiProvider } from './types'
import {
  allowedPrivateHosts,
  normalizeOpenAiCompatibleBaseUrl,
} from './providers/openai-compatible'
import { isDeliverableUrl } from '@/lib/webhooks/ssrf'
import { getT } from '@/lib/i18n/translate'

const t = getT('LibErrors')

const OPENAI_MODELS_URL = 'https://api.openai.com/v1/models'
// `limit=1000` (o máximo) evita paginar: o picker quer a lista inteira,
// e o padrão da Anthropic é 20 por página.
const ANTHROPIC_MODELS_URL =
  'https://api.anthropic.com/v1/models?limit=1000'
const ANTHROPIC_VERSION = '2023-06-01'

/** Teto de itens devolvidos — a UI não precisa de milhares. */
const MAX_MODELS = 300

export interface ModelOption {
  id: string
  /** Nome legível quando o provider manda um (Anthropic manda). */
  label: string | null
}

export interface ListModelsArgs {
  provider: AiProvider
  apiKey: string
  /** Só para `openai_compatible`; ignorado nos providers nativos. */
  baseUrl?: string | null
}

export function modelsEndpointFor(
  provider: AiProvider,
  baseUrl: string | null,
): string {
  if (provider === 'openai') return OPENAI_MODELS_URL
  if (provider === 'anthropic') return ANTHROPIC_MODELS_URL

  // OpenAI-compatible: o config guarda a URL do chat; a listagem mora na
  // mesma raiz (`/models`). normalize devolve `.../chat/completions`.
  const chatUrl = normalizeOpenAiCompatibleBaseUrl(baseUrl ?? '')
  return chatUrl.replace(/\/chat\/completions$/, '/models')
}

interface RawModelsResponse {
  data?: unknown
  models?: unknown
}

export function parseModelsResponse(raw: RawModelsResponse): ModelOption[] {
  const source = Array.isArray(raw.data)
    ? raw.data
    : Array.isArray(raw.models)
      ? raw.models
      : []

  const out: ModelOption[] = []
  for (const item of source) {
    if (typeof item === 'string') {
      out.push({ id: item, label: null })
      continue
    }
    if (!item || typeof item !== 'object') continue
    const row = item as {
      id?: unknown
      name?: unknown
      display_name?: unknown
    }
    const id =
      typeof row.id === 'string' && row.id.trim()
        ? row.id.trim()
        : typeof row.name === 'string' && row.name.trim()
          ? row.name.trim()
          : null
    if (!id) continue
    const label =
      typeof row.display_name === 'string' && row.display_name.trim()
        ? row.display_name.trim()
        : null
    out.push({ id, label })
  }

  out.sort((a, b) => a.id.localeCompare(b.id))
  return out.slice(0, MAX_MODELS)
}

/**
 * Busca a lista de modelos do provider com a chave informada.
 *
 * Lança `AiError` com mensagem pronta para a UI (chave inválida, rede,
 * timeout). Lista vazia não é erro: devolve [] e a UI mantém o campo
 * de texto livre.
 */
export async function listProviderModels(
  args: ListModelsArgs,
): Promise<ModelOption[]> {
  const { provider, apiKey } = args
  const endpoint = modelsEndpointFor(provider, args.baseUrl ?? null)

  let deliverable = false
  try {
    deliverable = await isDeliverableUrl(endpoint, {
      allowPrivateHosts: allowedPrivateHosts(),
    })
  } catch {
    deliverable = false
  }
  if (!deliverable) {
    throw new AiError(t('ai.compatBlockedUrl', {
      envVar: 'AI_PROVIDER_ALLOWED_PRIVATE_HOSTS',
    }), { code: 'blocked_url', status: 400 })
  }

  const headers: Record<string, string> = {}
  if (provider === 'anthropic') {
    headers['x-api-key'] = apiKey
    headers['anthropic-version'] = ANTHROPIC_VERSION
  } else {
    headers.Authorization = `Bearer ${apiKey}`
  }

  let res: Response
  try {
    res = await fetch(endpoint, {
      method: 'GET',
      headers,
      redirect: 'manual',
      signal: AbortSignal.timeout(15_000),
    })
  } catch (err) {
    const name = err instanceof Error ? err.name : ''
    if (name === 'TimeoutError' || name === 'AbortError') {
      throw new AiError(t('ai.modelsTimeout'), { code: 'timeout', status: 504 })
    }
    throw new AiError(t('ai.modelsNetwork'), { code: 'network_error', status: 502 })
  }

  if (!res.ok) {
    if (res.status === 401 || res.status === 403) {
      throw new AiError(t('ai.modelsInvalidKey'), {
        code: 'invalid_key',
        status: 400,
      })
    }
    throw new AiError(t('ai.modelsFetchFailed', { status: res.status }), {
      code: 'models_fetch_failed',
      status: 502,
    })
  }

  const body = (await res.json().catch(() => null)) as RawModelsResponse | null
  if (!body) {
    throw new AiError(t('ai.modelsInvalidResponse'), {
      code: 'invalid_response',
      status: 502,
    })
  }

  return parseModelsResponse(body)
}
