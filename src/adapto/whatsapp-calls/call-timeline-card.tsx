'use client';

import { useState } from 'react';
import {
  Loader2,
  Phone,
  PhoneIncoming,
  PhoneMissed,
  PhoneOff,
  PhoneOutgoing,
  Play,
  Video,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { formatCallDuration } from './rules';
import type { WhatsAppCallRecord } from './types';

function describeCall(call: WhatsAppCallRecord): {
  label: string;
  tone: 'neutral' | 'success' | 'danger' | 'warning';
} {
  if (call.status === 'auto_rejected') {
    return { label: 'Ligação recusada automaticamente', tone: 'warning' };
  }
  if (call.status === 'rejected') {
    return {
      label: call.direction === 'inbound' ? 'Ligação recusada' : 'Ligação recusada pelo contato',
      tone: 'danger',
    };
  }
  if (call.status === 'missed') {
    return {
      label: call.direction === 'inbound' ? 'Ligação perdida' : 'Sem resposta',
      tone: 'danger',
    };
  }
  if (call.status === 'failed') {
    return { label: 'Falha na ligação', tone: 'danger' };
  }
  if (call.status === 'ringing' || call.status === 'dialing') {
    return {
      label: call.direction === 'inbound' ? 'Ligação tocando...' : 'Chamando...',
      tone: 'warning',
    };
  }
  if (call.status === 'active' || call.status === 'on_hold' || call.status === 'reconnecting') {
    return {
      label: call.status === 'on_hold' ? 'Ligação em espera' : 'Ligação em andamento',
      tone: 'success',
    };
  }
  const kind = call.call_type === 'video' ? 'Chamada de vídeo' : 'Ligação';
  return {
    label: call.direction === 'inbound' ? `${kind} recebida` : `${kind} efetuada`,
    tone: 'neutral',
  };
}

export function CallTimelineCard({
  call,
  canCallBack,
  onCallBack,
}: {
  call: WhatsAppCallRecord;
  canCallBack?: boolean;
  onCallBack?: () => void;
}) {
  const [recordingUrl, setRecordingUrl] = useState<string | null>(null);
  const [loadingRec, setLoadingRec] = useState(false);
  const [recError, setRecError] = useState<string | null>(null);

  const info = describeCall(call);
  const timeStr = new Date(call.started_at).toLocaleTimeString('pt-BR', {
    hour: '2-digit',
    minute: '2-digit',
  });
  const durationLabel =
    call.duration_seconds != null && call.duration_seconds > 0
      ? formatCallDuration(call.duration_seconds)
      : null;

  async function handleLoadRecording() {
    setLoadingRec(true);
    setRecError(null);
    try {
      const res = await fetch(`/api/adapto/calls/${encodeURIComponent(call.id)}/recording`, {
        cache: 'no-store',
      });
      const data = (await res.json().catch(() => ({}))) as { url?: string; error?: string };
      if (!res.ok || !data.url) {
        throw new Error(data.error || 'Não foi possível carregar a gravação.');
      }
      setRecordingUrl(data.url);
    } catch (err) {
      setRecError(err instanceof Error ? err.message : 'Erro ao abrir gravação.');
    } finally {
      setLoadingRec(false);
    }
  }

  const Icon =
    call.call_type === 'video'
      ? Video
      : call.status === 'missed'
        ? PhoneMissed
        : call.status === 'rejected' || call.status === 'auto_rejected' || call.status === 'failed'
          ? PhoneOff
          : call.direction === 'inbound'
            ? PhoneIncoming
            : PhoneOutgoing;

  return (
    <div className="my-2 flex justify-center">
      <div className="w-full max-w-md rounded-xl border border-border/70 bg-card/80 px-3.5 py-2.5 text-xs shadow-xs">
        <div className="flex items-center justify-between gap-3">
          <div className="flex min-w-0 items-center gap-2.5">
            <span
              className={cn(
                'flex h-8 w-8 shrink-0 items-center justify-center rounded-full',
                info.tone === 'danger' && 'bg-destructive/15 text-destructive',
                info.tone === 'warning' && 'bg-amber-500/15 text-amber-500',
                info.tone === 'success' && 'bg-emerald-500/15 text-emerald-500',
                info.tone === 'neutral' && 'bg-primary/10 text-primary',
              )}
            >
              <Icon className="h-4 w-4" />
            </span>
            <div className="min-w-0">
              <p className="truncate font-medium text-foreground">{info.label}</p>
              <p className="text-[11px] text-muted-foreground">
                {timeStr}
                {durationLabel ? ` · ${durationLabel}` : ''}
                {call.metadata?.autoReplied ? ' · mensagem automática enviada' : ''}
              </p>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            {call.recording_storage_path && !recordingUrl && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-7 gap-1 px-2 text-[11px]"
                disabled={loadingRec}
                onClick={() => void handleLoadRecording()}
              >
                {loadingRec ? (
                  <Loader2 className="h-3 w-3 animate-spin" />
                ) : (
                  <Play className="h-3 w-3" />
                )}
                Gravação
              </Button>
            )}
            {canCallBack && onCallBack && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="h-7 gap-1 px-2 text-[11px]"
                onClick={onCallBack}
                title="Ligar novamente"
              >
                <Phone className="h-3 w-3" />
                Ligar
              </Button>
            )}
          </div>
        </div>

        {recordingUrl && (
          <div className="mt-2">
            <audio
              controls
              preload="metadata"
              src={recordingUrl}
              className="h-8 w-full"
            />
          </div>
        )}
        {recError && <p className="mt-1.5 text-[11px] text-destructive">{recError}</p>}
      </div>
    </div>
  );
}
