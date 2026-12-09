// ============================================================
// Entitlements — regras puras de planos, módulos e acesso a
// Configurações (sem I/O, 100% testáveis em Vitest).
//
// Espelha exatamente `public.account_has_module` na migration
// 081_account_entitlements_and_super_admin.sql.
// ============================================================

import {
  SECTION_META,
  type SettingsSection,
} from '@/components/settings/settings-sections';

export const ACCOUNT_PLANS = ['basic', 'intermediate', 'complete'] as const;
export type AccountPlan = (typeof ACCOUNT_PLANS)[number];

export const MODULE_KEYS = [
  'pipelines',
  'broadcasts',
  'templates',
  'automations',
  'flows',
  'ai_agents',
  'api',
] as const;
export type ModuleKey = (typeof MODULE_KEYS)[number];

export type ModuleOverrides = Partial<Record<ModuleKey, boolean>>;
export type ResolvedModules = Record<ModuleKey, boolean>;

export interface AccountEntitlements {
  plan: AccountPlan;
  overrides: ModuleOverrides;
  modules: ResolvedModules;
}

/**
 * Matriz padrão de módulos por pacote.
 * Módulos core (Painel, Caixa de entrada, Notificações, Contatos,
 * Central de Erros e Configurações essenciais) são sempre liberados.
 */
export const PLAN_DEFAULTS: Record<AccountPlan, ResolvedModules> = {
  basic: {
    pipelines: false,
    broadcasts: false,
    templates: false,
    automations: false,
    flows: false,
    ai_agents: false,
    api: false,
  },
  intermediate: {
    pipelines: true,
    broadcasts: true,
    templates: true,
    automations: false,
    flows: false,
    ai_agents: false,
    api: false,
  },
  complete: {
    pipelines: true,
    broadcasts: true,
    templates: true,
    automations: true,
    flows: true,
    ai_agents: true,
    api: true,
  },
};

export interface PlanMetadata {
  id: AccountPlan;
  label: string;
  description: string;
  highlights: string[];
}

export const PLAN_META: Record<AccountPlan, PlanMetadata> = {
  basic: {
    id: 'basic',
    label: 'Básico',
    description: 'Atendimento essencial pelo WhatsApp.',
    highlights: ['Painel', 'Caixa de entrada', 'Notificações', 'Contatos'],
  },
  intermediate: {
    id: 'intermediate',
    label: 'Intermediário',
    description: 'Inclui funil de vendas e campanhas em massa.',
    highlights: ['Tudo do Básico', 'Pipelines', 'Disparos', 'Templates'],
  },
  complete: {
    id: 'complete',
    label: 'Completo',
    description: 'Todos os recursos da plataforma liberados.',
    highlights: [
      'Tudo do Intermediário',
      'Automações',
      'Fluxos',
      'Agentes e recursos de IA',
      'Chaves de API e Webhooks',
    ],
  },
};

export interface ModuleMetadata {
  key: ModuleKey;
  label: string;
  description: string;
  minPlan: AccountPlan;
}

export const MODULE_META: Record<ModuleKey, ModuleMetadata> = {
  pipelines: {
    key: 'pipelines',
    label: 'Pipelines e Negócios',
    description:
      'Funis Kanban, oportunidades, métricas de negócios no Painel e moeda em Configurações.',
    minPlan: 'intermediate',
  },
  broadcasts: {
    key: 'broadcasts',
    label: 'Disparos',
    description: 'Campanhas de envio em massa e indicadores de leitura.',
    minPlan: 'intermediate',
  },
  templates: {
    key: 'templates',
    label: 'Templates de Mensagem',
    description:
      'Gestão de templates Meta em Configurações e seletor de templates na Caixa de entrada.',
    minPlan: 'intermediate',
  },
  automations: {
    key: 'automations',
    label: 'Automações',
    description: 'Regras automáticas por gatilho, espera e execução agendada.',
    minPlan: 'complete',
  },
  flows: {
    key: 'flows',
    label: 'Fluxos',
    description: 'Construtor visual de fluxos conversacionais interativos.',
    minPlan: 'complete',
  },
  ai_agents: {
    key: 'ai_agents',
    label: 'Agentes e IA na Inbox',
    description:
      'Agentes de IA, base de conhecimento, auto-resposta, rascunho IA e corretor ortográfico IA.',
    minPlan: 'complete',
  },
  api: {
    key: 'api',
    label: 'Chaves de API e Webhooks',
    description: 'Acesso à API pública (/api/v1) e webhooks de saída.',
    minPlan: 'complete',
  },
};

export function isAccountPlan(value: unknown): value is AccountPlan {
  return (
    typeof value === 'string' &&
    (ACCOUNT_PLANS as readonly string[]).includes(value)
  );
}

