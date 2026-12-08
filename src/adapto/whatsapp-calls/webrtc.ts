'use client';

/**
 * Motor WebRTC do navegador compatível com o contrato do AstraCalls v1.1.8:
 * - Áudio bidirecional via RTCPeerConnection (single offer/answer, sem STUN/TURN)
 *   proxied 100% pelo backend `/api/adapto/calls/{id}/webrtc` (zero chaves no browser).
 * - Vídeo 1:1 opcional sobre o DataChannel `h264` (Annex-B + WebCodecs),
 *   espelhando exatamente `client/dist/widget.js` do AstraCalls v1.1.8.
 */

const VIDEO_CONFIG = {
  LABEL: 'h264',
  CODEC: 'avc1.42E01F',
  W: 160,
  H: 120,
  FPS: 15,
  BITRATE: 50_000,
  KF: 15,
} as const;

export interface WebRtcCallController {
  setMuted: (muted: boolean) => void;
  startCamera: () => Promise<MediaStream | null>;
  stopCamera: () => void;
  getRemoteVideoStream: () => MediaStream | null;
  close: () => void;
}

export function isVideoWebCodecsSupported(): boolean {
  return (
    typeof window !== 'undefined' &&
    'VideoEncoder' in window &&
    'VideoDecoder' in window &&
    'MediaStreamTrackProcessor' in window &&
    'MediaStreamTrackGenerator' in window
  );
}

function isAnnexBKeyframe(bytes: Uint8Array): boolean {
  for (let i = 0; i + 4 < bytes.length; i++) {
    if (bytes[i] !== 0 || bytes[i + 1] !== 0) continue;
    let sc = 0;
    if (bytes[i + 2] === 1) sc = 3;
    else if (bytes[i + 2] === 0 && bytes[i + 3] === 1) sc = 4;
    if (sc === 0) continue;
    const nalType = bytes[i + sc] & 0x1f;
    if (nalType === 5 || nalType === 7) return true;
    i += sc;
  }
  return false;
}

interface VideoSenderHandle {
  close: () => void;
}

interface VideoReceiverHandle {
  stream: MediaStream;
  decode: (data: ArrayBuffer) => void;
  close: () => void;
}

function createVideoSender(track: MediaStreamTrack, send: (buf: ArrayBuffer) => void): VideoSenderHandle {
  let frameCount = 0;
  let closed = false;

  const encoder = new VideoEncoder({
    output: (chunk) => {
      const buf = new Uint8Array(chunk.byteLength);
      chunk.copyTo(buf);
      send(buf.buffer);
    },
    error: (err) => console.warn('[whatsapp-calls] video encoder error:', err),
  });

  encoder.configure({
    codec: VIDEO_CONFIG.CODEC,
    width: VIDEO_CONFIG.W,
    height: VIDEO_CONFIG.H,
    bitrate: VIDEO_CONFIG.BITRATE,
    framerate: VIDEO_CONFIG.FPS,
    latencyMode: 'realtime',
    avc: { format: 'annexb' },
  } as VideoEncoderConfig);

  const ProcessorCtor = (window as unknown as {
    MediaStreamTrackProcessor: new (init: { track: MediaStreamTrack }) => {
      readable: ReadableStream<VideoFrame>;
    };
  }).MediaStreamTrackProcessor;

  const reader = new ProcessorCtor({ track }).readable.getReader();

  function pump() {
    reader
      .read()
      .then((res) => {
        if (closed) return;
        const frame = res.value;
        if (res.done || !frame) return;
        if (encoder.encodeQueueSize < 2) {
          encoder.encode(frame, { keyFrame: frameCount % VIDEO_CONFIG.KF === 0 });
          frameCount++;
        }
        frame.close();
        pump();
      })
      .catch(() => {});
  }
  pump();

  return {
    close: () => {
      closed = true;
      try {
        void reader.cancel();
      } catch {
        // ignora
      }
      try {
        encoder.close();
      } catch {
        // ignora
      }
    },
  };
}

