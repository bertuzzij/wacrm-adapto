'use client';

import { useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import {
  ArrowLeft,
  CheckCircle2,
  ExternalLink,
  EyeOff,
  Image as ImageIcon,
  Layers,
  ListFilter,
  Loader2,
  MessageCircle,
  RotateCcw,
  Search,
  Send,
  Trash2,
  UserPlus,
  X,
} from 'lucide-react';
import { formatDistanceToNow } from 'date-fns';
import { ptBR } from 'date-fns/locale';
import { toast } from 'sonner';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { ScrollArea } from '@/components/ui/scroll-area';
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
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { EmojiButton } from '@/adapto/emoji-picker/picker';
import { insertEmojiAtSelection } from '@/adapto/emoji-picker/insert-emoji';
import type {
  InstagramComment,
  InstagramCommentStatus,
} from '@/adapto/channels/types';

interface InstagramCommentsViewProps {
  comments: InstagramComment[];
  loading: boolean;
  canWrite: boolean;
  onCommentUpdated: (updated: InstagramComment) => void;
  onCommentDeleted: (deletedId: string) => void;
  onLinkContact: (comment: InstagramComment) => void;
}

type CommentStatusFilter = 'all' | 'pending' | 'replied' | 'ignored';

interface MediaGroup {
  mediaId: string;
  caption: string | null;
  permalink: string | null;
  thumbnailUrl: string | null;
  mediaType: string | null;
  pendingCount: number;
  repliedCount: number;
  ignoredCount: number;
  totalCount: number;
  latestAt: string;
}

export function InstagramCommentsView({
  comments,
  loading,
  canWrite,
  onCommentUpdated,
  onCommentDeleted,
  onLinkContact,
}: InstagramCommentsViewProps) {
  const [selectedMediaId, setSelectedMediaId] = useState<string | null>(null);
  const [mobileShowComments, setMobileShowComments] = useState(false);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] =
    useState<CommentStatusFilter>('pending');
  const [replyDrafts, setReplyDrafts] = useState<Record<string, string>>({});
  const [sendingId, setSendingId] = useState<string | null>(null);
  const [updatingStatusId, setUpdatingStatusId] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<{
    comment: InstagramComment;
    target: 'comment' | 'reply';
  } | null>(null);
  const [deleting, setDeleting] = useState(false);
  const replyTextareaRefs = useRef<Record<string, HTMLTextAreaElement | null>>(
    {},
  );

  const handlePickCommentEmoji = (commentId: string, emoji: string) => {
    const el = replyTextareaRefs.current[commentId];
    const current = replyDrafts[commentId] ?? '';
    const start = el?.selectionStart ?? current.length;
    const end = el?.selectionEnd ?? current.length;
    const { text: nextText, caret } = insertEmojiAtSelection(
      current,
      emoji,
      start,
      end,
    );
    setReplyDrafts((prev) => ({ ...prev, [commentId]: nextText }));
    requestAnimationFrame(() => {
      if (!el) return;
      el.focus();
      el.setSelectionRange(caret, caret);
    });
  };

  const mediaGroups = useMemo<MediaGroup[]>(() => {
    const map = new Map<string, MediaGroup>();
    for (const c of comments) {
      const existing = map.get(c.media_id);
      if (!existing) {
        map.set(c.media_id, {
          mediaId: c.media_id,
          caption: c.media_caption,
          permalink: c.media_permalink,
          thumbnailUrl: c.media_thumbnail_url,
          mediaType: c.media_type,
          pendingCount: c.status === 'pending' ? 1 : 0,
          repliedCount: c.status === 'replied' ? 1 : 0,
          ignoredCount: c.status === 'ignored' ? 1 : 0,
          totalCount: 1,
          latestAt: c.commented_at,
        });
      } else {
        existing.totalCount += 1;
        if (c.status === 'pending') existing.pendingCount += 1;
        if (c.status === 'replied') existing.repliedCount += 1;
        if (c.status === 'ignored') existing.ignoredCount += 1;
        if (Date.parse(c.commented_at) > Date.parse(existing.latestAt)) {
          existing.latestAt = c.commented_at;
        }
      }
    }
    return Array.from(map.values()).sort(
      (a, b) => Date.parse(b.latestAt) - Date.parse(a.latestAt),
    );
  }, [comments]);

  const normalizedSearch = search.trim().toLowerCase();

  const filteredMediaGroups = useMemo(() => {
    if (!normalizedSearch) return mediaGroups;
    return mediaGroups.filter((media) => {
      if (media.caption?.toLowerCase().includes(normalizedSearch)) return true;
      return comments.some(
        (c) =>
          c.media_id === media.mediaId &&
          (c.text.toLowerCase().includes(normalizedSearch) ||
            c.author_username?.toLowerCase().includes(normalizedSearch)),
      );
    });
  }, [mediaGroups, comments, normalizedSearch]);

  const selectedMedia = useMemo(
    () => mediaGroups.find((m) => m.mediaId === selectedMediaId) ?? null,
    [mediaGroups, selectedMediaId],
  );

  // Contagens por status no escopo atual (todas ou publicação selecionada)
  const statusCounts = useMemo(() => {
    const base = selectedMediaId
      ? comments.filter((c) => c.media_id === selectedMediaId)
      : comments;
    let pending = 0;
    let replied = 0;
    let ignored = 0;
    for (const c of base) {
      if (c.status === 'pending') pending += 1;
      else if (c.status === 'replied') replied += 1;
      else if (c.status === 'ignored') ignored += 1;
    }
    return {
      all: base.length,
      pending,
      replied,
      ignored,
    };
  }, [comments, selectedMediaId]);

  const statusOptions = useMemo<
    { value: CommentStatusFilter; label: string; count: number }[]
  >(
    () => [
      { value: 'all', label: 'Todos', count: statusCounts.all },
      { value: 'pending', label: 'Pendentes', count: statusCounts.pending },
      { value: 'replied', label: 'Respondidos', count: statusCounts.replied },
      { value: 'ignored', label: 'Ignorados', count: statusCounts.ignored },
    ],
    [statusCounts],
  );

  const activeStatusOption =
    statusOptions.find((o) => o.value === statusFilter) ?? statusOptions[0];

  const filteredComments = useMemo(() => {
    return comments.filter((c) => {
      if (selectedMediaId && c.media_id !== selectedMediaId) return false;
      if (statusFilter !== 'all' && c.status !== statusFilter) return false;
      if (!normalizedSearch) return true;
      const hay = [
        c.text,
        c.author_username,
        c.media_caption,
        c.reply_text,
        c.contact?.name,
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      return hay.includes(normalizedSearch);
    });
  }, [comments, selectedMediaId, statusFilter, normalizedSearch]);

  const handleReply = async (comment: InstagramComment) => {
    const draft = (replyDrafts[comment.id] || '').trim();
    if (!draft) return;

    setSendingId(comment.id);
    try {
      const res = await fetch('/api/adapto/instagram/comments', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: comment.id, message: draft }),
      });
      const data = (await res.json()) as {
        comment?: InstagramComment;
        error?: string;
      };
      if (!res.ok || !data.comment) {
        throw new Error(data.error || 'Erro ao responder comentário.');
      }
      onCommentUpdated(data.comment);
      setReplyDrafts((prev) => ({ ...prev, [comment.id]: '' }));
      toast.success('Resposta publicada no Instagram.');
    } catch (err) {
      toast.error(
        err instanceof Error ? err.message : 'Erro ao responder comentário.',
      );
    } finally {
      setSendingId(null);
    }
  };

  const handleStatusChange = async (
    comment: InstagramComment,
    nextStatus: InstagramCommentStatus,
  ) => {
    setUpdatingStatusId(comment.id);
    try {
      const res = await fetch('/api/adapto/instagram/comments', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: comment.id, status: nextStatus }),
      });
      const data = (await res.json()) as {
        comment?: InstagramComment;
        error?: string;
      };
      if (!res.ok || !data.comment) {
        throw new Error(data.error || 'Erro ao atualizar comentário.');
      }
      onCommentUpdated(data.comment);
    } catch (err) {
      toast.error(
        err instanceof Error ? err.message : 'Erro ao atualizar comentário.',
      );
    } finally {
      setUpdatingStatusId(null);
    }
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget || deleting) return;
    setDeleting(true);
    try {
      const res = await fetch('/api/adapto/instagram/comments', {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: deleteTarget.comment.id,
          target: deleteTarget.target,
        }),
      });
      const data = (await res.json()) as {
        comment?: InstagramComment;
        deletedId?: string;
        error?: string;
      };
      if (!res.ok) {
        throw new Error(data.error || 'Erro ao excluir no Instagram.');
      }

      if (deleteTarget.target === 'reply' && data.comment) {
        onCommentUpdated(data.comment);
        toast.success('Resposta apagada no Instagram.');
      } else {
        onCommentDeleted(deleteTarget.comment.id);
        toast.success('Comentário excluído no Instagram.');
      }
      setDeleteTarget(null);
    } catch (err) {
      toast.error(
        err instanceof Error ? err.message : 'Erro ao excluir no Instagram.',
      );
    } finally {
      setDeleting(false);
    }
  };

  const handleSelectMedia = (media: MediaGroup | null) => {
    const nextId = media ? media.mediaId : null;
    setSelectedMediaId(nextId);
    setMobileShowComments(true);

    if (media) {
      const countInCurrent =
        statusFilter === 'pending'
          ? media.pendingCount
          : statusFilter === 'replied'
            ? media.repliedCount
            : statusFilter === 'ignored'
              ? media.ignoredCount
              : media.totalCount;
      if (countInCurrent === 0) {
        if (media.pendingCount > 0) setStatusFilter('pending');
        else if (media.repliedCount > 0) setStatusFilter('replied');
        else if (media.ignoredCount > 0) setStatusFilter('ignored');
        else setStatusFilter('all');
      }
    }
  };

  if (loading && comments.length === 0) {
    return (
      <div className="flex flex-1 items-center justify-center py-16 text-sm text-muted-foreground">
        <Loader2 className="mr-2 h-4 w-4 animate-spin" />
        Carregando comentários…
      </div>
    );
  }

  return (
    <div className="grid min-h-0 min-w-0 flex-1 grid-cols-1 overflow-hidden lg:grid-cols-[300px_minmax(0,1fr)]">
      {/* Coluna esquerda: Cabeçalho padrão Caixa de entrada + Publicações */}
      <div
        className={cn(
          'flex min-h-0 min-w-0 flex-col border-r border-border bg-card/40',
          mobileShowComments ? 'hidden lg:flex' : 'flex',
        )}
      >
        <div className="space-y-2 border-b border-border p-3">
          <div className="relative">
            <Search className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Buscar post, @usuário ou texto…"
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
              value={statusFilter}
              onValueChange={(value) => {
                if (value) setStatusFilter(value as CommentStatusFilter);
              }}
            >
              <Tooltip>
                <TooltipTrigger
                  render={
                    <SelectTrigger
                      size="sm"
                      aria-label="Status dos comentários"
                      className={cn(
                        'w-full min-w-0 text-xs',
                        statusFilter !== 'all' &&
                          'border-primary/40 text-foreground',
                      )}
                    />
                  }
                >
                  <span className="flex min-w-0 items-center gap-1.5 truncate">
                    <ListFilter
                      className={cn(
                        'size-3.5 shrink-0',
                        statusFilter !== 'all'
                          ? 'text-primary'
                          : 'text-muted-foreground',
                      )}
                    />
                    <span className="shrink-0 text-muted-foreground">
                      Status:
                    </span>
                    <SelectValue className="truncate font-medium">
                      {`${activeStatusOption.label} (${activeStatusOption.count})`}
                    </SelectValue>
                  </span>
                </TooltipTrigger>
                <TooltipContent>Filtrar comentários por status</TooltipContent>
              </Tooltip>
              <SelectContent align="start" alignItemWithTrigger={false}>
                <SelectGroup>
                  <SelectLabel>Status</SelectLabel>
                  {statusOptions.map((opt) => (
                    <SelectItem key={opt.value} value={opt.value}>
                      {`${opt.label} (${opt.count})`}
                    </SelectItem>
                  ))}
                </SelectGroup>
              </SelectContent>
            </Select>
          </TooltipProvider>
        </div>

        <ScrollArea className="flex-1">
          {filteredMediaGroups.length === 0 ? (
            <div className="p-6 text-center text-xs text-muted-foreground">
              {comments.length === 0 ? (
                <>
                  Nenhum comentário sincronizado ainda. Clique em{' '}
                  <strong>Sincronizar</strong> no topo para buscar comentários
                  dos seus posts recentes.
                </>
              ) : (
                'Nenhuma publicação corresponde à busca.'
              )}
            </div>
          ) : (
            <div className="divide-y divide-border">
              {/* Item fixo: Todas as publicações */}
              <button
                type="button"
                onClick={() => handleSelectMedia(null)}
                className={cn(
                  'flex w-full items-center gap-3 px-3.5 py-2.5 text-left transition-colors hover:bg-muted/50',
                  selectedMediaId === null && 'bg-primary/10',
                )}
              >
                <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-border bg-muted text-muted-foreground">
                  <Layers className="h-4 w-4" />
                </div>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-xs font-semibold text-foreground">
                    Todas as publicações ({mediaGroups.length})
                  </p>
                  <p className="text-[11px] text-muted-foreground">
                    {comments.length}{' '}
                    {comments.length === 1 ? 'comentário' : 'comentários'} no
                    total
                  </p>
                </div>
              </button>

              {filteredMediaGroups.map((media) => {
                const active = selectedMediaId === media.mediaId;
                return (
                  <button
                    key={media.mediaId}
                    type="button"
                    onClick={() => handleSelectMedia(media)}
                    className={cn(
                      'flex w-full items-start gap-3 px-3.5 py-3 text-left transition-colors hover:bg-muted/50',
                      active && 'bg-primary/10',
                    )}
                  >
                    <div className="flex h-11 w-11 shrink-0 items-center justify-center overflow-hidden rounded-lg border border-border bg-muted">
                      {media.thumbnailUrl ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img
                          src={media.thumbnailUrl}
                          alt="Post"
                          className="h-full w-full object-cover"
                        />
                      ) : (
                        <ImageIcon className="h-4 w-4 text-muted-foreground" />
                      )}
                    </div>
                    <div className="min-w-0 flex-1">
                      <p className="line-clamp-2 text-xs font-medium text-foreground">
                        {media.caption || `Publicação #${media.mediaId.slice(-6)}`}
                      </p>
                      <div className="mt-1.5 flex flex-wrap items-center gap-1 text-[11px] text-muted-foreground">
                        <span>
                          {media.totalCount}{' '}
                          {media.totalCount === 1
                            ? 'comentário'
                            : 'comentários'}
                        </span>
                        {media.pendingCount > 0 ? (
                          <Badge
                            variant="outline"
                            className="h-4 border-amber-500/40 bg-amber-500/10 px-1.5 text-[10px] text-amber-500"
                          >
                            {media.pendingCount}{' '}
                            {media.pendingCount === 1
                              ? 'pendente'
                              : 'pendentes'}
                          </Badge>
                        ) : null}
                        {media.repliedCount > 0 ? (
                          <Badge
                            variant="outline"
                            className="h-4 border-emerald-500/40 bg-emerald-500/10 px-1.5 text-[10px] text-emerald-500"
                          >
                            {media.repliedCount}{' '}
                            {media.repliedCount === 1
                              ? 'respondido'
                              : 'respondidos'}
                          </Badge>
                        ) : null}
                        {media.ignoredCount > 0 ? (
                          <Badge
                            variant="outline"
                            className="h-4 px-1.5 text-[10px] text-muted-foreground"
                          >
                            {media.ignoredCount}{' '}
                            {media.ignoredCount === 1
                              ? 'ignorado'
                              : 'ignorados'}
                          </Badge>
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

      {/* Coluna direita: Cabeçalho contextual + Lista de comentários */}
      <div
        className={cn(
          'flex min-h-0 min-w-0 flex-col overflow-hidden bg-background',
          mobileShowComments ? 'flex' : 'hidden lg:flex',
        )}
      >
        {/* Cabeçalho contextual (padrão MessageThread) */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-3">
          <div className="flex min-w-0 flex-1 items-center gap-2.5">
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              className="shrink-0 lg:hidden"
              onClick={() => setMobileShowComments(false)}
              aria-label="Voltar para publicações"
            >
              <ArrowLeft className="h-4 w-4" />
            </Button>

            {selectedMedia ? (
              <div className="flex h-9 w-9 shrink-0 items-center justify-center overflow-hidden rounded-lg border border-border bg-muted">
                {selectedMedia.thumbnailUrl ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={selectedMedia.thumbnailUrl}
                    alt="Post"
                    className="h-full w-full object-cover"
                  />
                ) : (
                  <ImageIcon className="h-4 w-4 text-muted-foreground" />
                )}
              </div>
            ) : (
              <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-border bg-muted text-muted-foreground">
                <MessageCircle className="h-4 w-4" />
              </div>
            )}

            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-semibold text-foreground">
                {selectedMedia
                  ? selectedMedia.caption ||
                    `Publicação #${selectedMedia.mediaId.slice(-6)}`
                  : 'Todas as publicações'}
              </p>
              <p className="truncate text-xs text-muted-foreground">
                {filteredComments.length}{' '}
                {filteredComments.length === 1 ? 'comentário' : 'comentários'}{' '}
                · Filtro: {activeStatusOption.label}
              </p>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            {selectedMedia?.permalink ? (
              <Button
                variant="outline"
                size="sm"
                nativeButton={false}
                render={
                  <a
                    href={selectedMedia.permalink}
                    target="_blank"
                    rel="noreferrer"
                  />
                }
                className="gap-1.5 text-xs"
              >
                <span className="hidden sm:inline">Ver post</span>
                <ExternalLink className="h-3.5 w-3.5" />
              </Button>
            ) : null}

            {selectedMedia ? (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => setSelectedMediaId(null)}
                className="text-xs text-muted-foreground"
              >
                Ver todas
              </Button>
            ) : null}
          </div>
        </div>

        <ScrollArea className="flex-1 p-3 sm:p-4">
          {filteredComments.length === 0 ? (
            <div className="flex flex-col items-center justify-center px-4 py-14 text-center text-muted-foreground">
              <MessageCircle className="mb-2.5 h-8 w-8 opacity-40" />
              <p className="text-sm font-medium text-foreground">
                Nenhum comentário em &ldquo;{activeStatusOption.label}&rdquo;
              </p>
              <p className="mt-1 max-w-sm text-xs">
                {statusCounts.all > 0
                  ? `Existem ${statusCounts.all} ${
                      statusCounts.all === 1 ? 'comentário' : 'comentários'
                    } em outros status.`
                  : 'Quando seguidores comentarem nos seus posts ou reels, eles aparecerão aqui para você responder diretamente pelo CRM.'}
              </p>
              {statusCounts.all > 0 && statusFilter !== 'all' ? (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => setStatusFilter('all')}
                  className="mt-4"
                >
                  Mostrar todos ({statusCounts.all})
                </Button>
              ) : null}
              {normalizedSearch ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => setSearch('')}
                  className="mt-2 text-xs"
                >
                  Limpar busca
                </Button>
              ) : null}
            </div>
          ) : (
            <div className="mx-auto max-w-3xl space-y-3">
              {filteredComments.map((comment) => {
                const draft = replyDrafts[comment.id] ?? '';
                const isSending = sendingId === comment.id;
                const isUpdating = updatingStatusId === comment.id;

                return (
                  <div
                    key={comment.id}
                    className="rounded-xl border border-border bg-card p-3.5 shadow-xs sm:p-4"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-1.5 sm:gap-2">
                          <span className="truncate text-sm font-semibold text-foreground">
                            {comment.author_username
                              ? `@${comment.author_username}`
                              : 'Usuário do Instagram'}
                          </span>
                          <span className="text-xs text-muted-foreground">
                            {formatDistanceToNow(
                              new Date(comment.commented_at),
                              {
                                addSuffix: true,
                                locale: ptBR,
                              },
                            )}
                          </span>
                          {comment.status === 'replied' ? (
                            <Badge
                              variant="outline"
                              className="border-emerald-500/40 bg-emerald-500/10 text-[10px] text-emerald-500"
                            >
                              <CheckCircle2 className="mr-1 h-3 w-3" />
                              Respondido
                            </Badge>
                          ) : comment.status === 'ignored' ? (
                            <Badge variant="outline" className="text-[10px]">
                              Ignorado
                            </Badge>
                          ) : (
                            <Badge
                              variant="outline"
                              className="border-amber-500/40 bg-amber-500/10 text-[10px] text-amber-500"
                            >
                              Pendente
                            </Badge>
                          )}
                        </div>
                        {!selectedMedia && comment.media_caption ? (
                          <p className="mt-0.5 line-clamp-1 text-xs text-muted-foreground">
                            Post: {comment.media_caption}
                          </p>
                        ) : null}
                      </div>

                      <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                        {!selectedMedia && comment.media_permalink ? (
                          <a
                            href={comment.media_permalink}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-1 rounded-md border border-border px-2 py-1 text-[11px] text-muted-foreground hover:bg-muted hover:text-foreground"
                          >
                            Ver post
                            <ExternalLink className="h-3 w-3" />
                          </a>
                        ) : null}

                        {comment.contact ? (
                          <Link
                            href="/contacts"
                            className="inline-flex items-center gap-1 rounded-md border border-primary/30 bg-primary/10 px-2 py-1 text-[11px] font-medium text-primary hover:bg-primary/20"
                          >
                            Lead:{' '}
                            {comment.contact.name ||
                              comment.contact.phone ||
                              'Vinculado'}
                          </Link>
                        ) : canWrite ? (
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            className="h-7 gap-1 px-2 text-[11px]"
                            onClick={() => onLinkContact(comment)}
                          >
                            <UserPlus className="h-3 w-3" />
                            Vincular lead
                          </Button>
                        ) : null}
                      </div>
                    </div>

                    <p className="mt-3 break-words whitespace-pre-wrap rounded-lg bg-muted/40 px-3 py-2.5 text-sm text-foreground">
                      {comment.text}
                    </p>

                    {comment.reply_text ? (
                      <div className="mt-2.5 flex items-start justify-between gap-2 break-words rounded-lg border border-emerald-500/20 bg-emerald-500/5 px-3 py-2 text-xs">
                        <div className="min-w-0 flex-1">
                          <span className="font-semibold text-emerald-600 dark:text-emerald-400">
                            Sua resposta:
                          </span>{' '}
                          <span className="text-foreground">
                            {comment.reply_text}
                          </span>
                        </div>
                        {canWrite && comment.reply_comment_id ? (
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon-xs"
                            onClick={() =>
                              setDeleteTarget({ comment, target: 'reply' })
                            }
                            title="Apagar sua resposta no Instagram"
                            className="shrink-0 text-muted-foreground hover:text-destructive"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </Button>
                        ) : null}
                      </div>
                    ) : null}

                    {canWrite ? (
                      <div className="mt-3 flex flex-col gap-2 sm:flex-row sm:items-end">
                        <div className="flex min-w-0 flex-1 items-end gap-1.5">
                          <EmojiButton
                            onPick={(emoji) =>
                              handlePickCommentEmoji(comment.id, emoji)
                            }
                            disabled={isSending}
                          />
                          <Textarea
                            ref={(node) => {
                              replyTextareaRefs.current[comment.id] = node;
                            }}
                            value={draft}
                            onChange={(e) =>
                              setReplyDrafts((prev) => ({
                                ...prev,
                                [comment.id]: e.target.value,
                              }))
                            }
                            placeholder="Escreva uma resposta pública para este comentário…"
                            rows={2}
                            className="min-h-[60px] flex-1 resize-none text-sm"
                            disabled={isSending}
                          />
                        </div>
                        <div className="flex items-center justify-end gap-1.5 sm:justify-start">
                          <Button
                            type="button"
                            size="sm"
                            onClick={() => void handleReply(comment)}
                            disabled={!draft.trim() || isSending}
                            className="gap-1.5"
                          >
                            {isSending ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            ) : (
                              <Send className="h-3.5 w-3.5" />
                            )}
                            Responder
                          </Button>

                          {comment.status === 'pending' ? (
                            <Button
                              type="button"
                              variant="ghost"
                              size="sm"
                              disabled={isUpdating}
                              onClick={() =>
                                void handleStatusChange(comment, 'ignored')
                              }
                              title="Marcar como ignorado"
                            >
                              <EyeOff className="h-3.5 w-3.5" />
                            </Button>
                          ) : (
                            <Button
                              type="button"
                              variant="ghost"
                              size="sm"
                              disabled={isUpdating}
                              onClick={() =>
                                void handleStatusChange(comment, 'pending')
                              }
                              title="Reabrir como pendente"
                            >
                              <RotateCcw className="h-3.5 w-3.5" />
                            </Button>
                          )}

                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            onClick={() =>
                              setDeleteTarget({ comment, target: 'comment' })
                            }
                            title="Excluir comentário no Instagram"
                            className="text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </Button>
                        </div>
                      </div>
                    ) : null}
                  </div>
                );
              })}
            </div>
          )}
        </ScrollArea>
      </div>

      <Dialog
        open={Boolean(deleteTarget)}
        onOpenChange={(open) => !open && !deleting && setDeleteTarget(null)}
      >
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>
              {deleteTarget?.target === 'reply'
                ? 'Apagar resposta no Instagram?'
                : 'Excluir comentário no Instagram?'}
            </DialogTitle>
            <DialogDescription>
              {deleteTarget?.target === 'reply'
                ? 'Esta ação remove a sua resposta diretamente na publicação do Instagram e volta o comentário para Pendente.'
                : 'Esta ação exclui o comentário permanentemente na publicação do Instagram e não pode ser desfeita.'}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter className="gap-2 sm:gap-2">
            <Button
              type="button"
              variant="outline"
              disabled={deleting}
              onClick={() => setDeleteTarget(null)}
            >
              Cancelar
            </Button>
            <Button
              type="button"
              variant="destructive"
              disabled={deleting}
              onClick={() => void handleConfirmDelete()}
              className="gap-1.5"
            >
              {deleting ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Trash2 className="h-3.5 w-3.5" />
              )}
              {deleteTarget?.target === 'reply'
                ? 'Apagar resposta'
                : 'Excluir comentário'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
