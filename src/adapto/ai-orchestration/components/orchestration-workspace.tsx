'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import {
  ArrowDown,
  ArrowRight,
  ArrowUp,
  BookOpen,
  Bot,
  Cpu,
  GitBranch,
  Loader2,
  Pencil,
  Plus,
  ShieldAlert,
  Sparkles,
  Tag as TagIcon,
  Trash2,
  UserRound,
  Users,
  Wand2,
} from 'lucide-react';
import { useAuth } from '@/hooks/use-auth';
import { canEditSettings } from '@/lib/auth/roles';
import { fetchAccountMembers, memberLabel } from '@/lib/account/members';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Badge } from '@/components/ui/badge';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import type { AccountMember, Tag } from '@/types';
import { DEFAULT_ROUTING_SETTINGS, sortRulesByPriority } from '../rules';
import type {
  AiConfigSummary,
  AiRoutingRule,
  AiRoutingSettings,
  AiSpecialistAgent,
  ErrorFallbackAction,
  KnowledgeDocSummary,
  LimitReachedAction,
  NoMatchFallbackAction,
} from '../types';
import { AgentEditorDialog } from './agent-editor-dialog';
import { RoutingRuleDialog } from './routing-rule-dialog';

type SubSection = 'agents' | 'rules' | 'fallback';

const SENTINEL_NONE = '__none__';

