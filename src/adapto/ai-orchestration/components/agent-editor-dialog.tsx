'use client';

import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Loader2, Bot, BookOpen, Tag as TagIcon, UserRound } from 'lucide-react';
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
import { Checkbox } from '@/components/ui/checkbox';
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
  AgentKbMode,
  AiSpecialistAgent,
  KnowledgeDocSummary,
} from '../types';

const INHERIT_HANDOFF = '__inherit__';

interface AgentEditorDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  agent: AiSpecialistAgent | null;
  defaultModel: string | null;
  knowledgeDocuments: KnowledgeDocSummary[];
  tags: Tag[];
  members: AccountMember[];
  onSaved: () => Promise<void> | void;
}

export function AgentEditorDialog({
  open,
  onOpenChange,
  agent,
  defaultModel,
  knowledgeDocuments,
  tags,
  members,
  onSaved,
}: AgentEditorDialogProps) {
  const isEditing = Boolean(agent);
  const [saving, setSaving] = useState(false);

  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [systemPrompt, setSystemPrompt] = useState('');
  const [includeGlobalContext, setIncludeGlobalContext] = useState(true);
  const [modelOverride, setModelOverride] = useState('');
  const [kbMode, setKbMode] = useState<AgentKbMode>('all');
  const [kbDocumentIds, setKbDocumentIds] = useState<string[]>([]);
  const [handoffAgentId, setHandoffAgentId] = useState('');
  const [handoffMessage, setHandoffMessage] = useState('');
  const [applyTagIds, setApplyTagIds] = useState<string[]>([]);
  const [maxReplies, setMaxReplies] = useState('');
  const [canTransfer, setCanTransfer] = useState(true);
  const [isDefault, setIsDefault] = useState(false);
  const [isActive, setIsActive] = useState(true);

  useEffect(() => {
    if (!open) return;
    if (agent) {
      setName(agent.name);
      setDescription(agent.description ?? '');
      setSystemPrompt(agent.system_prompt ?? '');
      setIncludeGlobalContext(agent.include_global_context);
      setModelOverride(agent.model_override ?? '');
      setKbMode(agent.kb_mode);
      setKbDocumentIds(agent.kb_document_ids ?? []);
      setHandoffAgentId(agent.handoff_agent_id ?? '');
      setHandoffMessage(agent.handoff_message ?? '');
      setApplyTagIds(agent.apply_tag_ids ?? []);
      setMaxReplies(agent.max_replies ? String(agent.max_replies) : '');
      setCanTransfer(agent.can_transfer_to_agents);
      setIsDefault(agent.is_default);
      setIsActive(agent.is_active);
    } else {
      setName('');
      setDescription('');
      setSystemPrompt('');
      setIncludeGlobalContext(true);
      setModelOverride('');
      setKbMode('all');
      setKbDocumentIds([]);
      setHandoffAgentId('');
      setHandoffMessage('');
      setApplyTagIds([]);
      setMaxReplies('');
      setCanTransfer(true);
      setIsDefault(false);
      setIsActive(true);
    }
  }, [open, agent]);

  const toggleId = (list: string[], id: string, setter: (v: string[]) => void) => {
    setter(list.includes(id) ? list.filter((x) => x !== id) : [...list, id]);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) {
      toast.error('Informe um nome para o agente especialista.');
      return;
    }

    setSaving(true);
    try {
      const payload = {
        name: name.trim(),
        description: description.trim(),
        system_prompt: systemPrompt.trim(),
        include_global_context: includeGlobalContext,
        model_override: modelOverride.trim() || null,
        kb_mode: kbMode,
        kb_document_ids: kbMode === 'selected' ? kbDocumentIds : [],
        handoff_agent_id: handoffAgentId || null,
        handoff_message: handoffMessage.trim() || null,
        apply_tag_ids: applyTagIds,
        max_replies: maxReplies.trim() ? Number(maxReplies) : null,
        can_transfer_to_agents: canTransfer,
        is_default: isDefault,
        is_active: isActive,
      };

      const url = isEditing
        ? `/api/adapto/ai/orchestration/agents/${agent!.id}`
        : '/api/adapto/ai/orchestration/agents';

      const res = await fetch(url, {
        method: isEditing ? 'PATCH' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(data.error ?? 'Não foi possível salvar o agente.');
        return;
      }

      toast.success(
        isEditing ? 'Agente especialista atualizado.' : 'Agente especialista criado.',
      );
      onOpenChange(false);
      await onSaved();
    } catch {
      toast.error('Erro de rede ao salvar agente.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Bot className="h-5 w-5 text-primary" />
            {isEditing ? `Editar agente: ${agent?.name}` : 'Novo agente especialista'}
          </DialogTitle>
          <DialogDescription>
            Defina o papel, prompt especializado, base de conhecimento e ações de
            transferência deste agente.
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={handleSubmit} className="space-y-5">
          {/* Identificação */}
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-2">
              <Label htmlFor="spec-name">Nome do agente *</Label>
              <Input
                id="spec-name"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Ex.: Agente Vendedor"
                disabled={saving}
              />
            </div>

            <div className="space-y-2">
              <Label htmlFor="spec-model">Modelo de IA (opcional)</Label>
              <Input
                id="spec-model"
                value={modelOverride}
                onChange={(e) => setModelOverride(e.target.value)}
                placeholder={
                  defaultModel
                    ? `Padrão da conta (${defaultModel})`
                    : 'Herda modelo da aba Configuração'
                }
                disabled={saving}
              />
              <p className="text-xs text-muted-foreground">
                Usa a mesma chave/provedor da conta. Vazio herda o modelo padrão.
              </p>
            </div>
          </div>

          <div className="space-y-2">
            <Label htmlFor="spec-desc">Quando acionar este agente (papel)</Label>
            <Input
              id="spec-desc"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Ex.: Leads interessados em comprar, orçamento, preços, planos ou proposta comercial"
              disabled={saving}
            />
            <p className="text-xs text-muted-foreground">
              Lido pelo roteador de intenções e por outros agentes quando precisarem transferir.
            </p>
          </div>

          {/* Prompt */}
          <div className="space-y-2">
            <Label htmlFor="spec-prompt">Prompt e instruções do especialista</Label>
            <Textarea
              id="spec-prompt"
              value={systemPrompt}
              onChange={(e) => setSystemPrompt(e.target.value)}
              placeholder="Descreva o tom, perguntas de qualificação, regras comerciais e quando transferir para um humano..."
              rows={6}
              disabled={saving}
            />
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <div className="flex items-center justify-between gap-3 rounded-md border border-border p-3">
              <div>
                <p className="text-sm font-medium">Incluir contexto global</p>
                <p className="text-xs text-muted-foreground">
                  Anexa o contexto da empresa da aba Configuração.
                </p>
              </div>
              <Switch
                checked={includeGlobalContext}
                onCheckedChange={setIncludeGlobalContext}
                disabled={saving}
              />
            </div>

            <div className="flex items-center justify-between gap-3 rounded-md border border-border p-3">
              <div>
                <p className="text-sm font-medium">Transferir para outros agentes</p>
                <p className="text-xs text-muted-foreground">
                  Pode passar a conversa para outro especialista IA se o assunto mudar.
                </p>
              </div>
              <Switch
                checked={canTransfer}
                onCheckedChange={setCanTransfer}
                disabled={saving}
              />
            </div>
          </div>

          {/* Base de conhecimento filtrada */}
          <div className="space-y-3 rounded-lg border border-border p-4">
            <div className="flex items-center gap-2 text-sm font-medium">
              <BookOpen className="h-4 w-4 text-primary" />
              Base de conhecimento deste agente
            </div>
            <Select
              value={kbMode}
              onValueChange={(v) => setKbMode(v as AgentKbMode)}
              disabled={saving}
            >
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">Toda a base de conhecimento da conta</SelectItem>
                <SelectItem value="selected">Apenas documentos selecionados</SelectItem>
                <SelectItem value="none">Não consultar base de conhecimento</SelectItem>
              </SelectContent>
            </Select>

            {kbMode === 'selected' && (
              <div className="space-y-2 pt-1">
                {knowledgeDocuments.length === 0 ? (
                  <p className="text-xs text-muted-foreground">
                    Nenhum documento cadastrado ainda na aba Configuração.
                  </p>
                ) : (
                  <div className="grid max-h-40 gap-2 overflow-y-auto rounded-md border border-border/70 p-2.5 sm:grid-cols-2">
                    {knowledgeDocuments.map((doc) => (
                      <label
                        key={doc.id}
                        className="flex cursor-pointer items-center gap-2 text-xs text-foreground"
                      >
                        <Checkbox
                          checked={kbDocumentIds.includes(doc.id)}
                          onCheckedChange={() =>
                            toggleId(kbDocumentIds, doc.id, setKbDocumentIds)
                          }
                          disabled={saving}
                        />
                        <span className="truncate" title={doc.title}>
                          {doc.title}
                        </span>
                      </label>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Handoff humano & Limite */}
          <div className="space-y-3 rounded-lg border border-border p-4">
            <div className="flex items-center gap-2 text-sm font-medium">
              <UserRound className="h-4 w-4 text-primary" />
              Transferência humana e limites
            </div>
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-2">
                <Label>Atendente humano de handoff</Label>
                <Select
                  value={handoffAgentId || INHERIT_HANDOFF}
                  onValueChange={(v) =>
                    setHandoffAgentId(!v || v === INHERIT_HANDOFF ? '' : v)
                  }
                  disabled={saving}
                >
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value={INHERIT_HANDOFF}>
                      Usar fallback padrão / fila compartilhada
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
                <Label htmlFor="spec-max-replies">
                  Limite de respostas (opcional)
                </Label>
                <Input
                  id="spec-max-replies"
                  type="number"
                  min={1}
                  max={50}
                  value={maxReplies}
                  onChange={(e) => setMaxReplies(e.target.value)}
                  placeholder="Herda limite global"
                  disabled={saving}
                />
              </div>
            </div>

            <div className="space-y-2">
              <Label htmlFor="spec-handoff-msg">
                Mensagem ao lead quando transferir para humano (opcional)
              </Label>
              <Input
                id="spec-handoff-msg"
                value={handoffMessage}
                onChange={(e) => setHandoffMessage(e.target.value)}
                placeholder="Ex.: Vou te conectar agora com um consultor comercial da nossa equipe!"
                disabled={saving}
              />
            </div>
          </div>

          {/* Ações CRM (Tags) */}
          <div className="space-y-2 rounded-lg border border-border p-4">
            <div className="flex items-center gap-2 text-sm font-medium">
              <TagIcon className="h-4 w-4 text-primary" />
              Aplicar tags no contato automaticamente
            </div>
            <p className="text-xs text-muted-foreground">
              Quando este agente assumir a conversa, as tags marcadas são adicionadas ao lead.
            </p>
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

          {/* Status */}
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="flex items-center justify-between gap-3 rounded-md border border-border p-3">
              <div>
                <p className="text-sm font-medium">Agente padrão (fallback)</p>
                <p className="text-xs text-muted-foreground">
                  Atende quando nenhuma regra específica corresponder.
                </p>
              </div>
              <Switch
                checked={isDefault}
                onCheckedChange={setIsDefault}
                disabled={saving}
              />
            </div>

            <div className="flex items-center justify-between gap-3 rounded-md border border-border p-3">
              <div>
                <p className="text-sm font-medium">Agente ativo</p>
                <p className="text-xs text-muted-foreground">
                  Desative para pausar sem perder o prompt.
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
              {isEditing ? 'Salvar alterações' : 'Criar agente'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
