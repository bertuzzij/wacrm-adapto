'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import {
  AlertCircle,
  ArrowLeft,
  Clock,
  ExternalLink,
  Image as ImageIcon,
  ListFilter,
  Loader2,
  MessageSquare,
  Mic,
  RefreshCw,
  Search,
  Send,
  Trash2,
  UserPlus,
  X,
} from 'lucide-react';
import { format, formatDistanceToNow } from 'date-fns';
import { ptBR } from 'date-fns/locale';
import { toast } from 'sonner';
import { createClient } from '@/lib/supabase/client';
import { useAuth } from '@/hooks/use-auth';
import { cn } from '@/lib/utils';
import { computeInstagramWindow } from '@/adapto/channels/rules';
import { EmojiButton } from '@/adapto/emoji-picker/picker';
import { insertEmojiAtSelection } from '@/adapto/emoji-picker/insert-emoji';
import {
  finalizeRecordedAudio,
  pickPreferredAudioMime,
} from '@/adapto/instagram/audio-recorder';
import type {
  InstagramConversation,
  InstagramConversationStatus,
  InstagramMessage,
} from '@/adapto/channels/types';
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Textarea } from '@/components/ui/textarea';
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from '@/components/ui/tooltip';

interface InstagramDmsViewProps {
  conversations: InstagramConversation[];
  loading: boolean;
  canWrite: boolean;
  activeId: string | null;
  onSelectConversation: (conv: InstagramConversation | null) => void;
  onConversationUpdated: (conv: InstagramConversation) => void;
  onLinkContact: (conv: InstagramConversation) => void;
}

type DmStatusFilter = 'all' | 'unread' | 'open' | 'pending' | 'closed';

const DM_FILTER_OPTIONS: { value: DmStatusFilter; label: string }[] = [
  { value: 'all', label: 'Todas' },
  { value: 'unread', label: 'Não lidas' },
  { value: 'open', label: 'Abertas' },
  { value: 'pending', label: 'Pendentes' },
  { value: 'closed', label: 'Fechadas' },
];

const STATUS_LABELS: Record<InstagramConversationStatus, string> = {
  open: 'Aberta',
  pending: 'Pendente',
  closed: 'Fechada',
};

