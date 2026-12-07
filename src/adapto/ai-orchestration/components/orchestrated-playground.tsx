'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import {
  ArrowRight,
  Bot,
  Cpu,
  GitBranch,
  Loader2,
  RotateCcw,
  Send,
  ShieldAlert,
  Tag as TagIcon,
  UserCircle2,
} from 'lucide-react';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { AiPlayground } from '@/components/agents/ai-playground';
import { fetchAccountMembers, memberLabel } from '@/lib/account/members';
import type { AccountMember, Tag } from '@/types';
import type { OrchestratedTrace } from '../types';

interface Turn {
  role: 'user' | 'assistant';
  content: string;
  handoff?: boolean;
  trace?: OrchestratedTrace;
}

const SOURCE_LABELS: Record<string, string> = {
  rule_keyword: 'Regra (Palavra-chave)',
  rule_tag: 'Regra (Tag CRM)',
  rule_intent: 'Regra (Intenção IA)',
  agent_intent: 'Classificado por Intenção IA',
  sticky_kept: 'Mantido no agente ativo',
  agent_transfer: 'Transferência entre IAs',
  fallback_default_agent: 'Fallback: Agente Padrão',
  fallback_legacy_prompt: 'Fallback: Prompt Global',
  fallback_handoff: 'Fallback: Humano',
};

/**
 * Wrapper do Playground de Agentes de IA:
 * - Quando a Orquestração Multi-Agente está desligada, renderiza o
 *   `<AiPlayground />` original sem nenhuma alteração.
 * - Quando ligada, testa o pipeline multi-agente completo com trace visual
 *   por turno (agente escolhido, regra, transferência, tags e fallback).
 */
