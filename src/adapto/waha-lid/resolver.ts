// ============================================================
// Orquestrador de resolução LID -> telefone em camadas.
//
// Camada 1: Payload inline (GOWS SenderAlt/RecipientAlt, Baileys remoteJidAlt)
//           — 0ms, zero rede, imune a queda do túnel.
// Camada 2: Cache local `waha_lid_map` no Supabase
//           — resolve mesmo quando o WAHA não envia SenderAlt e o túnel cai.
// Camada 3: API WAHA `GET /api/{session}/lids/{lid}`
//           — timeout de 5s + 2 retries em falhas transitórias (túnel/5xx).
// Camada 4: Diagnóstico estruturado para registro em `adapto_system_errors`.
// ============================================================

import type { SupabaseClient } from '@supabase/supabase-js';
import {
  wahaResolveLidDetailed,
  type WahaLidLookupResult,
} from '@/lib/whatsapp/waha';
import {
  extractLidFromPayload,
  extractPhoneFromPayload,
  type LidExtractionPayload,
  type ResolutionDirection,
} from './extract';

export interface LidResolutionDiagnostics {
  chatId: string | null;
  lid: string | null;
  direction: ResolutionDirection;
  payloadChecked: boolean;
  payloadSource: string | null;
  cacheChecked: boolean;
  cacheHit: boolean;
  wahaAttempts: number;
  wahaLastError?: {
    code: string;
    httpStatus?: number;
    detail?: string;
  };
}

export interface LidResolutionFailure {
  code: string;
  message: string;
  diagnostics: LidResolutionDiagnostics;
}

export interface LidResolutionResult {
  phone: string | null;
  lid: string | null;
  resolvedVia: 'payload' | 'cache' | 'waha_api' | null;
  diagnostics: LidResolutionDiagnostics;
  failure?: LidResolutionFailure;
}

const RETRY_DELAYS_MS = [400, 1_000];

const defaultSleep = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

async function saveLidMapping(
  db: SupabaseClient | null | undefined,
  accountId: string | null | undefined,
  lid: string,
  phone: string,
  source: 'payload' | 'waha_api',
): Promise<void> {
  if (!db || !accountId) return;
  try {
    await db.from('waha_lid_map').upsert(
      {
        account_id: accountId,
        lid,
        phone,
        source,
        updated_at: new Date().toISOString(),
      },
      { onConflict: 'account_id,lid' },
    );
  } catch (err) {
    // Cache é best-effort: nunca derruba o processamento da mensagem.
    console.warn('[waha-lid] failed to upsert waha_lid_map:', err);
  }
}

async function lookupCachedLid(
  db: SupabaseClient | null | undefined,
  accountId: string | null | undefined,
  lid: string,
): Promise<string | null> {
  if (!db || !accountId) return null;
  try {
    const { data, error } = await db
      .from('waha_lid_map')
      .select('phone')
      .eq('account_id', accountId)
      .eq('lid', lid)
      .maybeSingle();
    if (error || !data?.phone) return null;
    return String(data.phone);
  } catch {
    return null;
  }
}

function describeFailure(
  wahaError: { code: string; httpStatus?: number; detail?: string } | undefined,
  lid: string | null,
): { code: string; message: string } {
  if (!lid) {
    return {
      code: 'missing_sender_id',
      message: 'Evento sem telefone válido e sem identificador LID para conversão.',
    };
  }
  switch (wahaError?.code) {
    case 'timeout':
      return {
        code: 'waha_timeout',
        message:
          'Tempo esgotado ao consultar o WAHA para converter o LID em telefone (possível instabilidade no túnel).',
      };
    case 'unreachable':
      return {
        code: 'waha_unreachable',
        message:
          'Não foi possível conectar ao WAHA para converter o LID em telefone (túnel ou serviço indisponível).',
      };
    case 'http_error':
      return {
        code: `waha_http_${wahaError.httpStatus ?? 'error'}`,
        message: `O WAHA respondeu HTTP ${wahaError.httpStatus ?? '?'} ao tentar converter o LID em telefone.`,
      };
    case 'invalid_phone':
      return {
        code: 'lid_invalid_phone',
        message: 'O WAHA devolveu um telefone inválido para este LID.',
      };
    case 'not_found':
    default:
      return {
        code: 'lid_not_found',
        message:
          'O WAHA não possui mapeamento de telefone para este LID e o payload não trouxe número alternativo.',
      };
  }
}