export function AiOrchestrationWorkspace({
  onGoToSetup,
}: {
  onGoToSetup?: () => void;
}) {
  const { accountId, accountRole, profileLoading } = useAuth();
  const canEdit = accountRole ? canEditSettings(accountRole) : false;

  const [section, setSection] = useState<SubSection>('agents');
  const [loading, setLoading] = useState(true);
  const [savingSettings, setSavingSettings] = useState(false);
  const [creatingStarter, setCreatingStarter] = useState(false);

  const [settings, setSettings] = useState<AiRoutingSettings>({
    ...DEFAULT_ROUTING_SETTINGS,
  });
  const [agents, setAgents] = useState<AiSpecialistAgent[]>([]);
  const [rules, setRules] = useState<AiRoutingRule[]>([]);
  const [knowledgeDocuments, setKnowledgeDocuments] = useState<
    KnowledgeDocSummary[]
  >([]);
  const [tags, setTags] = useState<Tag[]>([]);
  const [members, setMembers] = useState<AccountMember[]>([]);
  const [aiConfig, setAiConfig] = useState<AiConfigSummary>({
    configured: false,
    provider: null,
    model: null,
    isActive: false,
    autoReplyEnabled: false,
    autoReplyMaxPerConversation: 3,
    handoffAgentId: null,
  });

  const [agentDialogOpen, setAgentDialogOpen] = useState(false);
  const [editingAgent, setEditingAgent] = useState<AiSpecialistAgent | null>(
    null,
  );
  const [ruleDialogOpen, setRuleDialogOpen] = useState(false);
  const [editingRule, setEditingRule] = useState<AiRoutingRule | null>(null);

  const loadedAccountRef = useRef<string | null>(null);

  const fetchOverview = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch('/api/adapto/ai/orchestration', {
        cache: 'no-store',
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(data.error ?? 'Falha ao carregar orquestração de agentes.');
        return;
      }
      setSettings({ ...DEFAULT_ROUTING_SETTINGS, ...(data.settings ?? {}) });
      setAgents(Array.isArray(data.agents) ? data.agents : []);
      setRules(Array.isArray(data.rules) ? data.rules : []);
      setKnowledgeDocuments(
        Array.isArray(data.knowledgeDocuments) ? data.knowledgeDocuments : [],
      );
      setTags(Array.isArray(data.tags) ? data.tags : []);
      if (data.aiConfig) setAiConfig(data.aiConfig);
    } catch {
      toast.error('Erro de rede ao carregar orquestração de agentes.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!accountId || loadedAccountRef.current === accountId) return;
    loadedAccountRef.current = accountId;
    void fetchOverview();
    void fetchAccountMembers().then(setMembers);
  }, [accountId, fetchOverview]);

  const tagsById = useMemo(() => new Map(tags.map((t) => [t.id, t])), [tags]);
  const agentsById = useMemo(
    () => new Map(agents.map((a) => [a.id, a])),
    [agents],
  );
  const membersById = useMemo(
    () => new Map(members.map((m) => [m.user_id, m])),
    [members],
  );
  const orderedRules = useMemo(() => sortRulesByPriority(rules), [rules]);

  const activeAgentsCount = agents.filter((a) => a.is_active).length;
  const activeRulesCount = rules.filter((r) => r.is_active).length;

  const patchSettings = async (
    partial: Partial<AiRoutingSettings>,
    successMsg?: string,
  ) => {
    setSavingSettings(true);
    try {
      const res = await fetch('/api/adapto/ai/orchestration', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(partial),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(data.error ?? 'Falha ao salvar configuração.');
        return false;
      }
      if (data.settings) {
        setSettings({ ...DEFAULT_ROUTING_SETTINGS, ...data.settings });
      }
      if (successMsg) toast.success(successMsg);
      return true;
    } catch {
      toast.error('Erro de rede ao salvar configuração.');
      return false;
    } finally {
      setSavingSettings(false);
    }
  };

  const handleToggleMaster = async (enabled: boolean) => {
    if (enabled && agents.length === 0) {
      toast.info(
        'Dica: crie pelo menos um agente especialista (ou use o modelo pronto) para aproveitar o roteamento.',
      );
    }
    setSettings((prev) => ({ ...prev, is_enabled: enabled }));
    const ok = await patchSettings(
      { is_enabled: enabled },
      enabled
        ? 'Orquestração multi-agente ativada.'
        : 'Orquestração multi-agente desativada (voltou ao prompt único).',
    );
    if (!ok) {
      setSettings((prev) => ({ ...prev, is_enabled: !enabled }));
    }
  };

  const handleCreateStarterPack = async () => {
    setCreatingStarter(true);
    try {
      const res = await fetch('/api/adapto/ai/orchestration/starter', {
        method: 'POST',
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(data.error ?? 'Não foi possível criar a estrutura inicial.');
        return;
      }
      toast.success(
        'Estrutura inicial criada: Triagem + Agente Vendedor + Suporte + 2 regras!',
      );
      await fetchOverview();
    } catch {
      toast.error('Erro de rede ao criar estrutura inicial.');
    } finally {
      setCreatingStarter(false);
    }
  };

  const handleToggleAgent = async (agent: AiSpecialistAgent, next: boolean) => {
    try {
      const res = await fetch(
        `/api/adapto/ai/orchestration/agents/${agent.id}`,
        {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ is_active: next }),
        },
      );
      if (!res.ok) {
        toast.error('Falha ao atualizar status do agente.');
        return;
      }
      setAgents((prev) =>
        prev.map((a) => (a.id === agent.id ? { ...a, is_active: next } : a)),
      );
    } catch {
      toast.error('Erro de rede ao atualizar agente.');
    }
  };

  const handleDeleteAgent = async (agent: AiSpecialistAgent) => {
    if (
      !window.confirm(
        `Excluir o agente especialista "${agent.name}"? Regras que apontam para ele precisarão de um novo destino.`,
      )
    ) {
      return;
    }
    try {
      const res = await fetch(
        `/api/adapto/ai/orchestration/agents/${agent.id}`,
        { method: 'DELETE' },
      );
      if (!res.ok) {
        toast.error('Falha ao excluir agente.');
        return;
      }
      toast.success(`Agente "${agent.name}" excluído.`);
      await fetchOverview();
    } catch {
      toast.error('Erro de rede ao excluir agente.');
    }
  };

  const handleToggleRule = async (rule: AiRoutingRule, next: boolean) => {
    try {
      const res = await fetch(`/api/adapto/ai/orchestration/rules/${rule.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ is_active: next }),
      });
      if (!res.ok) {
        toast.error('Falha ao atualizar regra.');
        return;
      }
      setRules((prev) =>
        prev.map((r) => (r.id === rule.id ? { ...r, is_active: next } : r)),
      );
    } catch {
      toast.error('Erro de rede ao atualizar regra.');
    }
  };

  const handleMoveRule = async (index: number, direction: -1 | 1) => {
    const targetIdx = index + direction;
    if (targetIdx < 0 || targetIdx >= orderedRules.length) return;
    const current = orderedRules[index];
    const swap = orderedRules[targetIdx];

    const currentPriority = current.priority;
    const swapPriority =
      swap.priority === currentPriority
        ? currentPriority + direction
        : swap.priority;

    try {
      await Promise.all([
        fetch(`/api/adapto/ai/orchestration/rules/${current.id}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ priority: swapPriority }),
        }),
        fetch(`/api/adapto/ai/orchestration/rules/${swap.id}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ priority: currentPriority }),
        }),
      ]);
      await fetchOverview();
    } catch {
      toast.error('Erro ao reordenar regras.');
    }
  };

  const handleDeleteRule = async (rule: AiRoutingRule) => {
    if (!window.confirm(`Excluir a regra "${rule.name}"?`)) return;
    try {
      const res = await fetch(`/api/adapto/ai/orchestration/rules/${rule.id}`, {
        method: 'DELETE',
      });
      if (!res.ok) {
        toast.error('Falha ao excluir regra.');
        return;
      }
      toast.success(`Regra "${rule.name}" excluída.`);
      await fetchOverview();
    } catch {
      toast.error('Erro de rede ao excluir regra.');
    }
  };

  if (loading || profileLoading) {
    return (
      <div className="flex items-center justify-center py-16 text-sm text-muted-foreground">
        <Loader2 className="mr-2 h-4 w-4 animate-spin" /> Carregando estrutura de
        agentes…
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Aviso caso provedor de IA não esteja configurado ainda */}
      {!aiConfig.configured && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-sm">
          <div className="text-foreground">
            <span className="font-medium">Provedor de IA ainda não configurado.</span>{' '}
            Você já pode estruturar seus agentes e regras aqui, mas configure a chave
            API na aba Configuração para testar e ativar.
          </div>
          {onGoToSetup && (
            <Button size="sm" variant="outline" onClick={onGoToSetup}>
              Ir para Configuração
            </Button>
          )}
        </div>
      )}

      {/* Card principal de status & ativação */}
      <Card>
        <CardContent className="flex flex-col gap-4 pt-6 sm:flex-row sm:items-center sm:justify-between">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-base font-semibold text-foreground">
                Orquestração Multi-Agente & Roteamento
              </h2>
              <Badge variant={settings.is_enabled ? 'default' : 'secondary'}>
                {settings.is_enabled ? 'Ativa' : 'Modo legado (prompt único)'}
              </Badge>
            </div>
            <p className="text-sm text-muted-foreground">
              Estruture especialistas (Triagem, Vendas, Suporte), direcione leads
              automaticamente para IA ou atendentes humanos e defina fallbacks
              seguros.
            </p>
            <div className="flex flex-wrap items-center gap-3 pt-1 text-xs text-muted-foreground">
              <span className="inline-flex items-center gap-1">
                <Bot className="h-3.5 w-3.5 text-primary" />
                {activeAgentsCount} {activeAgentsCount === 1 ? 'agente ativo' : 'agentes ativos'}
              </span>
              <span className="inline-flex items-center gap-1">
                <GitBranch className="h-3.5 w-3.5 text-primary" />
                {activeRulesCount} {activeRulesCount === 1 ? 'regra ativa' : 'regras ativas'}
              </span>
              {aiConfig.model && (
                <span className="inline-flex items-center gap-1">
                  <Cpu className="h-3.5 w-3.5 text-primary" />
                  Modelo base: {aiConfig.model}
                </span>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            {canEdit && agents.length === 0 && (
              <Button
                variant="outline"
                size="sm"
                onClick={handleCreateStarterPack}
                disabled={creatingStarter}
              >
                {creatingStarter ? (
                  <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                ) : (
                  <Wand2 className="mr-2 h-4 w-4 text-primary" />
                )}
                Criar estrutura inicial
              </Button>
            )}

            <div className="flex items-center gap-2 rounded-lg border border-border px-3 py-2">
              <Label
                htmlFor="orch-master-switch"
                className="cursor-pointer text-xs font-medium"
              >
                Multi-Agente
              </Label>
              <Switch
                id="orch-master-switch"
                checked={settings.is_enabled}
                onCheckedChange={handleToggleMaster}
                disabled={!canEdit || savingSettings}
              />
            </div>
          </div>
        </CardContent>
      </Card>

      {!canEdit && (
        <p className="rounded-md border border-border bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
          Apenas administradores podem editar agentes especialistas, regras e
          fallbacks. Você pode visualizar a estrutura e testá-la no Playground.
        </p>
      )}

      {/* Navegação interna em 3 seções */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border pb-3">
        <div className="flex flex-wrap gap-2">
          <Button
            variant={section === 'agents' ? 'default' : 'outline'}
            size="sm"
            onClick={() => setSection('agents')}
          >
            <Bot className="mr-1.5 h-4 w-4" />
            Agentes Especialistas ({agents.length})
          </Button>
          <Button
            variant={section === 'rules' ? 'default' : 'outline'}
            size="sm"
            onClick={() => setSection('rules')}
          >
            <GitBranch className="mr-1.5 h-4 w-4" />
            Regras de Roteamento ({rules.length})
          </Button>
          <Button
            variant={section === 'fallback' ? 'default' : 'outline'}
            size="sm"
            onClick={() => setSection('fallback')}
          >
            <ShieldAlert className="mr-1.5 h-4 w-4" />
            Política de Fallback
          </Button>
        </div>

        {canEdit && section === 'agents' && (
          <div className="flex gap-2">
            {agents.length > 0 && (
              <Button
                variant="outline"
                size="sm"
                onClick={handleCreateStarterPack}
                disabled={creatingStarter}
                title="Adicionar pacote pronto: Triagem + Vendedor + Suporte"
              >
                {creatingStarter ? (
                  <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Wand2 className="mr-1.5 h-3.5 w-3.5" />
                )}
                Pacote pronto
              </Button>
            )}
            <Button
              size="sm"
              onClick={() => {
                setEditingAgent(null);
                setAgentDialogOpen(true);
              }}
            >
              <Plus className="mr-1.5 h-4 w-4" /> Novo Agente
            </Button>
          </div>
        )}

        {canEdit && section === 'rules' && (
          <Button
            size="sm"
            onClick={() => {
              setEditingRule(null);
              setRuleDialogOpen(true);
            }}
          >
            <Plus className="mr-1.5 h-4 w-4" /> Nova Regra
          </Button>
        )}
      </div>

      {/* ======================================================== */}
      {/* SEÇÃO 1: AGENTES ESPECIALISTAS                           */}
      {/* ======================================================== */}
      {section === 'agents' && (
        <>
          {agents.length === 0 ? (
            <Card>
              <CardContent className="flex flex-col items-center justify-center py-12 text-center">
                <Bot className="mb-3 h-10 w-10 text-muted-foreground/60" />
                <h3 className="text-base font-semibold text-foreground">
                  Nenhum agente especialista criado ainda
                </h3>
                <p className="mt-1 max-w-md text-sm text-muted-foreground">
                  Separe seu atendimento em especialistas (como Recepção, Agente
                  Vendedor e Suporte) para ter prompts mais curtos, focados e muito
                  mais assertivos.
                </p>
                {canEdit && (
                  <div className="mt-5 flex flex-wrap justify-center gap-2">
                    <Button
                      onClick={handleCreateStarterPack}
                      disabled={creatingStarter}
                    >
                      {creatingStarter ? (
                        <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                      ) : (
                        <Wand2 className="mr-2 h-4 w-4" />
                      )}
                      Criar estrutura inicial (Triagem + Vendas + Suporte)
                    </Button>
                    <Button
                      variant="outline"
                      onClick={() => {
                        setEditingAgent(null);
                        setAgentDialogOpen(true);
                      }}
                    >
                      <Plus className="mr-2 h-4 w-4" /> Criar do zero
                    </Button>
                  </div>
                )}
              </CardContent>
            </Card>
          ) : (
            <div className="grid gap-4 md:grid-cols-2">
              {agents.map((agent) => {
                const handoffMember = agent.handoff_agent_id
                  ? membersById.get(agent.handoff_agent_id)
                  : null;
                const agentTags = (agent.apply_tag_ids ?? [])
                  .map((id) => tagsById.get(id))
                  .filter(Boolean) as Tag[];

                return (
                  <Card
                    key={agent.id}
                    className={!agent.is_active ? 'opacity-65' : undefined}
                  >
                    <CardHeader className="pb-3">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0 space-y-1">
                          <CardTitle className="flex flex-wrap items-center gap-2 text-base">
                            <Bot className="h-4 w-4 shrink-0 text-primary" />
                            <span className="truncate">{agent.name}</span>
                            {agent.is_default && (
                              <Badge variant="default" className="text-[10px]">
                                Padrão
                              </Badge>
                            )}
                            {!agent.is_active && (
                              <Badge variant="secondary" className="text-[10px]">
                                Inativo
                              </Badge>
                            )}
                          </CardTitle>
                          <CardDescription className="line-clamp-2 text-xs">
                            {agent.description || 'Sem descrição de papel definida.'}
                          </CardDescription>
                        </div>

                        {canEdit && (
                          <div className="flex items-center gap-1">
                            <Switch
                              checked={agent.is_active}
                              onCheckedChange={(v) => handleToggleAgent(agent, v)}
                              aria-label={`Ativar ${agent.name}`}
                            />
                            <Button
                              variant="ghost"
                              size="icon"
                              className="h-8 w-8"
                              onClick={() => {
                                setEditingAgent(agent);
                                setAgentDialogOpen(true);
                              }}
                              title="Editar agente"
                            >
                              <Pencil className="h-3.5 w-3.5" />
                            </Button>
                            <Button
                              variant="ghost"
                              size="icon"
                              className="h-8 w-8 text-muted-foreground hover:text-destructive"
                              onClick={() => handleDeleteAgent(agent)}
                              title="Excluir agente"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </Button>
                          </div>
                        )}
                      </div>
                    </CardHeader>
                    <CardContent className="space-y-3 text-xs">
                      <div className="rounded-md bg-muted/50 p-2.5 text-muted-foreground">
                        <p className="line-clamp-3 whitespace-pre-wrap">
                          {agent.system_prompt ||
                            'Sem instruções específicas (usará contexto global).'}
                        </p>
                      </div>

                      <div className="flex flex-wrap gap-1.5">
                        <Badge variant="outline" className="gap-1 font-normal">
                          <Cpu className="h-3 w-3" />
                          {agent.model_override || aiConfig.model || 'Modelo padrão'}
                        </Badge>

                        <Badge variant="outline" className="gap-1 font-normal">
                          <BookOpen className="h-3 w-3" />
                          {agent.kb_mode === 'all'
                            ? 'Toda a KB'
                            : agent.kb_mode === 'none'
                              ? 'Sem KB'
                              : `${agent.kb_document_ids.length} doc(s) KB`}
                        </Badge>

                        <Badge variant="outline" className="gap-1 font-normal">
                          <UserRound className="h-3 w-3" />
                          Handoff:{' '}
                          {handoffMember
                            ? memberLabel(handoffMember)
                            : 'Fallback / Fila'}
                        </Badge>

                        {agent.can_transfer_to_agents && (
                          <Badge variant="outline" className="gap-1 font-normal">
                            <Sparkles className="h-3 w-3" />
                            Transfere entre IAs
                          </Badge>
                        )}
                      </div>

                      {agentTags.length > 0 && (
                        <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                          <TagIcon className="h-3 w-3 text-muted-foreground" />
                          {agentTags.map((tag) => (
                            <span
                              key={tag.id}
                              className="inline-flex items-center gap-1 rounded-full border border-border px-2 py-0.5 text-[11px]"
                            >
                              <span
                                className="h-1.5 w-1.5 rounded-full"
                                style={{ backgroundColor: tag.color || '#64748b' }}
                              />
                              {tag.name}
                            </span>
                          ))}
                        </div>
                      )}
                    </CardContent>
                  </Card>
                );
              })}
            </div>
          )}
        </>
      )}

      {/* ======================================================== */}
      {/* SEÇÃO 2: REGRAS DE ROTEAMENTO                            */}
      {/* ======================================================== */}
      {section === 'rules' && (
        <>
          {orderedRules.length === 0 ? (
            <Card>
              <CardContent className="flex flex-col items-center justify-center py-12 text-center">
                <GitBranch className="mb-3 h-10 w-10 text-muted-foreground/60" />
                <h3 className="text-base font-semibold text-foreground">
                  Nenhuma regra de roteamento configurada
                </h3>
                <p className="mt-1 max-w-md text-sm text-muted-foreground">
                  Crie regras por intenção (IA), palavras-chave ou tags do CRM para
                  encaminhar cada situação ao agente especialista ou atendente humano
                  certo.
                </p>
                {canEdit && (
                  <Button
                    className="mt-4"
                    onClick={() => {
                      setEditingRule(null);
                      setRuleDialogOpen(true);
                    }}
                  >
                    <Plus className="mr-2 h-4 w-4" /> Criar primeira regra
                  </Button>
                )}
              </CardContent>
            </Card>
          ) : (
            <div className="space-y-3">
              <p className="text-xs text-muted-foreground">
                Regras de <strong>Tag</strong> e <strong>Palavra-chave</strong> são
                avaliadas instantaneamente (sem custo de tokens) antes do
                classificador de <strong>Intenção por IA</strong>, sempre na ordem
                abaixo.
              </p>

              {orderedRules.map((rule, idx) => {
                const targetAgent = rule.target_ai_agent_id
                  ? agentsById.get(rule.target_ai_agent_id)
                  : null;
                const targetMember = rule.target_human_agent_id
                  ? membersById.get(rule.target_human_agent_id)
                  : null;
                const applyTags = (rule.apply_tag_ids ?? [])
                  .map((id) => tagsById.get(id))
                  .filter(Boolean) as Tag[];
                const reqTags = (rule.required_tag_ids ?? [])
                  .map((id) => tagsById.get(id))
                  .filter(Boolean) as Tag[];

                const matchLabel =
                  rule.match_type === 'intent'
                    ? 'Intenção IA'
                    : rule.match_type === 'keyword'
                      ? 'Palavras-chave'
                      : 'Tag do contato';

                return (
                  <Card
                    key={rule.id}
                    className={!rule.is_active ? 'opacity-65' : undefined}
                  >
                    <CardContent className="flex flex-col gap-3 py-4 sm:flex-row sm:items-center sm:justify-between">
                      <div className="min-w-0 flex-1 space-y-1.5">
                        <div className="flex flex-wrap items-center gap-2">
                          <Badge variant="secondary" className="text-[11px]">
                            #{idx + 1}
                          </Badge>
                          <span className="font-medium text-foreground">
                            {rule.name}
                          </span>
                          <Badge variant="outline" className="text-[11px]">
                            {matchLabel}
                          </Badge>
                          {!rule.override_active_agent && (
                            <Badge variant="outline" className="text-[10px]">
                              Apenas 1º roteamento
                            </Badge>
                          )}
                        </div>

                        <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                          <span className="line-clamp-1 max-w-md">
                            {rule.match_type === 'intent' &&
                              (rule.intent_description || '—')}
                            {rule.match_type === 'keyword' &&
                              (rule.keywords.join(', ') || '—')}
                            {rule.match_type === 'tag' &&
                              (reqTags.map((t) => t.name).join(', ') || '—')}
                          </span>
                          <ArrowRight className="h-3.5 w-3.5 shrink-0 text-primary" />
                          {rule.target_type === 'ai_agent' ? (
                            <Badge className="gap-1">
                              <Bot className="h-3 w-3" />
                              {targetAgent
                                ? targetAgent.name
                                : 'Agente removido (edite)'}
                            </Badge>
                          ) : rule.target_type === 'human_agent' ? (
                            <Badge variant="secondary" className="gap-1">
                              <UserRound className="h-3 w-3" />
                              Humano:{' '}
                              {targetMember
                                ? memberLabel(targetMember)
                                : 'Membro não encontrado'}
                            </Badge>
                          ) : (
                            <Badge variant="secondary" className="gap-1">
                              <Users className="h-3 w-3" />
                              Fila humana
                            </Badge>
                          )}
                        </div>

                        {applyTags.length > 0 && (
                          <div className="flex flex-wrap items-center gap-1.5 pt-0.5 text-[11px]">
                            <span className="text-muted-foreground">Aplica:</span>
                            {applyTags.map((tag) => (
                              <span
                                key={tag.id}
                                className="inline-flex items-center gap-1 rounded-full border border-border px-2 py-0.5"
                              >
                                <span
                                  className="h-1.5 w-1.5 rounded-full"
                                  style={{ backgroundColor: tag.color || '#64748b' }}
                                />
                                {tag.name}
                              </span>
                            ))}
                          </div>
                        )}
                      </div>

                      {canEdit && (
                        <div className="flex items-center gap-1">
                          <Button
                            variant="ghost"
                            size="icon"
                            className="h-8 w-8"
                            disabled={idx === 0}
                            onClick={() => handleMoveRule(idx, -1)}
                            title="Aumentar prioridade"
                          >
                            <ArrowUp className="h-3.5 w-3.5" />
                          </Button>
                          <Button
                            variant="ghost"
                            size="icon"
                            className="h-8 w-8"
                            disabled={idx === orderedRules.length - 1}
                            onClick={() => handleMoveRule(idx, 1)}
                            title="Diminuir prioridade"
                          >
                            <ArrowDown className="h-3.5 w-3.5" />
                          </Button>
                          <Switch
                            checked={rule.is_active}
                            onCheckedChange={(v) => handleToggleRule(rule, v)}
                            aria-label={`Ativar regra ${rule.name}`}
                          />
                          <Button
                            variant="ghost"
                            size="icon"
                            className="h-8 w-8"
                            onClick={() => {
                              setEditingRule(rule);
                              setRuleDialogOpen(true);
                            }}
                            title="Editar regra"
                          >
                            <Pencil className="h-3.5 w-3.5" />
                          </Button>
                          <Button
                            variant="ghost"
                            size="icon"
                            className="h-8 w-8 text-muted-foreground hover:text-destructive"
                            onClick={() => handleDeleteRule(rule)}
                            title="Excluir regra"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </Button>
                        </div>
                      )}
                    </CardContent>
                  </Card>
                );
              })}
            </div>
          )}
        </>
      )}

      {/* ======================================================== */}
      {/* SEÇÃO 3: POLÍTICA DE FALLBACK & ROTEADOR                 */}
      {/* ======================================================== */}
      {section === 'fallback' && (
        <div className="space-y-4">
          {/* Comportamento do Roteador */}
          <Card>
            <CardHeader>
              <CardTitle className="text-base">Comportamento do Roteador</CardTitle>
              <CardDescription>
                Controle qual modelo classifica intenções e como a conversa mantém
                o agente especialista escolhido.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="space-y-2">
                <Label htmlFor="router-model">
                  Modelo do classificador de intenções (opcional)
                </Label>
                <Input
                  id="router-model"
                  value={settings.router_model_override ?? ''}
                  onChange={(e) =>
                    setSettings((s) => ({
                      ...s,
                      router_model_override: e.target.value,
                    }))
                  }
                  placeholder={
                    aiConfig.model
                      ? `Padrão da conta (${aiConfig.model})`
                      : 'Ex.: gpt-5.4-mini / claude-haiku-4-5-20251001'
                  }
                  disabled={!canEdit || savingSettings}
                />
                <p className="text-xs text-muted-foreground">
                  Você pode usar um modelo mais rápido/econômico na triagem enquanto
                  o Agente Vendedor usa um modelo mais forte.
                </p>
              </div>

              <div className="grid gap-3 sm:grid-cols-2">
                <div className="flex items-center justify-between gap-3 rounded-md border border-border p-3">
                  <div>
                    <p className="text-sm font-medium">Manter agente fixo na conversa</p>
                    <p className="text-xs text-muted-foreground">
                      Evita reclassificar a cada mensagem depois que o especialista
                      assumiu (economiza tokens).
                    </p>
                  </div>
                  <Switch
                    checked={settings.sticky_agent}
                    onCheckedChange={(v) =>
                      setSettings((s) => ({ ...s, sticky_agent: v }))
                    }
                    disabled={!canEdit || savingSettings}
                  />
                </div>

                <div className="flex items-center justify-between gap-3 rounded-md border border-border p-3">
                  <div>
                    <p className="text-sm font-medium">
                      Reavaliar intenções a cada turno
                    </p>
                    <p className="text-xs text-muted-foreground">
                      Roda o classificador IA em todas as mensagens mesmo já havendo
                      agente ativo.
                    </p>
                  </div>
                  <Switch
                    checked={settings.re_evaluate_intent_every_turn}
                    onCheckedChange={(v) =>
                      setSettings((s) => ({
                        ...s,
                        re_evaluate_intent_every_turn: v,
                      }))
                    }
                    disabled={!canEdit || savingSettings}
                  />
                </div>
              </div>
            </CardContent>
          </Card>

          {/* Fallback 1: Sem correspondência */}
          <Card>
            <CardHeader>
              <CardTitle className="text-base">
                1. Fallback quando nenhuma regra corresponder
              </CardTitle>
              <CardDescription>
                Define para onde vai o lead quando a mensagem é genérica ou não
                casa com nenhuma regra nem intenção.
              </CardDescription>
            </CardHeader>
            <CardContent className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-2">
                <Label>Ação padrão</Label>
                <Select
                  value={settings.no_match_action}
                  onValueChange={(v) =>
                    setSettings((s) => ({
                      ...s,
                      no_match_action: v as NoMatchFallbackAction,
                    }))
                  }
                  disabled={!canEdit || savingSettings}
                >
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="default_agent">
                      Direcionar para Agente Especialista Padrão
                    </SelectItem>
                    <SelectItem value="legacy_prompt">
                      Usar prompt único da aba Configuração
                    </SelectItem>
                    <SelectItem value="handoff_human">
                      Transferir diretamente para atendimento humano
                    </SelectItem>
                  </SelectContent>
                </Select>
              </div>

              {settings.no_match_action === 'default_agent' && (
                <div className="space-y-2">
                  <Label>Agente padrão de fallback</Label>
                  <Select
                    value={settings.fallback_ai_agent_id || SENTINEL_NONE}
                    onValueChange={(v) =>
                      setSettings((s) => ({
                        ...s,
                        fallback_ai_agent_id:
                          !v || v === SENTINEL_NONE ? null : v,
                      }))
                    }
                    disabled={!canEdit || savingSettings}
                  >
                    <SelectTrigger>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value={SENTINEL_NONE}>
                        Automático (agente marcado como Padrão)
                      </SelectItem>
                      {agents.map((a) => (
                        <SelectItem key={a.id} value={a.id}>
                          {a.name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              )}
            </CardContent>
          </Card>

          {/* Fallback 2: Quando a IA não souber responder (Handoff) */}
          <Card>
            <CardHeader>
              <CardTitle className="text-base">
                2. Fallback de transferência humana (Handoff)
              </CardTitle>
              <CardDescription>
                Aplicado quando um agente não souber responder e não tiver um
                atendente próprio configurado.
              </CardDescription>
            </CardHeader>
            <CardContent className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-2">
                <Label>Atendente humano de fallback</Label>
                <Select
                  value={settings.fallback_human_agent_id || SENTINEL_NONE}
                  onValueChange={(v) =>
                    setSettings((s) => ({
                      ...s,
                      fallback_human_agent_id:
                        !v || v === SENTINEL_NONE ? null : v,
                    }))
                  }
                  disabled={!canEdit || savingSettings}
                >
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value={SENTINEL_NONE}>
                      Fila compartilhada (ou padrão da Configuração)
                    </SelectItem>
                    {members.map((m) => (
                      <SelectItem key={m.user_id} value={m.user_id}>
                        {memberLabel(m)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              <div className="space-y-2">
                <Label htmlFor="fb-handoff-msg">
                  Mensagem ao lead ao transferir (opcional)
                </Label>
                <Input
                  id="fb-handoff-msg"
                  value={settings.handoff_fallback_message ?? ''}
                  onChange={(e) =>
                    setSettings((s) => ({
                      ...s,
                      handoff_fallback_message: e.target.value,
                    }))
                  }
                  placeholder="Ex.: Vou transferir seu atendimento para nossa equipe humana, só um instante!"
                  disabled={!canEdit || savingSettings}
                />
              </div>
            </CardContent>
          </Card>

          {/* Fallback 3 & 4: Limite de respostas + Erro / Modelo reserva */}
          <Card>
            <CardHeader>
              <CardTitle className="text-base">
                3. Limite de respostas & 4. Contingência de erro da API
              </CardTitle>
              <CardDescription>
                Garante que nenhum lead fique sem resposta se o limite estourar ou o
                provedor de IA falhar.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-5">
              <div className="grid gap-4 sm:grid-cols-2">
                <div className="space-y-2">
                  <Label>Ao atingir o limite de respostas na conversa</Label>
                  <Select
                    value={settings.on_limit_reached_action}
                    onValueChange={(v) =>
                      setSettings((s) => ({
                        ...s,
                        on_limit_reached_action: v as LimitReachedAction,
                      }))
                    }
                    disabled={!canEdit || savingSettings}
                  >
                    <SelectTrigger>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="silent_pause">
                        Pausar silenciosamente (padrão)
                      </SelectItem>
                      <SelectItem value="handoff_with_message">
                        Enviar mensagem e transferir para humano
                      </SelectItem>
                    </SelectContent>
                  </Select>
                </div>

                {settings.on_limit_reached_action === 'handoff_with_message' && (
                  <div className="space-y-2">
                    <Label htmlFor="fb-limit-msg">Mensagem ao atingir o limite</Label>
                    <Input
                      id="fb-limit-msg"
                      value={settings.limit_reached_message ?? ''}
                      onChange={(e) =>
                        setSettings((s) => ({
                          ...s,
                          limit_reached_message: e.target.value,
                        }))
                      }
                      placeholder="Ex.: Vou chamar um especialista humano para dar continuidade daqui!"
                      disabled={!canEdit || savingSettings}
                    />
                  </div>
                )}
              </div>

              <div className="grid gap-4 border-t border-border pt-4 sm:grid-cols-2">
                <div className="space-y-2">
                  <Label htmlFor="fb-model">Modelo reserva em caso de erro (opcional)</Label>
                  <Input
                    id="fb-model"
                    value={settings.fallback_model ?? ''}
                    onChange={(e) =>
                      setSettings((s) => ({ ...s, fallback_model: e.target.value }))
                    }
                    placeholder="Ex.: gpt-5.4-mini"
                    disabled={!canEdit || savingSettings}
                  />
                  <p className="text-xs text-muted-foreground">
                    Se o modelo principal falhar ou atingir rate limit, tenta 1x
                    automaticamente com este modelo antes de acionar erro.
                  </p>
                </div>

                <div className="space-y-2">
                  <Label>Se continuar falhando após retry</Label>
                  <Select
                    value={settings.on_error_action}
                    onValueChange={(v) =>
                      setSettings((s) => ({
                        ...s,
                        on_error_action: v as ErrorFallbackAction,
                      }))
                    }
                    disabled={!canEdit || savingSettings}
                  >
                    <SelectTrigger>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="silent">
                        Apenas registrar na Central de Erros
                      </SelectItem>
                      <SelectItem value="handoff_with_message">
                        Registrar erro, enviar mensagem e transferir para humano
                      </SelectItem>
                    </SelectContent>
                  </Select>
                </div>

                {settings.on_error_action === 'handoff_with_message' && (
                  <div className="space-y-2 sm:col-span-2">
                    <Label htmlFor="fb-error-msg">Mensagem de contingência</Label>
                    <Input
                      id="fb-error-msg"
                      value={settings.error_fallback_message ?? ''}
                      onChange={(e) =>
                        setSettings((s) => ({
                          ...s,
                          error_fallback_message: e.target.value,
                        }))
                      }
                      placeholder="Ex.: Nosso assistente está instável no momento. Já encaminhei sua mensagem para nossa equipe!"
                      disabled={!canEdit || savingSettings}
                    />
                  </div>
                )}
              </div>
            </CardContent>
          </Card>

          {canEdit && (
            <div className="flex justify-end">
              <Button
                onClick={() =>
                  void patchSettings(
                    settings,
                    'Política de fallback e roteador salva.',
                  )
                }
                disabled={savingSettings}
              >
                {savingSettings && (
                  <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                )}
                Salvar política de fallback
              </Button>
            </div>
          )}
        </div>
      )}

      {/* Modais */}
      <AgentEditorDialog
        open={agentDialogOpen}
        onOpenChange={setAgentDialogOpen}
        agent={editingAgent}
        defaultModel={aiConfig.model}
        knowledgeDocuments={knowledgeDocuments}
        tags={tags}
        members={members}
        onSaved={fetchOverview}
      />

      <RoutingRuleDialog
        open={ruleDialogOpen}
        onOpenChange={setRuleDialogOpen}
        rule={editingRule}
        agents={agents}
        tags={tags}
        members={members}
        onSaved={fetchOverview}
      />
    </div>
  );
}