export function isModuleKey(value: unknown): value is ModuleKey {
  return (
    typeof value === 'string' &&
    (MODULE_KEYS as readonly string[]).includes(value)
  );
}

/**
 * Sanitiza um objeto arbitrário de overrides (vindo do banco ou API),
 * preservando apenas chaves válidas com valores booleanos explícitos.
 */
export function sanitizeModuleOverrides(raw: unknown): ModuleOverrides {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return {};
  }
  const result: ModuleOverrides = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (isModuleKey(k) && typeof v === 'boolean') {
      result[k] = v;
    }
  }
  return result;
}

/**
 * Remove overrides redundantes que já coincidem com o padrão do plano,
 * mantendo o JSON salvo no banco enxuto e previsível.
 */
export function compactModuleOverrides(
  plan: AccountPlan,
  overrides: ModuleOverrides
): ModuleOverrides {
  const defaults = PLAN_DEFAULTS[plan];
  const compacted: ModuleOverrides = {};
  for (const key of MODULE_KEYS) {
    const value = overrides[key];
    if (typeof value === 'boolean' && value !== defaults[key]) {
      compacted[key] = value;
    }
  }
  return compacted;
}

/**
 * Resolve o estado efetivo de cada módulo combinando plano + overrides.
 */
export function resolveModules(
  plan: AccountPlan,
  overrides: ModuleOverrides = {}
): ResolvedModules {
  const defaults = PLAN_DEFAULTS[plan];
  const clean = sanitizeModuleOverrides(overrides);
  const resolved = {} as ResolvedModules;
  for (const key of MODULE_KEYS) {
    resolved[key] = typeof clean[key] === 'boolean' ? clean[key] : defaults[key];
  }
  return resolved;
}

export function buildEntitlements(
  plan: AccountPlan,
  rawOverrides?: unknown
): AccountEntitlements {
  const overrides = sanitizeModuleOverrides(rawOverrides);
  return {
    plan,
    overrides,
    modules: resolveModules(plan, overrides),
  };
}

export function hasModule(
  modules: ResolvedModules | null | undefined,
  key: ModuleKey
): boolean {
  if (!modules) return false;
  return Boolean(modules[key]);
}

/**
 * Mapeamento de rotas do dashboard para o módulo exigido.
 * Rotas não listadas aqui pertencem ao core (sempre liberadas).
 */
const ROUTE_MODULE_PREFIXES: ReadonlyArray<{
  prefix: string;
  module: ModuleKey;
}> = [
  { prefix: '/pipelines', module: 'pipelines' },
  // Relatórios são parte do funil, não um módulo vendido à parte.
  { prefix: '/reports', module: 'pipelines' },
  { prefix: '/broadcasts', module: 'broadcasts' },
  { prefix: '/automations', module: 'automations' },
  { prefix: '/flows', module: 'flows' },
  { prefix: '/agents', module: 'ai_agents' },
];

export function requiredModuleForPath(pathname: string): ModuleKey | null {
  const normalized = pathname.trim();
  for (const { prefix, module } of ROUTE_MODULE_PREFIXES) {
    if (normalized === prefix || normalized.startsWith(`${prefix}/`)) {
      return module;
    }
  }
  return null;
}

/**
 * Mapeamento de seções de Configurações para o módulo exigido.
 */
export function requiredModuleForSettingsSection(
  section: SettingsSection
): ModuleKey | null {
  switch (section) {
    case 'deals':
      return 'pipelines';
    case 'templates':
      return 'templates';
    case 'api':
      return 'api';
    default:
      return null;
  }
}

/**
 * Decide se o usuário pode acessar uma seção específica de Configurações,
 * combinando:
 *   1. Papel: grupo `workspace` ("Espaço de trabalho") é exclusivo de admin/owner
 *      (`canEditSettings === true`). Agentes e visualizadores acessam apenas
 *      `top` (`overview`) e `account` ("Conta").
 *   2. Módulo: seções vinculadas a módulos opcionais (`deals`, `templates`, `api`)
 *      exigem que o módulo esteja liberado no plano/overrides.
 */
export function canAccessSettingsSection(
  section: SettingsSection,
  opts: {
    canEditSettings: boolean;
    hasModule: (key: ModuleKey) => boolean;
  }
): boolean {
  const meta = SECTION_META[section];
  if (!meta) return false;

  if (meta.group === 'workspace' && !opts.canEditSettings) {
    return false;
  }

  const requiredModule = requiredModuleForSettingsSection(section);
  if (requiredModule && !opts.hasModule(requiredModule)) {
    return false;
  }

  return true;
}
