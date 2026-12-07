// ============================================================
// Tipos de domínio da Orquestração Multi-Agente de IA.
// ============================================================

import type { AiProvider } from '@/lib/ai/types';
import type { AccountMember, Tag } from '@/types';

export type AgentKbMode = 'all' | 'selected' | 'none';
export type RoutingMatchType = 'intent' | 'keyword' | 'tag';
export type RoutingTargetType = 'ai_agent' | 'human_agent' | 'human_queue';
export type NoMatchFallbackAction = 'default_agent' | 'legacy_prompt' | 'handoff_human';
export type LimitReachedAction = 'silent_pause' | 'handoff_with_message';
export type ErrorFallbackAction = 'silent' | 'handoff_with_message';

export interface AiSpecialistAgent {
  id: string;
  account_id: string;
  name: string;
  slug: string;
  description: string;
  system_prompt: string;
  include_global_context: boolean;
  model_override: string | null;
  kb_mode: AgentKbMode;
  kb_document_ids: string[];
  handoff_agent_id: string | null;
  handoff_message: string | null;
  apply_tag_ids: string[];
  max_replies: number | null;
  can_transfer_to_agents: boolean;
  is_default: boolean;
  is_active: boolean;
  sort_order: number;
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

export interface AiRoutingRule {
  id: string;
  account_id: string;
  name: string;
  priority: number;
  is_active: boolean;
  match_type: RoutingMatchType;
  intent_description: string | null;
  keywords: string[];
  required_tag_ids: string[];
  target_type: RoutingTargetType;
  target_ai_agent_id: string | null;
  target_human_agent_id: string | null;
  apply_tag_ids: string[];
  handoff_message: string | null;
  override_active_agent: boolean;
  created_at: string;
  updated_at: string;
}

export interface AiRoutingSettings {
  id?: string;
  account_id?: string;
  is_enabled: boolean;
  router_model_override: string | null;
  sticky_agent: boolean;
  re_evaluate_intent_every_turn: boolean;
  no_match_action: NoMatchFallbackAction;
  fallback_ai_agent_id: string | null;
  fallback_human_agent_id: string | null;
  handoff_fallback_message: string | null;
  on_limit_reached_action: LimitReachedAction;
  limit_reached_message: string | null;
  on_error_action: ErrorFallbackAction;
  error_fallback_message: string | null;
  fallback_model: string | null;
  created_at?: string;
  updated_at?: string;
}

export type RoutingEventKind =
  | 'rule_keyword'
  | 'rule_tag'
  | 'rule_intent'
  | 'agent_intent'
  | 'sticky_kept'
  | 'agent_transfer'
  | 'fallback_default_agent'
  | 'fallback_legacy_prompt'
  | 'fallback_handoff'
  | 'limit_reached'
  | 'error_fallback'
  | 'manual_override';

export interface RoutingEvent {
  at: string;
  kind: RoutingEventKind;
  ruleId?: string | null;
  ruleName?: string | null;
  fromAgentId?: string | null;
  fromAgentName?: string | null;
  toAgentId?: string | null;
  toAgentName?: string | null;
  humanAgentId?: string | null;
  reason?: string | null;
  appliedTagIds?: string[];
  usedFallbackModel?: boolean;
}

export interface AiConversationState {
  id: string;
  account_id: string;
  conversation_id: string;
  active_agent_id: string | null;
  last_rule_id: string | null;
  last_route_reason: string | null;
  routing_history: RoutingEvent[];
  updated_at: string;
}

export interface KnowledgeDocSummary {
  id: string;
  title: string;
  updated_at: string;
}

export interface AiConfigSummary {
  configured: boolean;
  provider: AiProvider | null;
  model: string | null;
  isActive: boolean;
  autoReplyEnabled: boolean;
  autoReplyMaxPerConversation: number;
  handoffAgentId: string | null;
}

export interface OrchestrationOverview {
  settings: AiRoutingSettings;
  agents: AiSpecialistAgent[];
  rules: AiRoutingRule[];
  knowledgeDocuments: KnowledgeDocSummary[];
  tags: Tag[];
  members: AccountMember[];
  aiConfig: AiConfigSummary;
}

export type RoutingDecision =
  | {
      kind: 'ai_agent';
      agent: AiSpecialistAgent;
      source: Exclude<RoutingEventKind, 'agent_transfer' | 'limit_reached' | 'error_fallback' | 'manual_override'>;
      rule?: AiRoutingRule;
      reason: string;
      applyTagIds: string[];
    }
  | {
      kind: 'legacy_prompt';
      source: 'fallback_legacy_prompt';
      reason: string;
      applyTagIds: string[];
    }
  | {
      kind: 'human_handoff';
      source: 'rule_keyword' | 'rule_tag' | 'rule_intent' | 'fallback_handoff';
      rule?: AiRoutingRule;
      humanAgentId: string | null;
      handoffMessage: string | null;
      reason: string;
      applyTagIds: string[];
    };

export interface OrchestratedTrace {
  source: RoutingEventKind;
  ruleId: string | null;
  ruleName: string | null;
  agentId: string | null;
  agentName: string | null;
  agentSlug: string | null;
  transferredFromAgentName: string | null;
  modelUsed: string | null;
  usedFallbackModel: boolean;
  appliedTagIds: string[];
  handoff: boolean;
  handoffTargetHumanId: string | null;
  handoffMessageSent: string | null;
  reason: string | null;
}

export interface OrchestratedTurnResult {
  reply: string;
  handoff: boolean;
  activeAgentId: string | null;
  activeAgentName: string | null;
  handoffTargetHumanId: string | null;
  handoffSummary: string | null;
  appliedTagIds: string[];
  trace: OrchestratedTrace;
  events: RoutingEvent[];
}
