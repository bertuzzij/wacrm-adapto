export const SUMMARY_LIMIT_OPTIONS = [15, 20, 30, 50] as const;
export type SummaryLimitOption = (typeof SUMMARY_LIMIT_OPTIONS)[number];
export const DEFAULT_SUMMARY_LIMIT: SummaryLimitOption = 20;

export type SummaryFieldKey =
  | 'context'
  | 'objective'
  | 'need'
  | 'timing'
  | 'authority'
  | 'solution';

export interface ConversationSummaryPayload {
  /** Contexto · o que já sabemos (sempre preenchido). */
  context: string;
  /** Objetivo · o que busca (null quando não mencionado). */
  objective: string | null;
  /** Necessidade · o que precisa (null quando não mencionado). */
  need: string | null;
  /** Timing · quando avança (null quando não mencionado). */
  timing: string | null;
  /** Autoridade · quem participa (null quando não mencionado). */
  authority: string | null;
  /** Tipo de solução · o que atende (null quando não mencionado). */
  solution: string | null;
  /** Próximo passo / pendência atual (sempre preenchido). */
  next_step: string;
}

export interface ConversationSummaryRecord {
  id: string;
  conversation_id: string;
  summary: ConversationSummaryPayload;
  message_limit: number;
  messages_analyzed: number;
  last_message_id: string | null;
  last_message_at: string | null;
  provider: string | null;
  model: string | null;
  generated_by: string | null;
  generated_at: string;
}

export interface SummaryApiGetResponse {
  summary: ConversationSummaryRecord | null;
  new_messages_count: number;
  ai_configured: boolean;
}

export interface SummaryApiPostResponse {
  summary: ConversationSummaryRecord;
  new_messages_count: number;
}