export function OrchestratedPlayground({
  onGoToSetup,
  onGoToOrchestration,
}: {
  onGoToSetup?: () => void;
  onGoToOrchestration?: () => void;
}) {
  const [checking, setChecking] = useState(true);
  const [orchestrationEnabled, setOrchestrationEnabled] = useState(false);
  const [tags, setTags] = useState<Tag[]>([]);
  const [members, setMembers] = useState<AccountMember[]>([]);

  const [simulatedTagIds, setSimulatedTagIds] = useState<string[]>([]);
  const [activeAgentId, setActiveAgentId] = useState<string | null>(null);
  const [activeAgentName, setActiveAgentName] = useState<string | null>(null);
  const [turns, setTurns] = useState<Turn[]>([]);
  const [input, setInput] = useState('');
  const [sending, setSending] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch('/api/adapto/ai/orchestration', {
          cache: 'no-store',
        });
        const data = await res.json().catch(() => ({}));
        if (!cancelled && res.ok) {
          setOrchestrationEnabled(Boolean(data?.settings?.is_enabled));
          setTags(Array.isArray(data?.tags) ? data.tags : []);
        }
      } catch {
        // Fallback silencioso para playground padrão
      } finally {
        if (!cancelled) setChecking(false);
      }
    })();
    void fetchAccountMembers().then((m) => {
      if (!cancelled) setMembers(m);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight });
  }, [turns, sending]);

  const tagsById = useMemo(() => new Map(tags.map((t) => [t.id, t])), [tags]);
  const membersById = useMemo(
    () => new Map(members.map((m) => [m.user_id, m])),
    [members],
  );

  if (checking) {
    return (
      <div className="flex h-[50vh] items-center justify-center text-sm text-muted-foreground">
        <Loader2 className="mr-2 h-4 w-4 animate-spin" /> Carregando playground…
      </div>
    );
  }

  if (!orchestrationEnabled) {
    return <AiPlayground onGoToSetup={onGoToSetup} />;
  }

  const toggleSimulatedTag = (id: string) => {
    setSimulatedTagIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id],
    );
  };

  const reset = () => {
    setTurns([]);
    setActiveAgentId(null);
    setActiveAgentName(null);
  };

  const send = async () => {
    const text = input.trim();
    if (!text || sending) return;

    const next: Turn[] = [...turns, { role: 'user', content: text }];
    setTurns(next);
    setInput('');
    setSending(true);
    try {
      const res = await fetch('/api/adapto/ai/orchestration/playground', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          messages: next.map((t) => ({ role: t.role, content: t.content })),
          activeAgentId,
          contactTagIds: simulatedTagIds,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(data.error ?? 'Não foi possível obter resposta.');
        setTurns(turns);
        setInput(text);
        return;
      }

      const trace = data.trace as OrchestratedTrace | undefined;
      if (data.activeAgentId) {
        setActiveAgentId(data.activeAgentId);
        setActiveAgentName(data.activeAgentName ?? trace?.agentName ?? null);
      }

      setTurns([
        ...next,
        {
          role: 'assistant',
          content:
            typeof data.reply === 'string' && data.reply.trim()
              ? data.reply
              : '',
          handoff: Boolean(data.handoff),
          trace,
        },
      ]);
    } catch {
      toast.error('Não foi possível conectar ao orquestrador de IA.');
      setTurns(turns);
      setInput(text);
    } finally {
      setSending(false);
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      void send();
    }
  };

  return (
    <div className="flex h-[64vh] min-h-[460px] flex-col rounded-xl border border-border bg-card">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-3">
        <div className="flex flex-wrap items-center gap-2">
          <Bot className="h-4 w-4 text-primary" />
          <span className="text-sm font-medium text-foreground">
            Playground Multi-Agente
          </span>
          {activeAgentName ? (
            <Badge variant="default" className="text-[11px]">
              Ativo: {activeAgentName}
            </Badge>
          ) : (
            <Badge variant="secondary" className="text-[11px]">
              Aguardando triagem
            </Badge>
          )}
        </div>
        <div className="flex items-center gap-2">
          {onGoToOrchestration && (
            <Button
              variant="ghost"
              size="sm"
              onClick={onGoToOrchestration}
              className="text-xs text-muted-foreground"
            >
              <GitBranch className="mr-1.5 h-3.5 w-3.5" /> Editar roteamento
            </Button>
          )}
          <Button
            variant="ghost"
            size="sm"
            onClick={reset}
            disabled={turns.length === 0 || sending}
            className="text-muted-foreground"
          >
            <RotateCcw className="mr-1.5 h-3.5 w-3.5" /> Reiniciar
          </Button>
        </div>
      </div>

      {/* Simulador de tags do lead (para testar regras por tag) */}
      {tags.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5 border-b border-border/70 bg-muted/20 px-4 py-2 text-xs">
          <span className="inline-flex items-center gap-1 text-muted-foreground">
            <TagIcon className="h-3 w-3" /> Simular tags no lead:
          </span>
          {tags.slice(0, 12).map((tag) => {
            const active = simulatedTagIds.includes(tag.id);
            return (
              <button
                key={tag.id}
                type="button"
                onClick={() => toggleSimulatedTag(tag.id)}
                className={cn(
                  'inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] transition-colors',
                  active
                    ? 'border-primary bg-primary/15 font-medium text-primary'
                    : 'border-border bg-background text-muted-foreground hover:text-foreground',
                )}
              >
                <span
                  className="h-1.5 w-1.5 rounded-full"
                  style={{ backgroundColor: tag.color || '#64748b' }}
                />
                {tag.name}
              </button>
            );
          })}
        </div>
      )}

      {/* Transcript */}
      <div ref={scrollRef} className="flex-1 space-y-4 overflow-y-auto p-4">
        {turns.length === 0 && (
          <div className="flex h-full flex-col items-center justify-center text-center text-sm text-muted-foreground">
            <GitBranch className="mb-2 h-8 w-8 text-primary/60" />
            <p className="font-medium text-foreground">
              Teste o roteamento e seus agentes especialistas em tempo real
            </p>
            <p className="mt-1 max-w-md text-xs">
              Envie mensagens como se fosse um lead (ex.: saudação, pedido de
              orçamento, dúvida técnica) e veja exatamente qual regra, agente,
              modelo, tag ou fallback foi acionado.
            </p>
            {onGoToOrchestration && (
              <Button
                variant="link"
                size="sm"
                onClick={onGoToOrchestration}
                className="mt-1 h-auto p-0 text-xs"
              >
                Ajustar agentes e regras <ArrowRight className="ml-1 h-3 w-3" />
              </Button>
            )}
          </div>
        )}

        {turns.map((turn, i) => {
          const trace = turn.trace;
          const humanMember = trace?.handoffTargetHumanId
            ? membersById.get(trace.handoffTargetHumanId)
            : null;
          const appliedTags = (trace?.appliedTagIds ?? [])
            .map((id) => tagsById.get(id))
            .filter(Boolean) as Tag[];

          return (
            <div
              key={i}
              className={cn(
                'flex gap-2',
                turn.role === 'user' ? 'justify-end' : 'justify-start',
              )}
            >
              {turn.role === 'assistant' && (
                <Bot className="mt-1 h-5 w-5 shrink-0 text-primary" />
              )}
              <div className="max-w-[85%] space-y-1.5">
                {/* Trace badges do roteamento */}
                {turn.role === 'assistant' && trace && (
                  <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                    {trace.agentName && (
                      <Badge variant="default" className="h-5 gap-1 px-2 text-[10px]">
                        <Bot className="h-2.5 w-2.5" />
                        {trace.agentName}
                      </Badge>
                    )}
                    <Badge variant="outline" className="h-5 px-2 text-[10px] font-normal">
                      {SOURCE_LABELS[trace.source] ?? trace.source}
                      {trace.ruleName ? `: ${trace.ruleName}` : ''}
                    </Badge>
                    {trace.transferredFromAgentName && (
                      <Badge variant="secondary" className="h-5 px-2 text-[10px]">
                        {trace.transferredFromAgentName} → {trace.agentName}
                      </Badge>
                    )}
                    {trace.modelUsed && (
                      <Badge variant="outline" className="h-5 gap-1 px-2 text-[10px] font-normal">
                        <Cpu className="h-2.5 w-2.5" />
                        {trace.modelUsed}
                        {trace.usedFallbackModel ? ' (reserva)' : ''}
                      </Badge>
                    )}
                    {appliedTags.map((tag) => (
                      <Badge
                        key={tag.id}
                        variant="outline"
                        className="h-5 gap-1 px-2 text-[10px] font-normal"
                      >
                        <TagIcon className="h-2.5 w-2.5" />+{tag.name}
                      </Badge>
                    ))}
                  </div>
                )}

                <div
                  className={cn(
                    'rounded-2xl px-3.5 py-2 text-sm',
                    turn.role === 'user'
                      ? 'rounded-br-sm bg-primary text-primary-foreground'
                      : 'rounded-bl-sm bg-muted text-foreground',
                  )}
                >
                  {turn.content && (
                    <p className="whitespace-pre-wrap">{turn.content}</p>
                  )}
                  {turn.role === 'assistant' && turn.handoff && (
                    <p
                      className={cn(
                        'flex items-center gap-1.5 text-xs text-amber-600 dark:text-amber-400',
                        turn.content && 'mt-2 border-t border-border/50 pt-1.5',
                      )}
                    >
                      <ShieldAlert className="h-3.5 w-3.5 shrink-0" />
                      <span>
                        Conversa transferida para:{' '}
                        <strong>
                          {humanMember
                            ? memberLabel(humanMember)
                            : 'Fila humana compartilhada'}
                        </strong>
                        {trace?.reason ? ` — ${trace.reason}` : ''}
                      </span>
                    </p>
                  )}
                </div>
              </div>
              {turn.role === 'user' && (
                <UserCircle2 className="mt-1 h-5 w-5 shrink-0 text-muted-foreground" />
              )}
            </div>
          );
        })}

        {sending && (
          <div className="flex items-center gap-2 text-sm text-muted-foreground">
            <Bot className="h-5 w-5 text-primary" />
            <Loader2 className="h-4 w-4 animate-spin" /> Roteando e gerando
            resposta…
          </div>
        )}
      </div>

      {/* Composer */}
      <div className="flex items-end gap-2 border-t border-border p-3">
        <textarea
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={handleKeyDown}
          placeholder="Digite uma mensagem como se fosse um lead…"
          rows={1}
          className="flex-1 resize-none rounded-xl border border-border bg-muted px-4 py-2.5 text-sm text-foreground placeholder-muted-foreground outline-none focus:border-primary/50"
        />
        <Button
          size="sm"
          onClick={send}
          disabled={!input.trim() || sending}
          className="h-9 w-9 shrink-0 p-0"
        >
          {sending ? (
            <Loader2 className="h-4 w-4 animate-spin" />
          ) : (
            <Send className="h-4 w-4" />
          )}
        </Button>
      </div>
    </div>
  );
}
