// ============================================================
// Recuperação de Base de Conhecimento filtrada por agente.
//
// - kb_mode === 'none'     → []
// - kb_mode === 'all'      → delega para `retrieveKnowledge` padrão
// - kb_mode === 'selected' → busca híbrida (semântica + FTS) restrita
//                            aos `kb_document_ids` vinculados ao agente
//                            via RPCs SECURITY INVOKER da migration 089.
// ============================================================

import type { SupabaseClient } from '@supabase/supabase-js';
import type { AiConfig } from '@/lib/ai/types';
import { retrieveKnowledge } from '@/lib/ai/knowledge';
import { embedTexts, toVectorLiteral } from '@/lib/ai/embeddings';
import type { AgentKbMode } from '../types';

interface MatchRow {
  id: string;
  content: string;
}

export async function retrieveScopedKnowledge(
  db: SupabaseClient,
  accountId: string,
  config: Pick<AiConfig, 'embeddingsApiKey'>,
  queryText: string,
  kbMode: AgentKbMode,
  kbDocumentIds: readonly string[],
  k = 5,
): Promise<string[]> {
  if (kbMode === 'none') return [];
  if (kbMode === 'all') {
    return retrieveKnowledge(db, accountId, config, queryText, k);
  }

  const query = queryText.trim();
  const docIds = kbDocumentIds.filter((id) => typeof id === 'string' && id.trim().length > 0);
  if (!query || docIds.length === 0 || k <= 0) return [];

  // Evita chamada paga de embedding se não houver nenhum chunk nesses documentos.
  try {
    const { count, error } = await db
      .from('ai_knowledge_chunks')
      .select('id', { count: 'exact', head: true })
      .eq('account_id', accountId)
      .in('document_id', docIds);
    if (error || !count) return [];
  } catch {
    return [];
  }

  const picked = new Map<string, string>();

  if (config.embeddingsApiKey) {
    try {
      const [queryEmbedding] = await embedTexts(config.embeddingsApiKey, [query]);
      if (queryEmbedding) {
        const { data, error } = await db.rpc(
          'adapto_match_ai_knowledge_semantic_scoped',
          {
            p_account_id: accountId,
            p_query_embedding: toVectorLiteral(queryEmbedding),
            p_document_ids: docIds,
            p_match_count: k,
          },
        );
        if (!error && Array.isArray(data)) {
          for (const row of data as MatchRow[]) picked.set(row.id, row.content);
        }
      }
    } catch (err) {
      console.error(
        '[ai orchestration] scoped semantic retrieval failed, falling back to FTS:',
        err,
      );
    }
  }

  if (picked.size < k) {
    try {
      const { data, error } = await db.rpc('adapto_match_ai_knowledge_fts_scoped', {
        p_account_id: accountId,
        p_query: query,
        p_document_ids: docIds,
        p_match_count: k,
      });
      if (!error && Array.isArray(data)) {
        for (const row of data as MatchRow[]) {
          if (picked.size >= k) break;
          if (!picked.has(row.id)) picked.set(row.id, row.content);
        }
      }
    } catch (err) {
      console.error('[ai orchestration] scoped lexical retrieval failed:', err);
    }
  }

  return Array.from(picked.values()).slice(0, k);
}
