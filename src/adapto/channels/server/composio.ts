// ============================================================
// Cliente server-side do Composio (@composio/core).
//
// Regra do projeto: segredos (COMPOSIO_API_KEY, webhook secret)
// vivem EXCLUSIVAMENTE aqui no servidor — nunca no navegador.
// ============================================================

import { AuthConfigTypes, Composio } from '@composio/core';
import { composioUserIdForAccount } from '../rules';
import { recordSystemError } from '@/adapto/system-errors/server';
import { supabaseAdmin } from '@/lib/flows/admin-client';

const DEFAULT_EXEC_TIMEOUT_MS = 25_000;

let _client: Composio | null = null;
let _cachedApiKey: string | null = null;
let _cachedInstagramAuthConfigId: string | null = null;

export class ComposioNotConfiguredError extends Error {
  readonly status = 503 as const;
  readonly code = 'COMPOSIO_NOT_CONFIGURED' as const;

  constructor(
    message = 'Composio não configurado no servidor (defina COMPOSIO_API_KEY).',
  ) {
    super(message);
    this.name = 'ComposioNotConfiguredError';
  }
}

export class ComposioExecutionError extends Error {
  readonly status: number;
  readonly code = 'COMPOSIO_EXECUTION_ERROR' as const;

  constructor(message: string, status = 502) {
    super(message);
    this.name = 'ComposioExecutionError';
    this.status = status;
  }
}

export function getComposioApiKey(): string | null {
  const key = process.env.COMPOSIO_API_KEY?.trim();
  return key && key.length > 0 ? key : null;
}

export function isComposioConfigured(): boolean {
  return getComposioApiKey() !== null;
}

export function getConfiguredInstagramAuthConfigId(): string | null {
  const id = process.env.COMPOSIO_INSTAGRAM_AUTH_CONFIG_ID?.trim();
  return id && id.length > 0 ? id : null;
}

export function getComposioWebhookSecret(): string | null {
  const secret = process.env.COMPOSIO_WEBHOOK_SECRET?.trim();
  return secret && secret.length > 0 ? secret : null;
}

export function getOAuthStateSecret(): string {
  const secret =
    process.env.ENCRYPTION_KEY?.trim() ||
    process.env.COMPOSIO_API_KEY?.trim() ||
    process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();
  if (!secret) {
    throw new ComposioNotConfiguredError(
      'Chave de assinatura OAuth ausente (ENCRYPTION_KEY ou COMPOSIO_API_KEY).',
    );
  }
  return secret;
}

export function getComposioClient(): Composio {
  const apiKey = getComposioApiKey();
  if (!apiKey) {
    throw new ComposioNotConfiguredError();
  }
  if (_client && _cachedApiKey === apiKey) {
    return _client;
  }

  const pinnedVersion = process.env.COMPOSIO_TOOLKIT_VERSION_INSTAGRAM?.trim();
  _client = new Composio({
    apiKey,
    ...(pinnedVersion ? { toolkitVersions: { instagram: pinnedVersion } } : {}),
  });
  _cachedApiKey = apiKey;
  return _client;
}

/**
 * Resolve o Auth Config ID do toolkit `instagram`:
 *   1. Usa `COMPOSIO_INSTAGRAM_AUTH_CONFIG_ID` se definido no ambiente.
 *   2. Caso contrário, busca um Auth Config já existente para `instagram` no workspace.
 *   3. Se não houver nenhum, cria automaticamente um Auth Config com Composio Managed Auth.
 */
export async function resolveInstagramAuthConfigId(): Promise<string> {
  const envId = getConfiguredInstagramAuthConfigId();
  if (envId) return envId;
  if (_cachedInstagramAuthConfigId) return _cachedInstagramAuthConfigId;

  const composio = getComposioClient();
  const list = await composio.authConfigs.list({
    toolkit: 'instagram',
    limit: 20,
  });

  const enabled =
    list.items.find(
      (item) =>
        item.status === 'ENABLED' &&
        (item.isComposioManaged || item.authScheme === 'OAUTH2'),
    ) ?? list.items.find((item) => item.status === 'ENABLED');

  if (enabled?.id) {
    _cachedInstagramAuthConfigId = enabled.id;
    return enabled.id;
  }

  const created = await composio.authConfigs.create('instagram', {
    type: AuthConfigTypes.COMPOSIO_MANAGED,
    name: 'AdaptoConect Instagram',
  });

  _cachedInstagramAuthConfigId = created.id;
  return created.id;
}

/**
 * Gera um Composio Connect Link para a conta do CRM conectar seu Instagram via OAuth.
 */
export async function createInstagramConnectLink(params: {
  accountId: string;
  callbackUrl: string;
}): Promise<{
  connectedAccountId: string;
  redirectUrl: string;
  authConfigId: string;
  composioUserId: string;
}> {
  const composio = getComposioClient();
  const authConfigId = await resolveInstagramAuthConfigId();
  const composioUserId = composioUserIdForAccount(params.accountId);

  const request = await composio.connectedAccounts.link(
    composioUserId,
    authConfigId,
    {
      callbackUrl: params.callbackUrl,
      allowMultiple: true,
    },
  );

  if (!request.redirectUrl) {
    throw new ComposioExecutionError(
      'Composio não retornou a URL de autorização OAuth do Instagram.',
      502,
    );
  }

  return {
    connectedAccountId: request.id,
    redirectUrl: request.redirectUrl,
    authConfigId,
    composioUserId,
  };
}