function createVideoReceiver(): VideoReceiverHandle {
  const GeneratorCtor = (window as unknown as {
    MediaStreamTrackGenerator: new (init: { kind: 'video' }) => MediaStreamTrack & {
      writable: WritableStream<VideoFrame>;
    };
  }).MediaStreamTrackGenerator;

  const generator = new GeneratorCtor({ kind: 'video' });
  const writer = generator.writable.getWriter();
  const stream = new MediaStream([generator]);
  let ts = 0;
  let started = false;
  let writing = false;
  let closed = false;
  let decoder: VideoDecoder | null = null;

  function newDecoder(): VideoDecoder {
    const dec = new VideoDecoder({
      output: (frame) => {
        if (writing || closed) {
          frame.close();
          return;
        }
        writing = true;
        writer
          .write(frame)
          .catch(() => frame.close())
          .finally(() => {
            writing = false;
          });
      },
      error: (err) => {
        console.warn('[whatsapp-calls] video decoder error:', err);
        recover();
      },
    });
    dec.configure({ codec: VIDEO_CONFIG.CODEC, optimizeForLatency: true });
    return dec;
  }

  function recover() {
    if (closed) return;
    try {
      decoder?.close();
    } catch {
      // ignora
    }
    decoder = newDecoder();
    started = false;
  }

  decoder = newDecoder();

  return {
    stream,
    decode: (data: ArrayBuffer) => {
      if (closed || !decoder) return;
      const bytes = new Uint8Array(data);
      const key = isAnnexBKeyframe(bytes);
      if (!started && !key) return;
      started = true;
      const chunk = new EncodedVideoChunk({
        type: key ? 'key' : 'delta',
        timestamp: ts,
        data: bytes,
      });
      ts += 1_000_000 / VIDEO_CONFIG.FPS;
      try {
        decoder.decode(chunk);
      } catch {
        recover();
      }
    },
    close: () => {
      closed = true;
      try {
        decoder?.close();
      } catch {
        // ignora
      }
      try {
        void writer.close();
      } catch {
        // ignora
      }
    },
  };
}

function waitForIceComplete(pc: RTCPeerConnection, timeoutMs = 3500): Promise<void> {
  if (pc.iceGatheringState === 'complete') return Promise.resolve();
  return new Promise((resolve) => {
    let settled = false;
    const done = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      pc.removeEventListener('icegatheringstatechange', onChange);
      resolve();
    };
    const onChange = () => {
      if (pc.iceGatheringState === 'complete') done();
    };
    const timer = setTimeout(done, timeoutMs);
    pc.addEventListener('icegatheringstatechange', onChange);
  });
}