export function InstagramDmsView({
  conversations,
  loading,
  canWrite,
  activeId,
  onSelectConversation,
  onConversationUpdated,
  onLinkContact,
}: InstagramDmsViewProps) {
  const { accountId } = useAuth();
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<
    'all' | 'unread' | 'open' | 'pending' | 'closed'
  >('all');
  const [messages, setMessages] = useState<InstagramMessage[]>([]);
  const [messagesLoading, setMessagesLoading] = useState(false);
  const [refreshingThread, setRefreshingThread] = useState(false);
  const [draft, setDraft] = useState('');
  const [pendingImageUrl, setPendingImageUrl] = useState<string | null>(null);
  const [uploadingImage, setUploadingImage] = useState(false);
  const [sending, setSending] = useState(false);
  const [isRecording, setIsRecording] = useState(false);
  const [recordingSeconds, setRecordingSeconds] = useState(0);
  const [sendingAudio, setSendingAudio] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const bottomRef = useRef<HTMLDivElement | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const audioChunksRef = useRef<Blob[]>([]);
  const recordingTimerRef = useRef<number | null>(null);
  const cancelRecordingRef = useRef(false);

  const activeConversation = useMemo(
    () => conversations.find((c) => c.id === activeId) ?? null,
    [conversations, activeId],
  );

  const filteredConversations = useMemo(() => {
    const q = search.trim().toLowerCase();
    return conversations.filter((c) => {
      if (filter === 'unread' && c.unread_count <= 0) return false;
      if (
        (filter === 'open' || filter === 'pending' || filter === 'closed') &&
        c.status !== filter
      ) {
        return false;
      }
      if (!q) return true;
      const hay = [
        c.participant_name,
        c.participant_username,
        c.last_message_text,
        c.contact?.name,
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      return hay.includes(q);
    });
  }, [conversations, filter, search]);

  const loadThread = async (conversationId: string, syncRemote = false) => {
    if (syncRemote) {
      setRefreshingThread(true);
    } else {
      setMessagesLoading(true);
    }

    try {
      if (syncRemote) {
        await fetch('/api/adapto/instagram/sync', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ conversationId }),
        });
      }

      const res = await fetch(
        `/api/adapto/instagram/conversations/${conversationId}`,
        { cache: 'no-store' },
      );
      if (!res.ok) throw new Error('Falha ao carregar mensagens.');
      const data = (await res.json()) as {
        conversation: InstagramConversation;
        messages: InstagramMessage[];
      };
      setMessages(data.messages ?? []);
      if (data.conversation) {
        onConversationUpdated(data.conversation);
      }
    } catch (err) {
      toast.error(
        err instanceof Error ? err.message : 'Erro ao carregar mensagens.',
      );
    } finally {
      setMessagesLoading(false);
      setRefreshingThread(false);
    }
  };

  // Carrega mensagens e zera não-lidas ao trocar de conversa
  useEffect(() => {
    if (!activeId) {
      setMessages([]);
      return;
    }
    void loadThread(activeId, false);

    if (canWrite && activeConversation && activeConversation.unread_count > 0) {
      void fetch(`/api/adapto/instagram/conversations/${activeId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ markRead: true }),
      })
        .then((r) => (r.ok ? r.json() : null))
        .then((data) => {
          if (data?.conversation) onConversationUpdated(data.conversation);
        })
        .catch(() => {
          /* best-effort */
        });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeId]);

  // Realtime para novas mensagens na conversa aberta
  useEffect(() => {
    if (!activeId || !accountId) return;
    const supabase = createClient();
    const channel = supabase
      .channel(`adapto-ig-thread-${activeId}`)
      .on(
        'postgres_changes',
        {
          event: 'INSERT',
          schema: 'public',
          table: 'adapto_instagram_messages',
          filter: `conversation_id=eq.${activeId}`,
        },
        (payload) => {
          const incoming = payload.new as InstagramMessage;
          setMessages((prev) =>
            prev.some((m) => m.id === incoming.id) ? prev : [...prev, incoming],
          );
        },
      )
      .subscribe();

    return () => {
      void supabase.removeChannel(channel);
    };
  }, [activeId, accountId]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages.length, activeId]);

  const windowState = useMemo(
    () => computeInstagramWindow(activeConversation?.last_inbound_at),
    [activeConversation?.last_inbound_at],
  );

  const handleStatusChange = async (nextStatus: InstagramConversationStatus) => {
    if (!activeConversation) return;
    try {
      const res = await fetch(
        `/api/adapto/instagram/conversations/${activeConversation.id}`,
        {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ status: nextStatus }),
        },
      );
      const data = (await res.json()) as {
        conversation?: InstagramConversation;
        error?: string;
      };
      if (!res.ok || !data.conversation) {
        throw new Error(data.error || 'Erro ao atualizar status.');
      }
      onConversationUpdated(data.conversation);
    } catch (err) {
      toast.error(
        err instanceof Error ? err.message : 'Erro ao atualizar status.',
      );
    }
  };

  const handleImageSelect = async (
    event: React.ChangeEvent<HTMLInputElement>,
  ) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file || !accountId) return;

    if (!file.type.startsWith('image/')) {
      toast.error('Selecione um arquivo de imagem (JPG, PNG ou WebP).');
      return;
    }
    if (file.size > 8 * 1024 * 1024) {
      toast.error('A imagem deve ter no máximo 8 MB.');
      return;
    }

    setUploadingImage(true);
    try {
      const supabase = createClient();
      const ext = file.name.split('.').pop()?.toLowerCase() || 'jpg';
      const path = `${accountId}/instagram/${Date.now()}-${Math.random()
        .toString(36)
        .slice(2, 8)}.${ext}`;

      const { error: uploadErr } = await supabase.storage
        .from('chat-media')
        .upload(path, file, { contentType: file.type, upsert: false });

      if (uploadErr) {
        throw new Error(uploadErr.message);
      }

      const { data: pub } = supabase.storage
        .from('chat-media')
        .getPublicUrl(path);

      if (!pub?.publicUrl) {
        throw new Error('Não foi possível obter URL pública da imagem.');
      }
      setPendingImageUrl(pub.publicUrl);
    } catch (err) {
      toast.error(
        err instanceof Error
          ? `Erro no upload: ${err.message}`
          : 'Erro ao enviar imagem.',
      );
    } finally {
      setUploadingImage(false);
    }
  };

  const cleanupRecorder = () => {
    if (recordingTimerRef.current) {
      window.clearInterval(recordingTimerRef.current);
      recordingTimerRef.current = null;
    }
    mediaStreamRef.current?.getTracks().forEach((t) => t.stop());
    mediaStreamRef.current = null;
    mediaRecorderRef.current = null;
    audioChunksRef.current = [];
    setIsRecording(false);
    setRecordingSeconds(0);
  };

  useEffect(() => {
    return () => {
      cancelRecordingRef.current = true;
      if (
        mediaRecorderRef.current &&
        mediaRecorderRef.current.state !== 'inactive'
      ) {
        mediaRecorderRef.current.stop();
      }
      if (recordingTimerRef.current) {
        window.clearInterval(recordingTimerRef.current);
      }
      mediaStreamRef.current?.getTracks().forEach((t) => t.stop());
    };
  }, []);

  const handleStartRecording = async () => {
    if (!activeConversation || !accountId || isRecording || sendingAudio) return;
    if (
      typeof navigator === 'undefined' ||
      !navigator.mediaDevices?.getUserMedia ||
      typeof MediaRecorder === 'undefined'
    ) {
      toast.error('Seu navegador não suporta gravação de áudio.');
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const preferredMime = pickPreferredAudioMime();
      const recorder = preferredMime
        ? new MediaRecorder(stream, { mimeType: preferredMime })
        : new MediaRecorder(stream);

      mediaStreamRef.current = stream;
      mediaRecorderRef.current = recorder;
      audioChunksRef.current = [];
      cancelRecordingRef.current = false;

      recorder.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) {
          audioChunksRef.current.push(ev.data);
        }
      };

      recorder.onstop = async () => {
        const shouldCancel = cancelRecordingRef.current;
        const rawMime = recorder.mimeType || preferredMime || 'audio/webm';
        const chunks = [...audioChunksRef.current];
        const targetConversationId = activeConversation.id;
        cleanupRecorder();

        if (shouldCancel || chunks.length === 0) return;

        setSendingAudio(true);
        try {
          const rawBlob = new Blob(chunks, { type: rawMime });
          const finalized = await finalizeRecordedAudio(rawBlob, rawMime);

          if (finalized.blob.size > 24 * 1024 * 1024) {
            throw new Error('O áudio excede o limite de 25 MB do Instagram.');
          }

          const supabase = createClient();
          const path = `${accountId}/instagram/audio-${Date.now()}-${Math.random()
            .toString(36)
            .slice(2, 8)}.${finalized.extension}`;

          const { error: uploadErr } = await supabase.storage
            .from('chat-media')
            .upload(path, finalized.blob, {
              contentType: finalized.mimeType,
              upsert: false,
            });

          if (uploadErr) {
            throw new Error(uploadErr.message);
          }

          const { data: pub } = supabase.storage
            .from('chat-media')
            .getPublicUrl(path);

          if (!pub?.publicUrl) {
            throw new Error('Não foi possível obter URL pública do áudio.');
          }

          const res = await fetch('/api/adapto/instagram/send', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              conversationId: targetConversationId,
              contentType: 'audio',
              mediaUrl: pub.publicUrl,
              mediaType: finalized.mimeType,
            }),
          });

          const data = (await res.json()) as {
            message?: InstagramMessage;
            error?: string;
          };
          if (!res.ok || !data.message) {
            throw new Error(data.error || 'Erro ao enviar áudio no Instagram.');
          }

          setMessages((prev) =>
            prev.some((m) => m.id === data.message!.id)
              ? prev
              : [...prev, data.message!],
          );
        } catch (err) {
          toast.error(
            err instanceof Error ? err.message : 'Erro ao enviar áudio.',
          );
        } finally {
          setSendingAudio(false);
        }
      };

      recorder.start(250);
      setIsRecording(true);
      setRecordingSeconds(0);
      recordingTimerRef.current = window.setInterval(() => {
        setRecordingSeconds((s) => s + 1);
      }, 1_000);
    } catch (err) {
      cleanupRecorder();
      toast.error(
        err instanceof Error
          ? `Microfone indisponível: ${err.message}`
          : 'Não foi possível acessar o microfone.',
      );
    }
  };

  const handleStopAndSendRecording = () => {
    cancelRecordingRef.current = false;
    if (
      mediaRecorderRef.current &&
      mediaRecorderRef.current.state !== 'inactive'
    ) {
      mediaRecorderRef.current.stop();
    }
  };

  const handleCancelRecording = () => {
    cancelRecordingRef.current = true;
    if (
      mediaRecorderRef.current &&
      mediaRecorderRef.current.state !== 'inactive'
    ) {
      mediaRecorderRef.current.stop();
    } else {
      cleanupRecorder();
    }
  };

  const formatTimer = (sec: number) => {
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    return `${m}:${String(s).padStart(2, '0')}`;
  };

  const handlePickEmoji = (emoji: string) => {
    const el = textareaRef.current;
    const start = el?.selectionStart ?? draft.length;
    const end = el?.selectionEnd ?? draft.length;
    const { text: nextText, caret } = insertEmojiAtSelection(
      draft,
      emoji,
      start,
      end,
    );
    setDraft(nextText);
    requestAnimationFrame(() => {
      if (!el) return;
      el.focus();
      el.setSelectionRange(caret, caret);
    });
  };

  const handleSend = async () => {
    if (!activeConversation || sending) return;
    const text = draft.trim();
    if (!text && !pendingImageUrl) return;

    setSending(true);
    try {
      // Se há imagem anexada, envia primeiro a imagem e depois o texto (se houver)
      if (pendingImageUrl) {
        const imgRes = await fetch('/api/adapto/instagram/send', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            conversationId: activeConversation.id,
            contentType: 'image',
            mediaUrl: pendingImageUrl,
          }),
        });
        const imgData = (await imgRes.json()) as {
          message?: InstagramMessage;
          error?: string;
        };
        if (!imgRes.ok || !imgData.message) {
          throw new Error(imgData.error || 'Erro ao enviar imagem.');
        }
        setMessages((prev) =>
          prev.some((m) => m.id === imgData.message!.id)
            ? prev
            : [...prev, imgData.message!],
        );
        setPendingImageUrl(null);
      }

      if (text) {
        const res = await fetch('/api/adapto/instagram/send', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            conversationId: activeConversation.id,
            contentType: 'text',
            text,
          }),
        });
        const data = (await res.json()) as {
          message?: InstagramMessage;
          error?: string;
        };
        if (!res.ok || !data.message) {
          throw new Error(data.error || 'Erro ao enviar mensagem.');
        }
        setMessages((prev) =>
          prev.some((m) => m.id === data.message!.id)
            ? prev
            : [...prev, data.message!],
        );
        setDraft('');
      }
    } catch (err) {
      toast.error(
        err instanceof Error ? err.message : 'Erro ao enviar mensagem.',
      );
    } finally {
      setSending(false);
    }
  };

  const displayNameFor = (conv: InstagramConversation) =>
    conv.contact?.name ||
    conv.participant_name ||
    (conv.participant_username
      ? `@${conv.participant_username}`
      : 'Usuário Instagram');

  return (
    <div className="grid min-h-0 min-w-0 flex-1 grid-cols-1 overflow-hidden lg:grid-cols-[300px_minmax(0,1fr)]">
      {/* Lista de conversas */}
      <div
        className={cn(
          'flex min-h-0 min-w-0 flex-col border-r border-border bg-card/40',
          activeConversation ? 'hidden lg:flex' : 'flex',
        )}
      >
        <div className="space-y-2 border-b border-border p-3">
          <div className="relative">
            <Search className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Buscar por @usuário ou mensagem…"
              className={cn(
                'border-border bg-muted pl-9 text-sm text-foreground placeholder-muted-foreground focus:border-primary/50',
                search && 'pr-8',
              )}
            />
            {search ? (
              <button
                type="button"
                onClick={() => setSearch('')}
                aria-label="Limpar busca"
                className="absolute top-1/2 right-2 -translate-y-1/2 rounded-sm p-0.5 text-muted-foreground transition-colors hover:text-foreground"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            ) : null}
          </div>

          <TooltipProvider delay={300}>
            <Select
              value={filter}
              onValueChange={(value) => {
                if (value) setFilter(value as DmStatusFilter);
              }}
            >
              <Tooltip>
                <TooltipTrigger
                  render={
                    <SelectTrigger
                      size="sm"
                      aria-label="Status"
                      className={cn(
                        'w-full min-w-0 text-xs',
                        filter !== 'all' && 'border-primary/40 text-foreground',
                      )}
                    />
                  }
                >
                  <span className="flex min-w-0 items-center gap-1.5 truncate">
                    <ListFilter
                      className={cn(
                        'size-3.5 shrink-0',
                        filter !== 'all'
                          ? 'text-primary'
                          : 'text-muted-foreground',
                      )}
                    />
                    <span className="shrink-0 text-muted-foreground">
                      Status:
                    </span>
                    <SelectValue className="truncate font-medium">
                      {DM_FILTER_OPTIONS.find((o) => o.value === filter)
                        ?.label ?? 'Todas'}
                    </SelectValue>
                  </span>
                </TooltipTrigger>
                <TooltipContent>Filtrar conversas por status</TooltipContent>
              </Tooltip>
              <SelectContent align="start" alignItemWithTrigger={false}>
                <SelectGroup>
                  <SelectLabel>Status</SelectLabel>
                  {DM_FILTER_OPTIONS.map((opt) => (
                    <SelectItem key={opt.value} value={opt.value}>
                      {opt.label}
                    </SelectItem>
                  ))}
                </SelectGroup>
              </SelectContent>
            </Select>
          </TooltipProvider>
        </div>

        <ScrollArea className="flex-1">
          {loading && conversations.length === 0 ? (
            <div className="flex items-center justify-center py-12 text-xs text-muted-foreground">
              <Loader2 className="mr-2 h-4 w-4 animate-spin" />
              Carregando conversas…
            </div>
          ) : filteredConversations.length === 0 ? (
            <div className="p-6 text-center text-xs text-muted-foreground">
              Nenhuma conversa encontrada. Clique em <strong>Sincronizar</strong>{' '}
              para buscar suas DMs do Instagram.
            </div>
          ) : (
            <div className="divide-y divide-border">
              {filteredConversations.map((conv) => {
                const isSelected = conv.id === activeId;
                const name = displayNameFor(conv);
                return (
                  <button
                    key={conv.id}
                    type="button"
                    onClick={() => onSelectConversation(conv)}
                    className={cn(
                      'flex w-full items-start gap-3 px-3.5 py-3 text-left transition-colors hover:bg-muted/50',
                      isSelected && 'bg-primary/10',
                    )}
                  >
                    <Avatar className="mt-0.5 size-9 shrink-0">
                      {conv.participant_avatar_url ? (
                        <AvatarImage src={conv.participant_avatar_url} alt={name} />
                      ) : null}
                      <AvatarFallback className="bg-pink-500/15 text-xs font-semibold text-pink-500">
                        {name.replace(/^@/, '').charAt(0).toUpperCase() || 'I'}
                      </AvatarFallback>
                    </Avatar>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center justify-between gap-2">
                        <span className="truncate text-sm font-medium text-foreground">
                          {name}
                        </span>
                        {conv.last_message_at ? (
                          <span className="shrink-0 text-[10px] text-muted-foreground">
                            {formatDistanceToNow(
                              new Date(conv.last_message_at),
                              { locale: ptBR },
                            )}
                          </span>
                        ) : null}
                      </div>
                      {conv.participant_username &&
                      name !== `@${conv.participant_username}` ? (
                        <p className="truncate text-[11px] text-muted-foreground">
                          @{conv.participant_username}
                        </p>
                      ) : null}
                      <div className="mt-1 flex items-center justify-between gap-2">
                        <p className="truncate text-xs text-muted-foreground">
                          {conv.last_message_text || 'Sem mensagens'}
                        </p>
                        {conv.unread_count > 0 ? (
                          <span className="flex h-5 min-w-5 shrink-0 items-center justify-center rounded-full bg-primary px-1.5 text-[10px] font-semibold text-primary-foreground">
                            {conv.unread_count > 99 ? '99+' : conv.unread_count}
                          </span>
                        ) : null}
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </ScrollArea>
      </div>

      {/* Thread ativa */}
      <div
        className={cn(
          'flex min-h-0 min-w-0 flex-col overflow-hidden bg-background',
          activeConversation ? 'flex' : 'hidden lg:flex',
        )}
      >
        {!activeConversation ? (
          <div className="flex flex-1 flex-col items-center justify-center p-8 text-center text-muted-foreground">
            <MessageSquare className="mb-3 h-10 w-10 opacity-30" />
            <p className="text-sm font-medium text-foreground">
              Selecione uma conversa de DM
            </p>
            <p className="mt-1 max-w-xs text-xs">
              Escolha uma conversa à esquerda para visualizar o histórico e
              responder diretamente pelo Instagram.
            </p>
          </div>
        ) : (
          <>
            {/* Header da thread */}
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-3">
              <div className="flex min-w-0 items-center gap-2.5">
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  className="lg:hidden"
                  onClick={() => onSelectConversation(null)}
                >
                  <ArrowLeft className="h-4 w-4" />
                </Button>
                <Avatar className="size-9 shrink-0">
                  {activeConversation.participant_avatar_url ? (
                    <AvatarImage
                      src={activeConversation.participant_avatar_url}
                      alt={displayNameFor(activeConversation)}
                    />
                  ) : null}
                  <AvatarFallback className="bg-pink-500/15 text-xs font-semibold text-pink-500">
                    {displayNameFor(activeConversation)
                      .replace(/^@/, '')
                      .charAt(0)
                      .toUpperCase() || 'I'}
                  </AvatarFallback>
                </Avatar>
                <div className="min-w-0">
                  <p className="truncate text-sm font-semibold text-foreground">
                    {displayNameFor(activeConversation)}
                  </p>
                  <div className="flex items-center gap-2 text-xs text-muted-foreground">
                    {activeConversation.participant_username ? (
                      <a
                        href={`https://instagram.com/${activeConversation.participant_username}`}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1 hover:text-foreground hover:underline"
                      >
                        @{activeConversation.participant_username}
                        <ExternalLink className="h-3 w-3" />
                      </a>
                    ) : null}
                    {activeConversation.contact ? (
                      <Link
                        href="/contacts"
                        className="text-primary hover:underline"
                      >
                        · Lead vinculado
                      </Link>
                    ) : null}
                  </div>
                </div>
              </div>

              <div className="flex items-center gap-2">
                {canWrite && !activeConversation.contact ? (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => onLinkContact(activeConversation)}
                    className="gap-1.5"
                  >
                    <UserPlus className="h-3.5 w-3.5" />
                    <span className="hidden sm:inline">Vincular contato</span>
                  </Button>
                ) : null}

                {canWrite ? (
                  <Select
                    value={activeConversation.status}
                    onValueChange={(val) => {
                      if (val === 'open' || val === 'pending' || val === 'closed') {
                        void handleStatusChange(val);
                      }
                    }}
                  >
                    <SelectTrigger className="h-8 w-[122px] text-xs">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="open">{STATUS_LABELS.open}</SelectItem>
                      <SelectItem value="pending">
                        {STATUS_LABELS.pending}
                      </SelectItem>
                      <SelectItem value="closed">
                        {STATUS_LABELS.closed}
                      </SelectItem>
                    </SelectContent>
                  </Select>
                ) : (
                  <Badge variant="outline">
                    {STATUS_LABELS[activeConversation.status]}
                  </Badge>
                )}

                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  onClick={() => void loadThread(activeConversation.id, true)}
                  disabled={refreshingThread}
                  title="Atualizar mensagens desta conversa"
                >
                  <RefreshCw
                    className={cn(
                      'h-4 w-4',
                      refreshingThread && 'animate-spin',
                    )}
                  />
                </Button>
              </div>
            </div>

            {/* Banner da janela de 24h da Meta */}
            {windowState.status === 'expired' ? (
              <div className="flex items-center gap-2 border-b border-destructive/30 bg-destructive/10 px-4 py-2 text-xs text-destructive">
                <AlertCircle className="h-4 w-4 shrink-0" />
                Janela de 24 horas da Meta encerrada para esta conversa. O envio
                será liberado assim que o cliente enviar uma nova mensagem.
              </div>
            ) : windowState.status === 'closing_soon' ? (
              <div className="flex items-center gap-2 border-b border-amber-500/30 bg-amber-500/10 px-4 py-2 text-xs text-amber-600 dark:text-amber-400">
                <Clock className="h-4 w-4 shrink-0" />
                Janela de resposta de 24h encerrando em breve (
                {Math.max(1, Math.round((windowState.remainingMs ?? 0) / 60_000))}{' '}
                min restantes).
              </div>
            ) : null}

            {/* Lista de mensagens */}
            <ScrollArea className="flex-1 px-4 py-4">
              {messagesLoading ? (
                <div className="flex items-center justify-center py-12 text-xs text-muted-foreground">
                  <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                  Carregando histórico…
                </div>
              ) : messages.length === 0 ? (
                <div className="py-12 text-center text-xs text-muted-foreground">
                  Nenhuma mensagem carregada nesta conversa ainda.
                </div>
              ) : (
                <div className="mx-auto flex max-w-3xl flex-col gap-2.5">
                  {messages.map((msg) => {
                    const isAgent = msg.sender_type === 'agent';
                    return (
                      <div
                        key={msg.id}
                        className={cn(
                          'flex flex-col',
                          isAgent ? 'items-end' : 'items-start',
                        )}
                      >
                        <div
                          className={cn(
                            'max-w-[82%] rounded-2xl px-3.5 py-2.5 text-sm shadow-xs',
                            isAgent
                              ? 'rounded-br-sm bg-primary text-primary-foreground'
                              : 'rounded-bl-sm border border-border bg-card text-foreground',
                          )}
                        >
                          {msg.content_type === 'story_reply' ? (
                            <p
                              className={cn(
                                'mb-1 text-[11px] font-medium',
                                isAgent
                                  ? 'text-primary-foreground/80'
                                  : 'text-pink-500',
                              )}
                            >
                              Respondeu ao seu Story
                            </p>
                          ) : null}

                          {msg.media_url && msg.content_type === 'image' ? (
                            <a
                              href={msg.media_url}
                              target="_blank"
                              rel="noreferrer"
                              className="mb-1.5 block overflow-hidden rounded-lg"
                            >
                              {/* eslint-disable-next-line @next/next/no-img-element */}
                              <img
                                src={msg.media_url}
                                alt="Anexo"
                                className="max-h-72 max-w-full rounded-lg object-cover"
                              />
                            </a>
                          ) : msg.media_url && msg.content_type === 'audio' ? (
                            <audio
                              controls
                              preload="metadata"
                              src={msg.media_url}
                              className="mb-1 h-10 w-60 max-w-full"
                            />
                          ) : msg.media_url &&
                            (msg.content_type === 'share' ||
                              msg.content_type === 'story_reply' ||
                              msg.content_type === 'video') ? (
                            <a
                              href={msg.media_url}
                              target="_blank"
                              rel="noreferrer"
                              className={cn(
                                'mb-1 inline-flex items-center gap-1 text-xs underline',
                                isAgent
                                  ? 'text-primary-foreground/90'
                                  : 'text-primary',
                              )}
                            >
                              Abrir mídia no Instagram
                              <ExternalLink className="h-3 w-3" />
                            </a>
                          ) : null}

                          {msg.content_text ? (
                            <p className="whitespace-pre-wrap break-words">
                              {msg.content_text}
                            </p>
                          ) : !msg.media_url ? (
                            <p className="text-xs italic opacity-75">
                              Story, mídia ou reação expirada/indisponível via API do Instagram
                            </p>
                          ) : null}

                          <div
                            className={cn(
                              'mt-1 flex items-center justify-end gap-1.5 text-[10px]',
                              isAgent
                                ? 'text-primary-foreground/70'
                                : 'text-muted-foreground',
                            )}
                          >
                            {isAgent && msg.sender_name ? (
                              <span>{msg.sender_name} ·</span>
                            ) : null}
                            <span>
                              {format(new Date(msg.sent_at), 'dd/MM HH:mm')}
                            </span>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                  <div ref={bottomRef} />
                </div>
              )}
            </ScrollArea>

            {/* Composer humano */}
            {canWrite ? (
              <div className="border-t border-border bg-card/40 p-3">
                {pendingImageUrl ? (
                  <div className="mb-2 flex items-center gap-2 rounded-lg border border-border bg-background p-2">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      src={pendingImageUrl}
                      alt="Prévia"
                      className="h-12 w-12 rounded-md object-cover"
                    />
                    <span className="flex-1 truncate text-xs text-muted-foreground">
                      Imagem pronta para envio
                    </span>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-xs"
                      onClick={() => setPendingImageUrl(null)}
                    >
                      <X className="h-3.5 w-3.5" />
                    </Button>
                  </div>
                ) : null}

                {isRecording ? (
                  <div className="flex items-center justify-between gap-3 rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2">
                    <div className="flex items-center gap-2 text-xs font-medium text-destructive">
                      <span className="h-2.5 w-2.5 animate-pulse rounded-full bg-destructive" />
                      Gravando áudio… {formatTimer(recordingSeconds)}
                    </div>
                    <div className="flex items-center gap-1.5">
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        onClick={handleCancelRecording}
                        className="gap-1 text-muted-foreground hover:text-destructive"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                        Cancelar
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        onClick={handleStopAndSendRecording}
                        className="gap-1.5"
                      >
                        <Send className="h-3.5 w-3.5" />
                        Enviar áudio
                      </Button>
                    </div>
                  </div>
                ) : (
                  <div className="flex items-end gap-2">
                    <input
                      ref={fileInputRef}
                      type="file"
                      accept="image/*"
                      className="hidden"
                      onChange={(e) => void handleImageSelect(e)}
                    />
                    <Button
                      type="button"
                      variant="outline"
                      size="icon"
                      disabled={
                        uploadingImage ||
                        sending ||
                        sendingAudio ||
                        !windowState.canReply
                      }
                      onClick={() => fileInputRef.current?.click()}
                      title="Anexar imagem"
                    >
                      {uploadingImage ? (
                        <Loader2 className="h-4 w-4 animate-spin" />
                      ) : (
                        <ImageIcon className="h-4 w-4" />
                      )}
                    </Button>

                    <Button
                      type="button"
                      variant="outline"
                      size="icon"
                      disabled={
                        uploadingImage ||
                        sending ||
                        sendingAudio ||
                        !windowState.canReply
                      }
                      onClick={() => void handleStartRecording()}
                      title="Gravar áudio"
                    >
                      {sendingAudio ? (
                        <Loader2 className="h-4 w-4 animate-spin" />
                      ) : (
                        <Mic className="h-4 w-4" />
                      )}
                    </Button>

                    <EmojiButton
                      onPick={handlePickEmoji}
                      disabled={sending || sendingAudio || !windowState.canReply}
                    />

                    <Textarea
                      ref={textareaRef}
                      value={draft}
                      onChange={(e) => setDraft(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && !e.shiftKey) {
                          e.preventDefault();
                          void handleSend();
                        }
                      }}
                      placeholder={
                        windowState.canReply
                          ? 'Responder no Direct do Instagram… (Enter para enviar)'
                          : 'Janela de 24h expirada — aguarde resposta do cliente'
                      }
                      rows={1}
                      disabled={sending || sendingAudio || !windowState.canReply}
                      className="max-h-32 min-h-[38px] flex-1 resize-none text-sm"
                    />

                    <Button
                      type="button"
                      onClick={() => void handleSend()}
                      disabled={
                        sending ||
                        sendingAudio ||
                        !windowState.canReply ||
                        (!draft.trim() && !pendingImageUrl)
                      }
                      className="gap-1.5"
                    >
                      {sending ? (
                        <Loader2 className="h-4 w-4 animate-spin" />
                      ) : (
                        <Send className="h-4 w-4" />
                      )}
                      <span className="hidden sm:inline">Enviar</span>
                    </Button>
                  </div>
                )}
              </div>
            ) : null}
          </>
        )}
      </div>
    </div>
  );
}
