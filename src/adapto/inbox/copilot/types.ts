/**
 * Tipos do Copilot de conversa da Inbox.
 *
 * O Copilot é um painel flutuante: o atendente aciona, a IA lê as últimas
 * mensagens da conversa e devolve diagnóstico, orientação de condução e uma
 * resposta sugerida pronta para revisar e enviar.
 */

export interface CopilotAnalysisPayload {
  /** O que está acontecendo agora na conversa. */
  situation: string;
  /** Intenção detectada (compra, suporte, orçamento, cobrança...). */
  intent: string | null;
  /** O que trava a conversa ou falta para avançar. */
  blocker: string | null;
  /** Como o atendente deve conduzir o próximo passo. */
  guidance: string;
  /** Pergunta que destrava a conversa (null quando não faz sentido). */
  question: string | null;
  /** Mensagem pronta para o atendente revisar e enviar. */
  suggested_reply: string | null;
  /** Dado que precisa ser confirmado antes de prometer algo ao cliente. */
  needs_check: string | null;
}

export interface CopilotAnalysis extends CopilotAnalysisPayload {
  /** Quantas mensagens entraram na análise. */
  messages_analyzed: number;
  /** `created_at` da última mensagem analisada — base do aviso de desatualizado. */
  analyzed_through: string | null;
  generated_at: string;
}

export interface CopilotApiResponse {
  analysis: CopilotAnalysis;
}
