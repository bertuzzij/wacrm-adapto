'use client';

import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Loader2, GitBranch, Tag as TagIcon } from 'lucide-react';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Switch } from '@/components/ui/switch';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { memberLabel } from '@/lib/account/members';
import type { AccountMember, Tag } from '@/types';
import type {
  AiRoutingRule,
  AiSpecialistAgent,
  RoutingMatchType,
  RoutingTargetType,
} from '../types';

interface RoutingRuleDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  rule: AiRoutingRule | null;
  agents: AiSpecialistAgent[];
  tags: Tag[];
  members: AccountMember[];
  onSaved: () => Promise<void> | void;
}

export function RoutingRuleDialog({
  open,
  onOpenChange,
  rule,
  agents,
  tags,
  members,
  onSaved,
}: RoutingRuleDialogProps) {
  const isEditing = Boolean(rule);
  const [saving, setSaving] = useState(false);

  const [name, setName] = useState('');
  const [matchType, setMatchType] = useState<RoutingMatchType>('intent');
  const [intentDescription, setIntentDescription] = useState('');
  const [keywordsInput, setKeywordsInput] = useState('');
  const [requiredTagIds, setRequiredTagIds] = useState<string[]>([]);
  const [targetType, setTargetType] = useState<RoutingTargetType>('ai_agent');
  const [targetAiAgentId, setTargetAiAgentId] = useState('');
  const [targetHumanAgentId, setTargetHumanAgentId] = useState('');
  const [applyTagIds, setApplyTagIds] = useState<string[]>([]);
  const [handoffMessage, setHandoffMessage] = useState('');
  const [overrideActiveAgent, setOverrideActiveAgent] = useState(true);
  const [isActive, setIsActive] = useState(true);

  useEffect(() => {
    if (!open) return;
    if (rule) {
      setName(rule.name);
      setMatchType(rule.match_type);
      setIntentDescription(rule.intent_description ?? '');
      setKeywordsInput((rule.keywords ?? []).join(', '));
      setRequiredTagIds(rule.required_tag_ids ?? []);
      setTargetType(rule.target_type);
      setTargetAiAgentId(rule.target_ai_agent_id ?? '');
      setTargetHumanAgentId(rule.target_human_agent_id ?? '');
      setApplyTagIds(rule.apply_tag_ids ?? []);
      setHandoffMessage(rule.handoff_message ?? '');
      setOverrideActiveAgent(rule.override_active_agent);
      setIsActive(rule.is_active);
    } else {
      setName('');
      setMatchType('intent');
      setIntentDescription('');
      setKeywordsInput('');
      setRequiredTagIds([]);
      setTargetType(agents.length > 0 ? 'ai_agent' : 'human_queue');
      setTargetAiAgentId(agents[0]?.id ?? '');
      setTargetHumanAgentId(members[0]?.user_id ?? '');
      setApplyTagIds([]);
      setHandoffMessage('');
      setOverrideActiveAgent(true);
      setIsActive(true);
    }
  }, [open, rule, agents, members]);

  const toggleId = (list: string[], id: string, setter: (v: string[]) => void) => {
    setter(list.includes(id) ? list.filter((x) => x !== id) : [...list, id]);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) {
      toast.error('Informe um nome para a regra.');
      return;
    }

    const keywords = keywordsInput
      .split(/[,;\n]/)
      .map((s) => s.trim())
      .filter(Boolean);

    if (matchType === 'intent' && !intentDescription.trim()) {
      toast.error('Descreva a situação/intenção que ativa esta regra.');
      return;
    }
    if (matchType === 'keyword' && keywords.length === 0) {
      toast.error('Informe pelo menos uma palavra-chave.');
      return;
    }
    if (matchType === 'tag' && requiredTagIds.length === 0) {
      toast.error('Selecione pelo menos uma tag de condição.');
      return;
    }
    if (targetType === 'ai_agent' && !targetAiAgentId) {
      toast.error('Selecione o agente especialista de destino.');
      return;
    }
    if (targetType === 'human_agent' && !targetHumanAgentId) {
      toast.error('Selecione o atendente humano de destino.');
      return;
    }

    setSaving(true);
    try {
      const payload = {
        name: name.trim(),
        match_type: matchType,
        intent_description:
          matchType === 'intent' ? intentDescription.trim() : null,
        keywords: matchType === 'keyword' ? keywords : [],
        required_tag_ids: matchType === 'tag' ? requiredTagIds : [],
        target_type: targetType,
        target_ai_agent_id: targetType === 'ai_agent' ? targetAiAgentId : null,
        target_human_agent_id:
          targetType === 'human_agent' ? targetHumanAgentId : null,
        apply_tag_ids: applyTagIds,
        handoff_message:
          targetType !== 'ai_agent' ? handoffMessage.trim() || null : null,
        override_active_agent: overrideActiveAgent,
        is_active: isActive,
      };

      const url = isEditing
        ? `/api/adapto/ai/orchestration/rules/${rule!.id}`
        : '/api/adapto/ai/orchestration/rules';

      const res = await fetch(url, {
        method: isEditing ? 'PATCH' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(data.error ?? 'Não foi possível salvar a regra.');
        return;
      }

      toast.success(
        isEditing ? 'Regra de roteamento atualizada.' : 'Regra de roteamento criada.',
      );
      onOpenChange(false);
      await onSaved();
    } catch {
      toast.error('Erro de rede ao salvar regra.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-xl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <GitBranch className="h-5 w-5 text-primary" />
            {isEditing ? `Editar regra: ${rule?.name}` : 'Nova regra de roteamento'}
          </DialogTitle>
          <DialogDescription>
            Defina a situação do lead e para qual agente de IA ou atendente humano
            ele deve ser direcionado.
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="space-y-2">
            <Label htmlFor="rule-name">Nome da regra *</Label>
            <Input
              id="rule-name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Ex.: Lead com potencial de venda"
              disabled={saving}
            />
          </div>

          {/* Condição */}
          <div className="space-y-3 rounded-lg border border-border p-4">
            <div className="space-y-2">
              <Label>Como identificar a situação</Label>
              <Select
                value={matchType}
                onValueChange={(v) => setMatchType(v as RoutingMatchType)}
                disabled={saving}
              >
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="intent">
                    Intenção por IA (entende o contexto da mensagem)
                  </SelectItem>
                  <SelectItem value="keyword">
                    Palavras-chave (instantâneo, sem custo extra de IA)
                  </SelectItem>
                  <SelectItem value="tag">
                    Tag do contato no CRM (instantâneo)
                  </SelectItem>
                </SelectContent>
              </Select>
            </div>

            {matchType === 'intent' && (
              <div className="space-y-2">
                <Label htmlFor="rule-intent">Descreva quando esta regra deve disparar *</Label>
                <Textarea
                  id="rule-intent"
                  value={intentDescription}
                  onChange={(e) => setIntentDescription(e.target.value)}
                  placeholder="Ex.: O lead demonstra interesse em comprar, pede orçamento, pergunta preço, planos ou quer fechar contratação."
                  rows={3}
                  disabled={saving}
                />
              </div>
            )}

            {matchType === 'keyword' && (
              <div className="space-y-2">
                <Label htmlFor="rule-keywords">Palavras-chave (separadas por vírgula) *</Label>
                <Input
                  id="rule-keywords"
                  value={keywordsInput}
                  onChange={(e) => setKeywordsInput(e.target.value)}
                  placeholder="preço, orçamento, comprar, proposta, plano"
                  disabled={saving}
                />
                <p className="text-xs text-muted-foreground">
                  Ignora maiúsculas e acentos automaticamente.
                </p>
              </div>
            )}

            {matchType === 'tag' && (
              <div className="space-y-2">
                <Label>Disparar se o contato já possuir qualquer uma destas tags *</Label>
                {tags.length === 0 ? (
                  <p className="text-xs text-muted-foreground">
                    Nenhuma tag cadastrada na conta.
                  </p>
                ) : (
                  <div className="flex flex-wrap gap-2">
                    {tags.map((tag) => {
                      const selected = requiredTagIds.includes(tag.id);
                      return (
                        <button
                          key={tag.id}
                          type="button"
                          onClick={() =>
                            toggleId(requiredTagIds, tag.id, setRequiredTagIds)
                          }
                          disabled={saving}
                          className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium transition-colors ${
                            selected
                              ? 'border-primary bg-primary/15 text-primary'
                              : 'border-border bg-muted/40 text-muted-foreground hover:text-foreground'
                          }`}
                        >
                          <span
                            className="h-2 w-2 rounded-full"
                            style={{ backgroundColor: tag.color || '#64748b' }}
                          />
                          {tag.name}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Destino */}
          <div className="space-y-3 rounded-lg border border-border p-4">
            <div className="space-y-2">
              <Label>Para onde enviar a conversa</Label>
              <Select
                value={targetType}
                onValueChange={(v) => setTargetType(v as RoutingTargetType)}
                disabled={saving}
              >
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="ai_agent">Agente de IA Especialista</SelectItem>
                  <SelectItem value="human_agent">Atendente Humano Específico</SelectItem>
                  <SelectItem value="human_queue">Fila Humana (sem atribuição)</SelectItem>
                </SelectContent>
              </Select>
            </div>

            {targetType === 'ai_agent' && (
              <div className="space-y-2">
                <Label>Agente especialista de destino *</Label>
                {agents.length === 0 ? (
                  <p className="text-xs text-amber-600 dark:text-amber-400">
                    Crie pelo menos um agente especialista antes de apontar esta regra para IA.
                  </p>
                ) : (
                  <Select
                    value={targetAiAgentId}
                    onValueChange={(v) => setTargetAiAgentId(v ?? '')}
                    disabled={saving}
                  >
                    <SelectTrigger>
                      <SelectValue placeholder="Selecione um agente especialista…" />
                    </SelectTrigger>
                    <SelectContent>
                      {agents.map((a) => (
                        <SelectItem key={a.id} value={a.id}>
                          {a.name} {!a.is_active ? '(inativo)' : ''}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                )}
              </div>
            )}

            {targetType === 'human_agent' && (
              <div className="space-y-2">
                <Label>Atendente humano de destino *</Label>
                <Select
                  value={targetHumanAgentId}
                  onValueChange={(v) => setTargetHumanAgentId(v ?? '')}
                  disabled={saving}
                >
                  <SelectTrigger>
                    <SelectValue placeholder="Selecione um membro da equipe…" />
                  </SelectTrigger>
                  <SelectContent>
                    {members.map((m) => (
                      <SelectItem key={m.user_id} value={m.user_id}>
                        {memberLabel(m)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            )}

            {targetType !== 'ai_agent' && (
              <div className="space-y-2">
                <Label htmlFor="rule-handoff-msg">
                  Mensagem enviada ao lead ao transferir (opcional)
                </Label>
                <Input
                  id="rule-handoff-msg"
                  value={handoffMessage}
                  onChange={(e) => setHandoffMessage(e.target.value)}
                  placeholder="Ex.: Perfeito! Estou encaminhando sua conversa para nossa equipe especializada."
                  disabled={saving}
                />
              </div>
            )}
          </div>

          {/* Ações CRM (Tags) */}
          <div className="space-y-2 rounded-lg border border-border p-4">
            <div className="flex items-center gap-2 text-sm font-medium">
              <TagIcon className="h-4 w-4 text-primary" />
              Aplicar tags ao contato quando esta regra disparar
            </div>
            {tags.length === 0 ? (
              <p className="text-xs text-muted-foreground">
                Nenhuma tag cadastrada na conta ainda.
              </p>
            ) : (
              <div className="flex flex-wrap gap-2 pt-1">
                {tags.map((tag) => {
                  const selected = applyTagIds.includes(tag.id);
                  return (
                    <button
                      key={tag.id}
                      type="button"
                      onClick={() => toggleId(applyTagIds, tag.id, setApplyTagIds)}
                      disabled={saving}
                      className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium transition-colors ${
                        selected
                          ? 'border-primary bg-primary/15 text-primary'
                          : 'border-border bg-muted/40 text-muted-foreground hover:text-foreground'
                      }`}
                    >
                      <span
                        className="h-2 w-2 rounded-full"
                        style={{ backgroundColor: tag.color || '#64748b' }}
                      />
                      {tag.name}
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <div className="flex items-center justify-between gap-3 rounded-md border border-border p-3">
              <div>
                <p className="text-sm font-medium">Pode re-rotear conversa ativa</p>
                <p className="text-xs text-muted-foreground">
                  Troca de agente mesmo que outro especialista já esteja atendendo.
                </p>
              </div>
              <Switch
                checked={overrideActiveAgent}
                onCheckedChange={setOverrideActiveAgent}
                disabled={saving}
              />
            </div>

            <div className="flex items-center justify-between gap-3 rounded-md border border-border p-3">
              <div>
                <p className="text-sm font-medium">Regra ativa</p>
                <p className="text-xs text-muted-foreground">
                  Pausar regra sem excluí-la.
                </p>
              </div>
              <Switch
                checked={isActive}
                onCheckedChange={setIsActive}
                disabled={saving}
              />
            </div>
          </div>

          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => onOpenChange(false)}
              disabled={saving}
            >
              Cancelar
            </Button>
            <Button type="submit" disabled={saving}>
              {saving && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              {isEditing ? 'Salvar alterações' : 'Criar regra'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