export async function openAstraWebRtcSession(options: {
  callId: string;
  startMuted?: boolean;
  remoteAudioEl: HTMLAudioElement | null;
  onRemoteVideoStream?: (stream: MediaStream | null) => void;
  onConnectionStateChange?: (state: RTCPeerConnectionState) => void;
  reloadSafe?: boolean;
}): Promise<WebRtcCallController> {
  if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
    throw new Error('Microfone indisponível neste navegador (verifique HTTPS e permissões).');
  }

  const mic = await navigator.mediaDevices.getUserMedia({
    audio: {
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: true,
    },
  });

  const pc = new RTCPeerConnection({ iceServers: [] });
  let camStream: MediaStream | null = null;
  let videoSender: VideoSenderHandle | null = null;
  let videoReceiver: VideoReceiverHandle | null = null;
  let videoChannel: RTCDataChannel | null = null;
  let pendingTrack: MediaStreamTrack | null = null;
  let channelOpen = false;
  let closed = false;

  const cleanup = () => {
    if (closed) return;
    closed = true;
    try {
      videoSender?.close();
    } catch {
      // ignora
    }
    videoSender = null;
    try {
      videoReceiver?.close();
    } catch {
      // ignora
    }
    videoReceiver = null;
    try {
      camStream?.getTracks().forEach((t) => t.stop());
    } catch {
      // ignora
    }
    camStream = null;
    try {
      mic.getTracks().forEach((t) => t.stop());
    } catch {
      // ignora
    }
    try {
      videoChannel?.close();
    } catch {
      // ignora
    }
    try {
      pc.close();
    } catch {
      // ignora
    }
    if (options.remoteAudioEl) {
      options.remoteAudioEl.srcObject = null;
    }
    options.onRemoteVideoStream?.(null);
  };

  try {
    mic.getAudioTracks().forEach((track) => {
      track.enabled = !options.startMuted;
      pc.addTrack(track, mic);
    });
    pc.addTransceiver('audio', { direction: 'recvonly' });

    pc.ontrack = (event) => {
      if (options.remoteAudioEl && event.streams[0]) {
        options.remoteAudioEl.srcObject = event.streams[0];
        void options.remoteAudioEl.play().catch(() => {});
      }
    };

    pc.onconnectionstatechange = () => {
      options.onConnectionStateChange?.(pc.connectionState);
    };

    // Canal H.264 sempre negociado quando o navegador suporta WebCodecs (permite
    // upgrade para vídeo no meio da chamada sem renegociar SDP).
    if (isVideoWebCodecsSupported()) {
      try {
        videoReceiver = createVideoReceiver();
        options.onRemoteVideoStream?.(videoReceiver.stream);
        videoChannel = pc.createDataChannel(VIDEO_CONFIG.LABEL, {
          ordered: false,
          maxRetransmits: 0,
        });
        videoChannel.binaryType = 'arraybuffer';
        videoChannel.onmessage = (ev) => {
          if (ev.data instanceof ArrayBuffer) {
            videoReceiver?.decode(ev.data);
          }
        };
        videoChannel.onopen = () => {
          channelOpen = true;
          if (pendingTrack && videoChannel) {
            const ch = videoChannel;
            videoSender = createVideoSender(pendingTrack, (au) => {
              if (ch.readyState === 'open') ch.send(au);
            });
            pendingTrack = null;
          }
        };
      } catch (err) {
        console.warn('[whatsapp-calls] h264 DataChannel indisponível; seguindo em áudio:', err);
      }
    }

    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    await waitForIceComplete(pc);

    const localSdp = pc.localDescription?.sdp;
    if (!localSdp) {
      throw new Error('Não foi possível gerar a oferta WebRTC local.');
    }

    const res = await fetch(`/api/adapto/calls/${encodeURIComponent(options.callId)}/webrtc`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        sdp_offer: localSdp,
        reloadSafe: options.reloadSafe ?? true,
        graceSeconds: 60,
      }),
    });
    const data = (await res.json().catch(() => ({}))) as { sdp_answer?: string; error?: string };
    if (!res.ok || !data.sdp_answer) {
      throw new Error(data.error || 'Falha ao negociar áudio WebRTC com o servidor.');
    }

    await pc.setRemoteDescription({ type: 'answer', sdp: data.sdp_answer });
  } catch (err) {
    cleanup();
    throw err;
  }

  return {
    setMuted: (muted: boolean) => {
      mic.getAudioTracks().forEach((track) => {
        track.enabled = !muted;
      });
    },
    startCamera: async () => {
      if (closed) return null;
      if (!isVideoWebCodecsSupported() || !videoChannel) {
        throw new Error('Vídeo não suportado neste navegador (requer Chrome/Edge com WebCodecs).');
      }
      if (camStream) return camStream;
      const stream = await navigator.mediaDevices.getUserMedia({
        video: {
          width: { ideal: VIDEO_CONFIG.W },
          height: { ideal: VIDEO_CONFIG.H },
          frameRate: { ideal: VIDEO_CONFIG.FPS },
        },
      });
      const track = stream.getVideoTracks()[0];
      if (!track || closed) {
        stream.getTracks().forEach((t) => t.stop());
        return null;
      }
      if (channelOpen && videoChannel.readyState === 'open') {
        const ch = videoChannel;
        videoSender?.close();
        try {
          videoSender = createVideoSender(track, (au) => {
            if (ch.readyState === 'open') ch.send(au);
          });
        } catch (error) {
          stream.getTracks().forEach((mediaTrack) => mediaTrack.stop());
          throw error;
        }
      } else {
        pendingTrack = track;
      }
      camStream = stream;
      return stream;
    },
    stopCamera: () => {
      pendingTrack = null;
      try {
        videoSender?.close();
      } catch {
        // ignora
      }
      videoSender = null;
      try {
        camStream?.getTracks().forEach((t) => t.stop());
      } catch {
        // ignora
      }
      camStream = null;
    },
    getRemoteVideoStream: () => videoReceiver?.stream ?? null,
    close: cleanup,
  };
}
