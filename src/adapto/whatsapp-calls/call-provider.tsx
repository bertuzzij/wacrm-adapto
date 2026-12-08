'use client';

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { toast } from 'sonner';
import { useAuth } from '@/hooks/use-auth';
import { useRealtimeBus } from '@/adapto/realtime/realtime-bus';
import { ActiveCallBar } from './active-call-bar';
import { IncomingCallModal } from './incoming-call-modal';
import {
  showIncomingCallBrowserNotification,
  startCallRingtone,
  stopCallRingtone,
} from './ringtone';
import { formatCallDuration, isLiveCallStatus, isTerminalCallStatus } from './rules';
import {
  isVideoWebCodecsSupported,
  openAstraWebRtcSession,
  type WebRtcCallController,
} from './webrtc';
import type { WhatsAppCallRecord } from './types';

const ACTIVE_CALL_STORAGE_KEY = 'adapto.whatsapp.activeCallId.v1';

async function requestVideoAction(id: string, videoAction: 'request' | 'accept' | 'reject' | 'stop') {
  const response = await fetch(`/api/adapto/calls/${encodeURIComponent(id)}/control`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'video', videoAction }),
  });
  if (!response.ok) {
    const data = await response.json().catch(() => null);
    throw new Error(data?.error || 'O AstraCalls recusou a ação de vídeo.');
  }
}

export interface StartCallInput {
  phone?: string;
  conversationId?: string;
  contactId?: string;
  video?: boolean;
}

export interface WhatsAppCallsContextValue {
  callsEnabled: boolean;
  videoSupported: boolean;
  activeCall: WhatsAppCallRecord | null;
  incomingCall: WhatsAppCallRecord | null;
  isBusy: boolean;
  startCall: (input: StartCallInput) => Promise<void>;
  refreshCallState: () => Promise<void>;
}

const WhatsAppCallsContext = createContext<WhatsAppCallsContextValue | null>(null);

