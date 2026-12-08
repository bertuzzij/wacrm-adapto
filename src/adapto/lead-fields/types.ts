// ============================================================
// Dados do lead — tipos compartilhados.
//
// O catálogo mora em `custom_fields` (tabela do upstream) e os
// valores em `contact_custom_values`. Este módulo só descreve o
// formato na visão do produto: um campo tem TIPO, SEÇÃO e ORDEM,
// e o admin pode ARQUIVAR sem perder histórico.
// ============================================================

/**
 * Tipos suportados na Fase 1.
 *
 * Deixamos `file` de fora de propósito: upload exige bucket próprio
 * e não entrou no escopo. `field_type` no banco é TEXT sem CHECK,
 * então acrescentar um tipo no futuro não pede migration.
 */
export const LEAD_FIELD_TYPES = [
  'text',
  'textarea',
  'number',
  'money',
  'date',
  'datetime',
  'select',
  'multiselect',
  'checkbox',
  'phone',
  'email',
  'url',
] as const;

export type LeadFieldType = (typeof LEAD_FIELD_TYPES)[number];

/** Escopo do campo. `deal` está reservado para a ficha por negócio. */
export const LEAD_FIELD_SCOPES = ['contact', 'deal'] as const;
export type LeadFieldScope = (typeof LEAD_FIELD_SCOPES)[number];

export interface LeadFieldChoice {
  /** Valor gravado em `contact_custom_values.value`. */
  value: string;
  /** Rótulo exibido ao agente. */
  label: string;
}

export interface LeadFieldOptions {
  choices?: LeadFieldChoice[];
}

/**
 * Definição de campo como o painel e a Inbox a consomem.
 * Espelha `custom_fields` já com os metadados da migration 096.
 */
export interface LeadField {
  id: string;
  account_id: string;
  user_id: string;
  field_name: string;
  field_type: string;
  field_options: LeadFieldOptions | null;
  section: string | null;
  sort_order: number;
  is_required: boolean;
  is_active: boolean;
  show_in_inbox: boolean;
  placeholder: string | null;
  help_text: string | null;
  applies_to: string;
  created_at: string;
}

/** Valores do contato indexados por `custom_field_id`. */
export type LeadFieldValues = Record<string, string>;

export interface LeadFieldGroup {
  /** `null` = campos sem seção, sempre exibidos primeiro. */
  section: string | null;
  fields: LeadField[];
}

export interface LeadFieldCompletion {
  filled: number;
  total: number;
  /** Nomes dos obrigatórios ainda vazios, na ordem de exibição. */
  missingRequired: string[];
}
