'use client';

// ============================================================
// Helper de gravação de áudio no navegador compatível com a
// Instagram Messaging API (aceita MP4/M4A e WAV até 25 MB).
//
// Usa `audio/mp4` quando suportado nativamente pelo MediaRecorder
// e faz conversão leve para WAV PCM 16-bit mono via Web Audio API
// como fallback universal (ex.: browsers que só gravam WebM/Opus).
// ============================================================

export interface RecordedAudioResult {
  blob: Blob;
  mimeType: string;
  extension: 'm4a' | 'wav';
}

export function pickPreferredAudioMime(): string | null {
  if (typeof MediaRecorder === 'undefined') return null;
  const candidates = [
    'audio/mp4',
    'audio/mp4;codecs=mp4a.40.2',
    'audio/webm;codecs=opus',
    'audio/webm',
    'audio/ogg;codecs=opus',
  ];
  for (const mime of candidates) {
    if (MediaRecorder.isTypeSupported(mime)) return mime;
  }
  return null;
}

/**
 * Converte um Blob de áudio (WebM/Ogg/etc.) em WAV PCM 16-bit mono
 * para compatibilidade garantida com a API de mensagens do Instagram.
 */
export async function convertAudioBlobToWav(source: Blob): Promise<Blob> {
  const arrayBuffer = await source.arrayBuffer();
  const AudioCtx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext: typeof AudioContext })
      .webkitAudioContext;
  const ctx = new AudioCtx();

  try {
    const decoded = await ctx.decodeAudioData(arrayBuffer.slice(0));
    const numChannels = 1;
    const targetSampleRate = Math.min(decoded.sampleRate, 24_000);
    const offline = new OfflineAudioContext(
      numChannels,
      Math.max(1, Math.ceil(decoded.duration * targetSampleRate)),
      targetSampleRate,
    );
    const bufferSource = offline.createBufferSource();
    bufferSource.buffer = decoded;
    bufferSource.connect(offline.destination);
    bufferSource.start(0);
    const rendered = await offline.startRendering();

    const samples = rendered.getChannelData(0);
    const bytesPerSample = 2;
    const dataLength = samples.length * bytesPerSample;
    const wavBuffer = new ArrayBuffer(44 + dataLength);
    const view = new DataView(wavBuffer);

    const writeStr = (offset: number, str: string) => {
      for (let i = 0; i < str.length; i++) {
        view.setUint8(offset + i, str.charCodeAt(i));
      }
    };

    writeStr(0, 'RIFF');
    view.setUint32(4, 36 + dataLength, true);
    writeStr(8, 'WAVE');
    writeStr(12, 'fmt ');
    view.setUint32(16, 16, true); // PCM chunk size
    view.setUint16(20, 1, true); // PCM format
    view.setUint16(22, numChannels, true);
    view.setUint32(24, targetSampleRate, true);
    view.setUint32(28, targetSampleRate * numChannels * bytesPerSample, true);
    view.setUint16(32, numChannels * bytesPerSample, true);
    view.setUint16(34, 16, true); // bits per sample
    writeStr(36, 'data');
    view.setUint32(40, dataLength, true);

    let offset = 44;
    for (let i = 0; i < samples.length; i++) {
      const clamped = Math.max(-1, Math.min(1, samples[i]));
      view.setInt16(
        offset,
        clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff,
        true,
      );
      offset += 2;
    }

    return new Blob([wavBuffer], { type: 'audio/wav' });
  } finally {
    await ctx.close().catch(() => {
      /* ignore */
    });
  }
}

export async function finalizeRecordedAudio(
  rawBlob: Blob,
  recordedMime: string,
): Promise<RecordedAudioResult> {
  if (recordedMime.toLowerCase().startsWith('audio/mp4')) {
    return {
      blob: new Blob([rawBlob], { type: 'audio/mp4' }),
      mimeType: 'audio/mp4',
      extension: 'm4a',
    };
  }
  const wavBlob = await convertAudioBlobToWav(rawBlob);
  return {
    blob: wavBlob,
    mimeType: 'audio/wav',
    extension: 'wav',
  };
}