export function WhatsAppCallProvider({ children }: { children: React.ReactNode }) {
  const { user, accountId, canSendMessages } = useAuth();
  const realtimeBus = useRealtimeBus();
  const realtimeConnected = realtimeBus?.isConnected ?? false;

  const [callsEnabled, setCallsEnabled] = useState(false);
  const [activeCall, setActiveCall] = useState<WhatsAppCallRecord | null>(null);
  const [incomingCall, setIncomingCall] = useState<WhatsAppCallRecord | null>(null);
  const [isBusy, setIsBusy] = useState(false);
  const [muted, setMuted] = useState(false);
  const [volumePct, setVolumePct] = useState(100);
  const [silenced, setSilenced] = useState(false);
  const [localVideoOn, setLocalVideoOn] = useState(false);
  const [remoteVideoStream, setRemoteVideoStream] = useState<MediaStream | null>(null);
  const [localVideoStream, setLocalVideoStream] = useState<MediaStream | null>(null);
  const [connectionError, setConnectionError] = useState<string | null>(null);
  const [videoSupported] = useState(() => isVideoWebCodecsSupported());

  const remoteAudioRef = useRef<HTMLAudioElement | null>(null);
  const webrtcRef = useRef<WebRtcCallController | null>(null);
  const activeCallRef = useRef<WhatsAppCallRecord | null>(null);
  const incomingCallRef = useRef<WhatsAppCallRecord | null>(null);
  const reconnectingIdRef = useRef<string | null>(null);
  const mediaGeneration = useRef(0);

  useEffect(() => {
    activeCallRef.current = activeCall;
  }, [activeCall]);

  useEffect(() => {
    incomingCallRef.current = incomingCall;
  }, [incomingCall]);

  const teardownMedia = useCallback((forget = true) => {
    mediaGeneration.current++;
    try {
      webrtcRef.current?.close();
    } catch {
      // ignora
    }
    webrtcRef.current = null;
    setMuted(false);
    setVolumePct(100);
    setLocalVideoOn(false);
    setLocalVideoStream(null);
    setRemoteVideoStream(null);
    setConnectionError(null);
    try {
      if (forget) sessionStorage.removeItem(ACTIVE_CALL_STORAGE_KEY);
    } catch {
      // ignora
    }
  }, []);

  const connectMediaForCall = useCallback(
    async (call: WhatsAppCallRecord, autoStartCamera = false, resume = false) => {
      const generation = ++mediaGeneration.current;
      try {
        webrtcRef.current?.close();
      } catch {
        // ignora
      }
      webrtcRef.current = null;
      setConnectionError(null);
      const controller = await openAstraWebRtcSession({
        callId: call.id,
        startMuted: resume,
        remoteAudioEl: remoteAudioRef.current,
        onRemoteVideoStream: (stream) => {
          if (generation === mediaGeneration.current) setRemoteVideoStream(stream);
        },
        onConnectionStateChange: (state) => {
          if (generation !== mediaGeneration.current) return;
          if (state === 'failed') {
            webrtcRef.current?.close();
            webrtcRef.current = null;
            setLocalVideoOn(false);
            setLocalVideoStream(null);
            setConnectionError('Conexão de áudio instável — tentando reconectar…');
          } else if (state === 'connected') {
            setConnectionError(null);
          }
        },
        reloadSafe: true,
      });
      if (generation !== mediaGeneration.current) {
        controller.close();
        return;
      }
      webrtcRef.current = controller;
      setMuted(resume);
      try {
        sessionStorage.setItem(ACTIVE_CALL_STORAGE_KEY, call.id);
      } catch {
        // ignora
      }
      if (autoStartCamera && isVideoWebCodecsSupported()) {
        try {
          const cam = await controller.startCamera();
          if (cam && generation === mediaGeneration.current) {
            setLocalVideoStream(cam);
            setLocalVideoOn(true);
          }
        } catch (err) {
          toast.error(err instanceof Error ? err.message : 'Não foi possível ligar a câmera.');
        }
      }
    },
    [],
  );

  // Toca o ringtone enquanto existir chamada recebida não silenciada
  useEffect(() => {
    if (incomingCall && incomingCall.status === 'ringing' && !silenced) {
      startCallRingtone();
      return () => stopCallRingtone();
    }
    stopCallRingtone();
  }, [incomingCall, silenced]);

  // Limpa mídia ao desmontar o dashboard shell (logout)
  useEffect(() => {
    return () => {
      stopCallRingtone();
      teardownMedia(false);
    };
  }, [teardownMedia]);

  const refreshCallState = useCallback(async () => {
    if (!user || !accountId) return;
    const currentId = activeCallRef.current?.id;
    try {
      const res = await fetch('/api/adapto/calls?status=live&limit=20', { cache: 'no-store' });
      if (!res.ok) return;
      const data = (await res.json()) as {
        calls?: WhatsAppCallRecord[];
        callsEnabled?: boolean;
      };
      setCallsEnabled(Boolean(data.callsEnabled) && canSendMessages);
      const liveCalls = Array.isArray(data.calls) ? data.calls : [];

      const ringing = data.callsEnabled && canSendMessages && !activeCallRef.current
        ? liveCalls.find((c) => c.status === 'ringing' && c.direction === 'inbound' && !c.handled_by_user_id && !c.metadata?.claimed) ?? null
        : null;
      setIncomingCall(ringing);

      // Recuperação reloadSafe: se o usuário tinha uma chamada ativa nesta aba
      // e recarregou a página (F5), reconecta automaticamente o WebRTC.
      let savedCallId: string | null = null;
      try {
        savedCallId = sessionStorage.getItem(ACTIVE_CALL_STORAGE_KEY);
      } catch {
        savedCallId = null;
      }

      const ownLive = data.callsEnabled && canSendMessages && savedCallId
        ?
        liveCalls.find(
          (c) =>
            c.status !== 'ringing' &&
            c.handled_by_user_id === user.id &&
            c.id === savedCallId,
        ) ?? null : null;

      if (currentId && activeCallRef.current?.id === currentId) {
        const current = liveCalls.find((call) => call.id === currentId && call.handled_by_user_id === user.id);
        if (!current) {
          teardownMedia();
          setActiveCall(null);
        } else if (current.updated_at > activeCallRef.current.updated_at) {
          setActiveCall(current);
        }
      }
      if (ownLive && !webrtcRef.current && reconnectingIdRef.current !== ownLive.id) {
        reconnectingIdRef.current = ownLive.id;
        setActiveCall(ownLive);
        void connectMediaForCall(ownLive, false, true)
          .catch((err) => {
            setConnectionError(
              err instanceof Error ? err.message : 'Não foi possível reconectar o áudio.',
            );
          })
          .finally(() => {
            reconnectingIdRef.current = null;
          });
      }
    } catch {
      // falha silenciosa na consulta inicial
    }
  }, [user, accountId, canSendMessages, connectMediaForCall, teardownMedia]);

  useEffect(() => {
    void refreshCallState();
  }, [realtimeConnected, refreshCallState]);

  const hasLiveCall = Boolean(activeCall || incomingCall);
  useEffect(() => {
    if (!hasLiveCall && (realtimeConnected || !canSendMessages)) return;
    const timer = window.setInterval(() => void refreshCallState(), hasLiveCall ? 6000 : 12000);
    return () => window.clearInterval(timer);
  }, [canSendMessages, hasLiveCall, realtimeConnected, refreshCallState]);

  // Escuta mudanças em tempo real de `adapto_whatsapp_calls` via RealtimeBusProvider
  useEffect(() => {
    if (!realtimeBus || !user) return;
    return realtimeBus.subscribeCalls((event) => {
      if (event.eventType === 'DELETE') return;
      const row = event.new;
      if (!row?.id) return;

      // 1. Chamada recebida tocando
      if (row.status === 'ringing' && row.direction === 'inbound' && !row.handled_by_user_id && !row.metadata?.claimed) {
        if (!activeCallRef.current && canSendMessages) {
          if (incomingCallRef.current?.id !== row.id) setSilenced(false);
          setIncomingCall(row);
          if (event.eventType === 'INSERT') {
            showIncomingCallBrowserNotification(
              row.call_type === 'video' ? 'Chamada de vídeo recebida' : 'Ligação recebida',
              row.peer_name || `+${row.peer_phone}`,
            );
          }
        }
        return;
      }

      // 2. Se a chamada recebida deixou de tocar (atendida por colega, recusada ou perdida)
      if (incomingCallRef.current?.id === row.id) {
        setIncomingCall(null);
        setSilenced(false);
        stopCallRingtone();
      }

      // 3. Atualização da chamada ativa nesta aba
      if (activeCallRef.current?.id === row.id) {
        if (isTerminalCallStatus(row.status)) {
          teardownMedia();
          setActiveCall(null);
          const duration =
            row.duration_seconds && row.duration_seconds > 0
              ? ` (${formatCallDuration(row.duration_seconds)})`
              : '';
          if (row.status === 'rejected') {
            toast.info('Ligação recusada.');
          } else if (row.status === 'missed') {
            toast.info('Ligação não atendida.');
          } else if (row.status === 'failed') {
            toast.error('A ligação falhou.');
          } else {
            toast.info(`Ligação encerrada${duration}.`);
          }
        } else if (isLiveCallStatus(row.status)) {
          setActiveCall(row);
        }
      }
    });
  }, [realtimeBus, user, canSendMessages, teardownMedia]);

  const startCall = useCallback(
    async (input: StartCallInput) => {
      if (!canSendMessages) {
        toast.error('Seu papel nesta conta não permite realizar ligações.');
        return;
      }
      if (input.video && !isVideoWebCodecsSupported()) {
        toast.error('Use um navegador compatível com WebCodecs para chamadas de vídeo.');
        return;
      }
      if (activeCallRef.current) {
        toast.error('Encerre a ligação atual antes de iniciar outra.');
        return;
      }
      setIsBusy(true);
      try {
        const res = await fetch('/api/adapto/calls/start', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(input),
        });
        const data = (await res.json().catch(() => ({}))) as {
          call?: WhatsAppCallRecord;
          error?: string;
        };
        if (!res.ok || !data.call) {
          throw new Error(data.error || 'Não foi possível iniciar a ligação.');
        }

        setActiveCall(data.call);
        try {
          await connectMediaForCall(data.call, Boolean(input.video));
        } catch (mediaErr) {
          // Se falhou microfone/WebRTC, encerra a chamada criada no AstraCalls
          await fetch(`/api/adapto/calls/${encodeURIComponent(data.call.id)}/hangup`, {
            method: 'POST',
          }).catch(() => {});
          teardownMedia();
          setActiveCall(null);
          throw mediaErr;
        }
      } catch (err) {
        toast.error(err instanceof Error ? err.message : 'Erro ao iniciar ligação.');
      } finally {
        setIsBusy(false);
      }
    },
    [canSendMessages, connectMediaForCall, teardownMedia],
  );

  const acceptIncoming = useCallback(async () => {
    const inc = incomingCallRef.current;
    if (!inc || !canSendMessages || activeCallRef.current) return;
    setIsBusy(true);
    stopCallRingtone();
    try {
      const res = await fetch(`/api/adapto/calls/${encodeURIComponent(inc.id)}/accept`, {
        method: 'POST',
      });
      const data = (await res.json().catch(() => ({}))) as {
        call?: WhatsAppCallRecord;
        error?: string;
      };
      if (!res.ok || !data.call) {
        if (res.status === 409) {
          setIncomingCall(null);
        }
        throw new Error(data.error || 'Não foi possível atender a ligação.');
      }
      setIncomingCall(null);
      setSilenced(false);
      setActiveCall(data.call);
      try {
        // Atender = aceitar a ligação, não ligar a câmera. O canal H.264 já
        // vem negociado, então o vídeo do contato aparece sozinho; a câmera
        // local só liga quando o atendente aperta o botão de vídeo (que envia
        // `POST .../video/request`), igual ao widget oficial do AstraCalls.
        await connectMediaForCall(data.call, false);
      } catch (mediaErr) {
        await fetch(`/api/adapto/calls/${encodeURIComponent(data.call.id)}/hangup`, {
          method: 'POST',
        }).catch(() => {});
        teardownMedia();
        setActiveCall(null);
        throw mediaErr;
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Erro ao atender ligação.');
    } finally {
      setIsBusy(false);
    }
  }, [canSendMessages, connectMediaForCall, teardownMedia]);

  const rejectIncoming = useCallback(async () => {
    const inc = incomingCallRef.current;
    if (!inc) return;
    setIsBusy(true);
    stopCallRingtone();
    try {
      const response = await fetch(`/api/adapto/calls/${encodeURIComponent(inc.id)}/reject`, { method: 'POST' });
      if (!response.ok) throw new Error('Não foi possível recusar a ligação.');
      setIncomingCall(null);
      setSilenced(false);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Não foi possível recusar a ligação.');
      if (incomingCallRef.current?.id === inc.id && !silenced) startCallRingtone();
    } finally {
      setIsBusy(false);
    }
  }, [silenced]);

  const silenceIncoming = useCallback(() => {
    setSilenced(true);
    stopCallRingtone();
  }, []);

  const hangup = useCallback(async () => {
    const current = activeCallRef.current;
    if (!current) return;
    try {
      const response = await fetch(`/api/adapto/calls/${encodeURIComponent(current.id)}/hangup`, { method: 'POST' });
      if (!response.ok && response.status !== 404) throw new Error('Não foi possível encerrar a ligação.');
      teardownMedia();
      setActiveCall(null);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Não foi possível encerrar a ligação.');
    }
  }, [teardownMedia]);

  const toggleMute = useCallback(() => {
    const current = activeCallRef.current;
    if (!current) return;
    const nextMuted = !muted;
    setMuted(nextMuted);
    webrtcRef.current?.setMuted(nextMuted);
    void fetch(`/api/adapto/calls/${encodeURIComponent(current.id)}/control`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'mute', muted: nextMuted }),
    }).catch(() => {});
  }, [muted]);

  const toggleHold = useCallback(async () => {
    const current = activeCallRef.current;
    if (!current) return;
    const action = current.status === 'on_hold' ? 'resume' : 'hold';
    try {
      const res = await fetch(`/api/adapto/calls/${encodeURIComponent(current.id)}/control`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, moh: true }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        call?: WhatsAppCallRecord;
        error?: string;
      };
      if (!res.ok) throw new Error(data.error || 'Falha ao alternar espera.');
      if (data.call) setActiveCall(data.call);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Erro ao alternar espera.');
    }
  }, []);

  const setVolume = useCallback((pct: number) => {
    const clamped = Math.min(Math.max(pct, 0), 200);
    setVolumePct(clamped);
    const current = activeCallRef.current;
    if (!current) return;
    void fetch(`/api/adapto/calls/${encodeURIComponent(current.id)}/control`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'volume', level: clamped / 100 }),
    }).catch(() => {});
  }, []);

  const toggleCamera = useCallback(async () => {
    const current = activeCallRef.current;
    const ctrl = webrtcRef.current;
    if (!current || !ctrl) return;
    if (localVideoOn) {
      ctrl.stopCamera();
      setLocalVideoStream(null);
      setLocalVideoOn(false);
      void requestVideoAction(current.id, 'stop').catch((err: Error) => toast.error(err.message));
      return;
    }
    try {
      const cam = await ctrl.startCamera();
      if (!cam) return;
      // A manual reactivation needs an upgrade even when the history
      // classifies the call as video.
      await requestVideoAction(current.id, 'request');
      if (webrtcRef.current !== ctrl) return;
      setLocalVideoStream(cam);
      setLocalVideoOn(true);
    } catch (err) {
      ctrl.stopCamera();
      toast.error(err instanceof Error ? err.message : 'Não foi possível ligar a câmera.');
    }
  }, [localVideoOn]);

  const respondVideoUpgrade = useCallback(async (accept: boolean) => {
    const current = activeCallRef.current;
    const ctrl = webrtcRef.current;
    if (!current || !ctrl) return;
    const attached = localVideoOn;
    try {
      const cam = accept ? await ctrl.startCamera() : null;
      if (accept && !cam) throw new Error('Não foi possível ligar a câmera.');
      await requestVideoAction(current.id, accept ? 'accept' : 'reject');
      if (cam && webrtcRef.current === ctrl) {
        setLocalVideoStream(cam);
        setLocalVideoOn(true);
      }
    } catch (err) {
      if (accept && !attached) ctrl.stopCamera();
      toast.error(err instanceof Error ? err.message : 'Erro ao responder solicitação de vídeo.');
    }
  }, [localVideoOn]);

  const value = useMemo<WhatsAppCallsContextValue>(
    () => ({
      callsEnabled,
      videoSupported,
      activeCall,
      incomingCall,
      isBusy,
      startCall,
      refreshCallState,
    }),
    [callsEnabled, videoSupported, activeCall, incomingCall, isBusy, startCall, refreshCallState],
  );

  return (
    <WhatsAppCallsContext.Provider value={value}>
      {children}
      {/* Elemento de áudio persistente para o downlink WebRTC */}
      <audio ref={remoteAudioRef} autoPlay playsInline className="hidden" />
      {incomingCall && !activeCall && (
        <IncomingCallModal
          call={incomingCall}
          busy={isBusy}
          silenced={silenced}
          onAccept={() => void acceptIncoming()}
          onReject={() => void rejectIncoming()}
          onSilence={silenceIncoming}
        />
      )}
      {activeCall && (
        <ActiveCallBar
          call={activeCall}
          muted={muted}
          volumePct={volumePct}
          localVideoOn={localVideoOn}
          videoSupported={videoSupported}
          remoteVideoStream={remoteVideoStream}
          localVideoStream={localVideoStream}
          connectionError={connectionError}
          onToggleMute={toggleMute}
          onToggleHold={() => void toggleHold()}
          onChangeVolume={setVolume}
          onToggleCamera={() => void toggleCamera()}
          onRespondVideoUpgrade={(accept) => void respondVideoUpgrade(accept)}
          onHangup={() => void hangup()}
        />
      )}
    </WhatsAppCallsContext.Provider>
  );
}

export function useWhatsAppCalls(): WhatsAppCallsContextValue | null {
  return useContext(WhatsAppCallsContext);
}
