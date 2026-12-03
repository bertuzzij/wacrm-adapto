// ============================================================
// Regras puras para anexos múltiplos de imagem no compositor.
//
// Sem React e sem I/O — toda decisão de validação, limite, foco da
// miniatura ativa, unicidade de nome para upload e montagem da fila de
// envio vive aqui para ser testável em unidade sem rede.
// ============================================================

import { kindForMime } from '../paste';

/**
 * Limite de imagens por lote no compositor.
 *
 * O endpoint `/api/whatsapp/send` tem rate limit de 60 req/min por
 * usuário (`RATE_LIMITS.send`). Travar o lote em 10 imagens evita
 * estourar 429 acidentalmente e mantém o preview leve mesmo no celular.
 */
export const MAX_MULTI_IMAGE_DRAFTS = 10;

/**
 * Intervalo entre envios consecutivos de um lote de imagens.
 *
 * Sem pausa, 4+ chamadas seguidas a `/api/whatsapp/send` (cada uma
 * baixando imagem no WAHA e disparando webhook de eco) podem derrubar
 * conexões keep-alive no proxy reverso / túnel Cloudflare com HTTP 502.
 */
export const MULTI_IMAGE_SEND_DELAY_MS = 450;

/**
 * Backoff para retry automático quando o gateway/proxy devolve 502/503/504
 * transitório (sem payload JSON de erro da aplicação).
 */
export const TRANSIENT_GATEWAY_RETRY_DELAYS_MS = [1200, 2500] as const;

/**
 * Identifica erro transitório de gateway/proxy (Cloudflare, Nginx, túnel)
 * onde vale tentar de novo automaticamente.
 *
 * Só considera transitório quando NÃO há `data.error` vindo da API do CRM:
 * um 502 com JSON `{ error: "Meta API error: ..." }` significa que o Next.js
 * processou a requisição e o provedor rejeitou explicitamente.
 */
export function isTransientGatewayError(
  status: number,
  hasAppErrorMessage: boolean,
): boolean {
  if (hasAppErrorMessage) return false;
  return status === 502 || status === 503 || status === 504;
}

export interface ImageDraftItem {
  /** Identificador local estável para key do React e remoção precisa. */
  id: string;
  kind: 'image';
  /** URL pública no bucket `chat-media`. */
  mediaUrl: string;
  /** Caminho do objeto no Storage (usado para GC se descartado). */
  path: string;
  /** Nome original do arquivo (para `alt` e acessibilidade). */
  filename: string;
  /** Legenda individual desta imagem (até MEDIA_CAPTION_MAX). */
  caption: string;
}

export interface MultiImageSendPayload {
  kind: 'image';
  mediaUrl: string;
  path: string;
  caption?: string;
  replyToId?: string;
}

export interface ImageBatchPlan<TFile extends { name: string; type: string; size: number } = File> {
  /** Imagens válidas prontas para upload, já cortadas no limite de vagas. */
  accepted: TFile[];
  /** Arquivos cujo MIME não é imagem aceita pelo WhatsApp. */
  unsupported: TFile[];
  /** Imagens válidas mas acima do teto de tamanho (5 MB). */
  tooLarge: TFile[];
  /** Quantidade de imagens válidas descartadas por exceder `MAX_MULTI_IMAGE_DRAFTS`. */
  overLimitCount: number;
}

/**
 * Classifica um conjunto de arquivos selecionados/colados em um plano de
 * upload, respeitando o limite de imagens já presentes no rascunho.
 *
 * Arquivos inválidos ou grandes demais nunca abortam os válidos do mesmo
 * lote — eles são separados para o chamador avisar via toast.
 */
export function planImageBatch<TFile extends { name: string; type: string; size: number }>(
  files: readonly TFile[],
  currentCount: number,
  maxBytes: number,
  maxDrafts: number = MAX_MULTI_IMAGE_DRAFTS,
): ImageBatchPlan<TFile> {
  const remaining = Math.max(0, maxDrafts - Math.max(0, currentCount));
  const accepted: TFile[] = [];
  const unsupported: TFile[] = [];
  const tooLarge: TFile[] = [];
  let overLimitCount = 0;

  for (const file of files) {
    if (kindForMime(file.type) !== 'image') {
      unsupported.push(file);
      continue;
    }
    if (file.size > maxBytes) {
      tooLarge.push(file);
      continue;
    }
    if (accepted.length >= remaining) {
      overLimitCount += 1;
      continue;
    }
    accepted.push(file);
  }

  return { accepted, unsupported, tooLarge, overLimitCount };
}

/**
 * Gera um nome de arquivo com sufixo único preservando a extensão.
 *
 * O `uploadAccountMedia` monta o caminho com `Date.now() + file.name` e
 * `upsert: false`. Ao subir várias imagens de uma vez (ou duas fotos com
 * o mesmo nome no mesmo milissegundo), o sufixo garante que nunca haja
 * colisão no Storage — sem precisar alterar o helper do upstream.
 */
export function uniqueBatchFileName(originalName: string, nonce: string): string {
  const safeNonce = nonce.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 12) || '1';
  const match = originalName.match(/^(.*?)(\.[^.]+)$/);
  if (!match) {
    const base = originalName || 'image';
    return `${base}-${safeNonce}`;
  }
  const [, stem, ext] = match;
  return `${stem || 'image'}-${safeNonce}${ext}`;
}

/**
 * Cria um `File` com nome único para upload, preservando o conteúdo e o
 * `type` MIME originais.
 */
export function uniqueUploadFile(file: File, nonce: string): File {
  return new File([file], uniqueBatchFileName(file.name, nonce), {
    type: file.type,
    lastModified: file.lastModified,
  });
}

/**
 * Calcula qual índice deve ficar ativo após remover um item da lista.
 *
 * - Se a lista ficar vazia, devolve `0`.
 * - Se removeu um item anterior ao ativo, o ativo recua 1 posição para
 *   continuar apontando para a mesma imagem.
 * - Se removeu o próprio ativo (ou além do fim), mantém na mesma posição
 *   ou recua para o novo último item.
 */
export function nextActiveIndexAfterRemove(
  currentLength: number,
  activeIndex: number,
  removedIndex: number,
): number {
  const nextLength = currentLength - 1;
  if (nextLength <= 0) return 0;
  if (removedIndex < activeIndex) {
    return Math.max(0, activeIndex - 1);
  }
  return Math.min(activeIndex, nextLength - 1);
}

/**
 * Converte os rascunhos em payloads ordenados para envio sequencial.
 *
 * `replyToId` vai apenas na primeira imagem — igual ao WhatsApp, onde
 * responder com várias fotos cita a mensagem original só na primeira em
 * vez de repetir o bloco de citação em todas.
 */
export function buildMediaSendPayloads(
  drafts: readonly ImageDraftItem[],
  replyToId?: string,
): MultiImageSendPayload[] {
  return drafts.map((draft, index) => ({
    kind: 'image',
    mediaUrl: draft.mediaUrl,
    path: draft.path,
    caption: draft.caption.trim() || undefined,
    replyToId: index === 0 ? replyToId : undefined,
  }));
}
