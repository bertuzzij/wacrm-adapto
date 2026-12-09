'use client';

import Link from 'next/link';
import { BellOff, ExternalLink, Phone, PhoneIncoming, PhoneOff, Video } from 'lucide-react';
import { Button } from '@/components/ui/button';
import type { WhatsAppCallRecord } from './types';

export function IncomingCallModal({
  call,
  busy,
  silenced,
  onAccept,
  onReject,
  onSilence,
}: {
  call: WhatsAppCallRecord;
  busy: boolean;
  silenced: boolean;
  onAccept: () => void;
  onReject: () => void;
  onSilence: () => void;
}) {
  const displayName = call.peer_name || `+${call.peer_phone}`;
  const isVideo = call.call_type === 'video';

  return (
    <div
      role="dialog"
      aria-modal="false"
      aria-label="Chamada recebida do WhatsApp"
      className="fixed right-4 top-4 z-50 w-[340px] max-w-[calc(100vw-2rem)] rounded-2xl border border-emerald-500/40 bg-card/95 p-4 shadow-2xl backdrop-blur-md animate-in fade-in-0 slide-in-from-top-3 duration-200"
    >
      <div className="flex items-start gap-3">
        <span className="relative flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-emerald-500/15 text-emerald-500">
          <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-500/30" />
          {isVideo ? <Video className="relative h-5 w-5" /> : <PhoneIncoming className="relative h-5 w-5" />}
        </span>

        <div className="min-w-0 flex-1">
          <p className="text-[11px] font-medium uppercase tracking-wide text-emerald-500">
            {isVideo ? 'Chamada de vídeo recebida' : 'Ligação recebida no WhatsApp'}
          </p>
          <p className="truncate text-base font-semibold text-foreground">{displayName}</p>
          {call.peer_name && (
            <p className="truncate text-xs text-muted-foreground">+{call.peer_phone}</p>
          )}
        </div>
      </div>

      <div className="mt-4 flex items-center gap-2">
        <Button
          type="button"
          size="sm"
          disabled={busy}
          onClick={onAccept}
          className="flex-1 gap-1.5 bg-emerald-600 text-white hover:bg-emerald-700"
        >
          <Phone className="h-4 w-4" />
          Atender
        </Button>
        <Button
          type="button"
          size="sm"
          variant="destructive"
          disabled={busy}
          onClick={onReject}
          className="flex-1 gap-1.5"
        >
          <PhoneOff className="h-4 w-4" />
          Recusar
        </Button>
        <Button
          type="button"
          size="icon"
          variant="outline"
          disabled={busy || silenced}
          onClick={onSilence}
          title={silenced ? 'Toque silenciado' : 'Silenciar toque'}
          aria-label="Silenciar toque"
          className="h-8 w-8 shrink-0"
        >
          <BellOff className="h-4 w-4" />
        </Button>
      </div>

      {call.conversation_id && (
        <div className="mt-2.5 flex justify-end">
          <Link
            href={`/inbox?c=${encodeURIComponent(call.conversation_id)}`}
            // `replace` porque o pop-up pode ser clicado quando a inbox já
            // está open: um push empilharia uma segunda entrada de /inbox
            // no histórico e o botão "voltar" pareceria travado.
            replace
            className="inline-flex items-center gap-1 text-xs text-primary hover:underline"
          >
            Abrir conversa
            <ExternalLink className="h-3 w-3" />
          </Link>
        </div>
      )}
    </div>
  );
}
