'use client';

/**
 * Toque telefônico sintético via Web Audio API (sem arquivos MP3 externos).
 * Toca um pulso duplo suave (440 Hz + 480 Hz) a cada 3 segundos enquanto
 * houver uma chamada recebida aguardando atendimento.
 */

let ringTimer: ReturnType<typeof setInterval> | null = null;
let ringCtx: AudioContext | null = null;
let activeNodes: Array<{ osc: OscillatorNode; gain: GainNode }> = [];

function getAudioContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  if (ringCtx && ringCtx.state !== 'closed') return ringCtx;
  const Ctor =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctor) return null;
  try {
    ringCtx = new Ctor();
    return ringCtx;
  } catch {
    return null;
  }
}

function playRingBurst() {
  const ctx = getAudioContext();
  if (!ctx) return;
  if (ctx.state === 'suspended') {
    void ctx.resume().catch(() => {});
  }

  const now = ctx.currentTime;
  const freqs = [440, 480];
  const created: Array<{ osc: OscillatorNode; gain: GainNode }> = [];

  for (const freq of freqs) {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(freq, now);

    // Dois pulsos curtos suaves (0.0-0.4s e 0.55-0.95s)
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(0.06, now + 0.03);
    gain.gain.setValueAtTime(0.06, now + 0.37);
    gain.gain.linearRampToValueAtTime(0.0001, now + 0.4);

    gain.gain.setValueAtTime(0.0001, now + 0.55);
    gain.gain.linearRampToValueAtTime(0.06, now + 0.58);
    gain.gain.setValueAtTime(0.06, now + 0.92);
    gain.gain.linearRampToValueAtTime(0.0001, now + 0.95);

    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 1.0);
    created.push({ osc, gain });
  }

  activeNodes = created;
}

export function startCallRingtone(): void {
  if (ringTimer) return;
  playRingBurst();
  ringTimer = setInterval(playRingBurst, 3000);
}

export function stopCallRingtone(): void {
  if (ringTimer) {
    clearInterval(ringTimer);
    ringTimer = null;
  }
  for (const { osc, gain } of activeNodes) {
    try {
      osc.stop();
      osc.disconnect();
      gain.disconnect();
    } catch {
      // nó já encerrado
    }
  }
  activeNodes = [];
}

export function showIncomingCallBrowserNotification(title: string, body: string): void {
  if (typeof window === 'undefined' || !('Notification' in window)) return;
  if (!document.hidden || Notification.permission !== 'granted') return;
  try {
    new Notification(title, {
      body,
      tag: 'adapto-incoming-call',
      requireInteraction: true,
    });
  } catch {
    // Alguns ambientes mobile exigem ServiceWorkerRegistration
  }
}
