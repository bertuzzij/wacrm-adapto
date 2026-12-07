'use client';

import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Bot, Loader2 } from 'lucide-react';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';

interface AgentOption {
  id: string;
  name: string;
  slug: string;
  is_default: boolean;
}

const AUTO_TRIAGE = '__auto__';

/**
 * Barra compacta na Inbox (exibida somente quando a Orquestração Multi-Agente
 * está ativada e nenhum humano assumiu a conversa) mostrando qual especialista
 * de IA está atendendo o lead e permitindo trocar manualmente.
 */
export function ConversationAiAgentBar({
  conversationId,
  disabled,
  assignedAgentId,
}: {
  conversationId: string;
  disabled?: boolean;
  assignedAgentId?: string | null;
}) {
  const [enabled, setEnabled] = useState(false);
  const [agents, setAgents] = useState<AgentOption[]>([]);
  const [activeAgentId, setActiveAgentId] = useState<string | null>(null);
  const [reason, setReason] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch(
          `/api/adapto/ai/orchestration/conversations/${conversationId}`,
          { cache: 'no-store' },
        );
        if (!res.ok) return;
        const data = await res.json().catch(() => ({}));
        if (cancelled) return;
        setEnabled(Boolean(data.enabled));
        setAgents(Array.isArray(data.agents) ? data.agents : []);
        setActiveAgentId(data.activeAgentId ?? null);
        setReason(data.lastRouteReason ?? null);
      } catch {
        // Best-effort na Inbox
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [conversationId]);

  if (!enabled || agents.length === 0) return null;
  if (disabled || assignedAgentId) return null;

  const handleSwitch = async (value: string | null) => {
    const nextId = !value || value === AUTO_TRIAGE ? null : value;
    setSaving(true);
    try {
      const res = await fetch(
        `/api/adapto/ai/orchestration/conversations/${conversationId}`,
        {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ active_agent_id: nextId }),
        },
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(data.error ?? 'Não foi possível trocar o agente de IA.');
        return;
      }
      setActiveAgentId(data.activeAgentId ?? null);
      setReason(data.lastRouteReason ?? null);
      toast.success(
        nextId
          ? 'Especialista de IA atualizado nesta conversa.'
          : 'Conversa devolvida para triagem automática.',
      );
    } catch {
      toast.error('Erro de rede ao trocar agente de IA.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/70 bg-muted/25 px-3 py-1.5 text-xs sm:px-4">
      <div className="flex min-w-0 items-center gap-1.5 text-muted-foreground">
        <Bot className="h-3.5 w-3.5 shrink-0 text-primary" />
        <span className="font-medium text-foreground">Especialista IA:</span>
        {reason && (
          <span className="hidden truncate sm:inline" title={reason}>
            {reason}
          </span>
        )}
      </div>

      <div className="flex items-center gap-1.5">
        {saving && <Loader2 className="h-3 w-3 animate-spin text-muted-foreground" />}
        <Select
          value={activeAgentId || AUTO_TRIAGE}
          onValueChange={handleSwitch}
          disabled={saving}
        >
          <SelectTrigger className="h-7 w-[190px] text-xs">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={AUTO_TRIAGE}>Triagem automática</SelectItem>
            {agents.map((a) => (
              <SelectItem key={a.id} value={a.id}>
                {a.name}
                {a.is_default ? ' (padrão)' : ''}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
    </div>
  );
}