/**
 * Busca a conexão ativa de Instagram no Composio para o `accountId` informado.
 */
export async function findActiveInstagramConnectionInComposio(
  accountId: string,
  preferredConnectedAccountId?: string | null,
): Promise<{
  id: string;
  status: string;
  authConfigId: string | null;
} | null> {
  const composio = getComposioClient();
  const composioUserId = composioUserIdForAccount(accountId);

  const list = await composio.connectedAccounts.list({
    userIds: [composioUserId],
    toolkitSlugs: ['instagram'],
    statuses: ['ACTIVE'],
    limit: 10,
  });

  if (!list.items || list.items.length === 0) {
    return null;
  }

  const chosen =
    (preferredConnectedAccountId
      ? list.items.find((item) => item.id === preferredConnectedAccountId)
      : undefined) ?? list.items[0];

  return {
    id: chosen.id,
    status: chosen.status,
    authConfigId: chosen.authConfig?.id ?? null,
  };
}

/**
 * Remove/desconecta uma conta conectada no Composio (best-effort).
 */
export async function disconnectComposioAccount(
  connectedAccountId: string,
): Promise<void> {
  const composio = getComposioClient();
  await composio.connectedAccounts.delete(connectedAccountId);
}

/**
 * Executa uma tool do toolkit `instagram` no Composio de forma tipada e segura.
 */
export async function executeInstagramTool<T = unknown>(params: {
  accountId: string;
  toolSlug: string;
  connectedAccountId?: string | null;
  arguments?: Record<string, unknown>;
  silentErrorLog?: boolean;
}): Promise<T> {
  const composio = getComposioClient();
  const composioUserId = composioUserIdForAccount(params.accountId);
  const pinnedVersion = process.env.COMPOSIO_TOOLKIT_VERSION_INSTAGRAM?.trim();

  try {
    const response = await composio.tools.execute(
      params.toolSlug,
      {
        userId: composioUserId,
        ...(params.connectedAccountId
          ? { connectedAccountId: params.connectedAccountId }
          : {}),
        arguments: params.arguments ?? {},
        ...(pinnedVersion
          ? { version: pinnedVersion }
          : { dangerouslySkipVersionCheck: true }),
      },
      {
        signal: AbortSignal.timeout(DEFAULT_EXEC_TIMEOUT_MS),
      },
    );

    if (!response.successful) {
      const errMsg =
        response.error || `Falha ao executar ${params.toolSlug} no Composio.`;
      throw new ComposioExecutionError(errMsg, 502);
    }

    return response.data as T;
  } catch (err) {
    const message =
      err instanceof Error ? err.message : 'Erro desconhecido no Composio';

    if (!params.silentErrorLog) {
      await recordSystemError(supabaseAdmin(), {
        accountId: params.accountId,
        source: 'composio_instagram',
        category: 'webhook_processing',
        errorCode: params.toolSlug,
        errorMessage: message,
        diagnostics: {
          toolSlug: params.toolSlug,
          connectedAccountId: params.connectedAccountId ?? null,
        },
      }).catch(() => {
        /* registro de erro é best-effort */
      });
    }

    if (
      err instanceof ComposioNotConfiguredError ||
      err instanceof ComposioExecutionError
    ) {
      throw err;
    }

    throw new ComposioExecutionError(message, 502);
  }
}

/**
 * Executa uma requisição HTTP autenticada diretamente na Graph API do Instagram
 * usando o token OAuth gerenciado pelo Composio (`tools.proxyExecute`).
 * Usado para endpoints oficiais da Meta que ainda não têm tool dedicada no toolkit
 * (ex.: envio de DM de áudio com `attachment.type = "audio"`).
 */
export async function proxyInstagramGraphPost<T = unknown>(params: {
  accountId: string;
  connectedAccountId: string;
  endpoint: string;
  body: Record<string, unknown>;
  errorCode?: string;
}): Promise<T> {
  const composio = getComposioClient();
  const composioUserId = composioUserIdForAccount(params.accountId);

  try {
    const response = await composio.tools.proxyExecute(
      {
        endpoint: params.endpoint,
        method: 'POST',
        connectedAccountId: params.connectedAccountId,
        userId: composioUserId,
        body: params.body,
      },
      {
        signal: AbortSignal.timeout(DEFAULT_EXEC_TIMEOUT_MS),
      },
    );

    if (response.status >= 400) {
      const errObj =
        response.data && typeof response.data === 'object'
          ? (response.data as { error?: { message?: string } })
          : null;
      const errMsg =
        errObj?.error?.message ||
        `Instagram Graph API retornou HTTP ${response.status}.`;
      throw new ComposioExecutionError(errMsg, 502);
    }

    return response.data as T;
  } catch (err) {
    const message =
      err instanceof Error ? err.message : 'Erro desconhecido no proxy Composio';

    await recordSystemError(supabaseAdmin(), {
      accountId: params.accountId,
      source: 'composio_instagram',
      category: 'webhook_processing',
      errorCode: params.errorCode ?? 'INSTAGRAM_PROXY_POST',
      errorMessage: message,
      diagnostics: {
        endpoint: params.endpoint,
        connectedAccountId: params.connectedAccountId,
      },
    }).catch(() => {
      /* best-effort */
    });

    if (
      err instanceof ComposioNotConfiguredError ||
      err instanceof ComposioExecutionError
    ) {
      throw err;
    }

    throw new ComposioExecutionError(message, 502);
  }
}