export async function resolveWahaPhone(args: {
  db?: SupabaseClient | null;
  accountId?: string | null;
  chatId: string | null | undefined;
  payload: LidExtractionPayload;
  direction: ResolutionDirection;
  myPhone?: string | null;
  /** Injetável para testes unitários. */
  wahaLookup?: (lid: string) => Promise<WahaLidLookupResult>;
  /** Injetável para testes unitários. */
  sleep?: (ms: number) => Promise<void>;
}): Promise<LidResolutionResult> {
  const lid = extractLidFromPayload(args.chatId, args.payload, args.direction);
  const diagnostics: LidResolutionDiagnostics = {
    chatId: args.chatId ?? null,
    lid,
    direction: args.direction,
    payloadChecked: true,
    payloadSource: null,
    cacheChecked: false,
    cacheHit: false,
    wahaAttempts: 0,
  };

  // Camada 1: extração direta do payload (GOWS + Baileys)
  const fromPayload = extractPhoneFromPayload(args.chatId, args.payload, {
    direction: args.direction,
    myPhone: args.myPhone,
  });

  if (fromPayload) {
    diagnostics.payloadSource = fromPayload.source;
    if (lid) {
      await saveLidMapping(args.db, args.accountId, lid, fromPayload.phone, 'payload');
    }
    return {
      phone: fromPayload.phone,
      lid,
      resolvedVia: 'payload',
      diagnostics,
    };
  }

  // Sem telefone no payload e sem LID: não há o que consultar.
  if (!lid) {
    const desc = describeFailure(undefined, null);
    return {
      phone: null,
      lid: null,
      resolvedVia: null,
      diagnostics,
      failure: {
        code: desc.code,
        message: desc.message,
        diagnostics,
      },
    };
  }

  // Camada 2: cache local `waha_lid_map`
  if (args.db && args.accountId) {
    diagnostics.cacheChecked = true;
    const cached = await lookupCachedLid(args.db, args.accountId, lid);
    if (cached) {
      diagnostics.cacheHit = true;
      return {
        phone: cached,
        lid,
        resolvedVia: 'cache',
        diagnostics,
      };
    }
  }

  // Camada 3: WAHA `/api/{session}/lids/{lid}` com timeout + retry transitório
  const lookup = args.wahaLookup ?? ((id: string) => wahaResolveLidDetailed(id));
  const sleep = args.sleep ?? defaultSleep;
  const maxAttempts = RETRY_DELAYS_MS.length + 1;

  let lastErr: { code: string; httpStatus?: number; detail?: string } | undefined;

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    diagnostics.wahaAttempts = attempt + 1;
    const res = await lookup(lid);
    if (res.ok) {
      await saveLidMapping(args.db, args.accountId, lid, res.phone, 'waha_api');
      return {
        phone: res.phone,
        lid,
        resolvedVia: 'waha_api',
        diagnostics,
      };
    }

    lastErr = {
      code: res.code,
      ...(res.httpStatus !== undefined ? { httpStatus: res.httpStatus } : {}),
      ...(res.detail ? { detail: res.detail } : {}),
    };

    if (!res.retryable || attempt >= RETRY_DELAYS_MS.length) {
      break;
    }

    await sleep(RETRY_DELAYS_MS[attempt]);
  }

  // Camada 4: falha registrada com diagnóstico completo
  diagnostics.wahaLastError = lastErr;
  const desc = describeFailure(lastErr, lid);

  return {
    phone: null,
    lid,
    resolvedVia: null,
    diagnostics,
    failure: {
      code: desc.code,
      message: desc.message,
      diagnostics,
    },
  };
}
