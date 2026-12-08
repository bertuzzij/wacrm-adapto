'use client';

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import {
  ExternalLink,
  Mic,
  MicOff,
  Pause,
  PhoneCall,
  PhoneOff,
  Play,
  Video,
  VideoOff,
  Volume2,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { formatCallDuration } from './rules';
import type { WhatsAppCallRecord } from './types';

export function ActiveCallBar({
  call,
  muted,
  volumePct,
  localVideoOn,
  videoSupported,
  remoteVideoStream,
  localVideoStream,
  connectionError,
  onToggleMute,
  onToggleHold,
  onChangeVolume,
  onToggleCamera,
  onRespondVideoUpgrade,
  onHangup,
}: {
  call: WhatsAppCallRecord;
  muted: boolean;
  volumePct: number;
  localVideoOn: boolean;
  videoSupported: boolean;
  remoteVideoStream: MediaStream | null;
  localVideoStream: MediaStream | null;
  connectionError: string | null;
  onToggleMute: () => void;
  onToggleHold: () => void;
  onChangeVolume: (pct: number) => void;
  onToggleCamera: () => void;
  onRespondVideoUpgrade: (accept: boolean) => void;
  onHangup: () => void;
}) {
  const [elapsed, setElapsed] = useState(0);
  const [showVolume, setShowVolume] = useState(false);
  const remoteVideoRef = useRef<HTMLVideoElement | null>(null);
  const localVideoRef = useRef<HTMLVideoElement | null>(null);

  const isHeld = call.status === 'on_hold';
  const isReconnecting = call.status === 'reconnecting';
  const isDialing = call.status === 'dialing';
  const peerVideo = Boolean(call.metadata?.videoState?.peerVideo);
  const upgradeIncoming = Boolean(call.metadata?.videoState?.upgradeIncoming);
  const peerMuted = Boolean(call.metadata?.peerMute);
  const showVideoStage = localVideoOn || peerVideo;

  useEffect(() => {
    if (!call.answered_at) return;
    const startMs = Date.parse(call.answered_at);
    if (!Number.isFinite(startMs)) return;
    const update = () => setElapsed(Math.max(0, Math.floor((Date.now() - startMs) / 1000)));
    const initial = setTimeout(update, 0);
    const timer = setInterval(update, 1000);
    return () => {
      clearTimeout(initial);
      clearInterval(timer);
    };
  }, [call.answered_at]);

  useEffect(() => {
    const el = remoteVideoRef.current;
    if (!el) return;
    if (remoteVideoStream && el.srcObject !== remoteVideoStream) {
      el.srcObject = remoteVideoStream;
      void el.play().catch(() => {});
    }
  }, [remoteVideoStream, showVideoStage]);

  useEffect(() => {
    const el = localVideoRef.current;
    if (!el) return;
    if (localVideoStream && el.srcObject !== localVideoStream) {
      el.srcObject = localVideoStream;
      void el.play().catch(() => {});
    } else if (!localVideoStream) {
      el.srcObject = null;
    }
  }, [localVideoStream, localVideoOn]);

  const displayName = call.peer_name || `+${call.peer_phone}`;
  const statusText = connectionError
    ? connectionError
    : isReconnecting
      ? 'Reconectando… (em espera)'
      : isHeld
        ? 'Em espera'
        : isDialing
          ? 'Chamando…'
          : formatCallDuration(elapsed);

  return (
    <div
      role="region"
      aria-label="Chamada ativa do WhatsApp"
      className="fixed bottom-4 right-4 z-50 w-[360px] max-w-[calc(100vw-2rem)] overflow-hidden rounded-2xl border border-primary/35 bg-card/95 shadow-2xl backdrop-blur-md"
    >
      {showVideoStage && (
        <div className="relative aspect-video w-full bg-black">
          <video
            ref={remoteVideoRef}
            autoPlay
            playsInline
            className="h-full w-full object-contain"
          />
          {localVideoOn && (
            <video
              ref={localVideoRef}
              autoPlay
              muted
              playsInline
              className="absolute bottom-2 right-2 h-20 w-28 rounded-lg border border-white/20 bg-black object-cover shadow-md"
            />
          )}
        </div>
      )}

      <div className="p-3.5">
        <div className="flex items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2.5">
            <span
              className={cn(
                'flex h-9 w-9 shrink-0 items-center justify-center rounded-full',
                isReconnecting || isHeld
                  ? 'bg-amber-500/15 text-amber-500'
                  : 'bg-emerald-500/15 text-emerald-500',
              )}
            >
              <PhoneCall className="h-4 w-4" />
            </span>
            <div className="min-w-0">
              <p className="truncate text-sm font-semibold text-foreground">{displayName}</p>
              <p
                className={cn(
                  'truncate text-xs',
                  connectionError ? 'text-destructive' : 'text-muted-foreground',
                )}
              >
                {statusText}
                {peerMuted ? ' · contato no mudo' : ''}
              </p>
            </div>
          </div>

          {call.conversation_id && (
            <Link
              href={`/inbox?c=${encodeURIComponent(call.conversation_id)}`}
              title="Abrir conversa"
              className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
            >
              <ExternalLink className="h-3.5 w-3.5" />
            </Link>
          )}
        </div>

        {upgradeIncoming && !localVideoOn && (
          <div className="mt-2.5 flex items-center justify-between gap-2 rounded-lg border border-primary/30 bg-primary/10 px-2.5 py-2 text-xs">
            <span className="font-medium text-foreground">Contato solicitou vídeo</span>
            <div className="flex gap-1.5">
              <Button
                type="button"
                size="sm"
                className="h-6 px-2 text-[11px]"
                onClick={() => onRespondVideoUpgrade(true)}
              >
                Aceitar
              </Button>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                className="h-6 px-2 text-[11px]"
                onClick={() => onRespondVideoUpgrade(false)}
              >
                Recusar
              </Button>
            </div>
          </div>
        )}

        {showVolume && (
          <div className="mt-2.5 flex items-center gap-2 rounded-lg bg-muted/60 px-2.5 py-1.5 text-xs">
            <Volume2 className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
            <input
              type="range"
              min={0}
              max={200}
              step={10}
              value={volumePct}
              onChange={(e) => onChangeVolume(Number(e.target.value))}
              aria-label="Volume do áudio recebido"
              className="h-1.5 flex-1 accent-primary"
            />
            <span className="w-9 text-right tabular-nums text-muted-foreground">{volumePct}%</span>
          </div>
        )}

        <div className="mt-3 flex items-center justify-between gap-1.5">
          <div className="flex items-center gap-1.5">
            <Button
              type="button"
              size="icon"
              variant={muted ? 'secondary' : 'outline'}
              onClick={onToggleMute}
              title={muted ? 'Ativar microfone' : 'Silenciar microfone'}
              aria-label={muted ? 'Ativar microfone' : 'Silenciar microfone'}
              className={cn('h-9 w-9', muted && 'border-amber-500/40 text-amber-500')}
            >
              {muted ? <MicOff className="h-4 w-4" /> : <Mic className="h-4 w-4" />}
            </Button>

            <Button
              type="button"
              size="icon"
              variant={isHeld ? 'secondary' : 'outline'}
              disabled={isDialing}
              onClick={onToggleHold}
              title={isHeld ? 'Retomar chamada' : 'Colocar em espera (música)'}
              aria-label={isHeld ? 'Retomar chamada' : 'Colocar em espera'}
              className={cn('h-9 w-9', isHeld && 'border-amber-500/40 text-amber-500')}
            >
              {isHeld ? <Play className="h-4 w-4" /> : <Pause className="h-4 w-4" />}
            </Button>

            {videoSupported && (
              <Button
                type="button"
                size="icon"
                variant={localVideoOn ? 'secondary' : 'outline'}
                disabled={isDialing}
                onClick={onToggleCamera}
                title={localVideoOn ? 'Desligar câmera' : 'Ativar vídeo'}
                aria-label={localVideoOn ? 'Desligar câmera' : 'Ativar vídeo'}
                className={cn('h-9 w-9', localVideoOn && 'border-primary/50 text-primary')}
              >
                {localVideoOn ? <Video className="h-4 w-4" /> : <VideoOff className="h-4 w-4" />}
              </Button>
            )}

            <Button
              type="button"
              size="icon"
              variant={showVolume ? 'secondary' : 'outline'}
              onClick={() => setShowVolume((prev) => !prev)}
              title="Ajustar volume"
              aria-label="Ajustar volume"
              className="h-9 w-9"
            >
              <Volume2 className="h-4 w-4" />
            </Button>
          </div>

          <Button
            type="button"
            size="sm"
            variant="destructive"
            onClick={onHangup}
            className="h-9 gap-1.5 px-3"
          >
            <PhoneOff className="h-4 w-4" />
            Desligar
          </Button>
        </div>
      </div>
    </div>
  );
}
