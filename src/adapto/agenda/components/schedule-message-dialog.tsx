"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import {
  CalendarClock,
  FileText,
  Image as ImageIcon,
  Loader2,
  Mic,
  Paperclip,
  Plus,
  Repeat,
  Video,
  X,
} from "lucide-react";
import { toast } from "sonner";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import {
  deleteAccountMedia,
  MEDIA_MAX_BYTES_BY_KIND,
  uploadAccountMedia,
} from "@/lib/storage/upload-media";
import {
  buildQuickSchedulePresets,
  DEFAULT_TIMEZONE,
  MAX_SCHEDULED_ATTACHMENTS,
  normalizeScheduledAttachments,
  TEXT_MESSAGE_MAX,
  toDateTimeLocalValue,
  validateScheduledMessageInput,
} from "../rules";
import type {
  AgendaContactSummary,
  ScheduledAttachmentKind,
  ScheduledMessage,
  ScheduledMessageAttachment,
  ScheduledMessageRecurrence,
  ScheduledMessageType,
} from "../types";
import { ContactPicker } from "./contact-picker";

const CHAT_MEDIA_BUCKET = "chat-media";

const ACCEPT_BY_KIND: Record<ScheduledAttachmentKind, string> = {
  image: "image/png,image/jpeg,image/webp",
  video: "video/mp4,video/3gpp",
  document:
    "application/pdf,application/msword,application/vnd.openxmlformats-officedocument.wordprocessingml.document,application/vnd.ms-excel,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.ms-powerpoint,application/vnd.openxmlformats-officedocument.presentationml.presentation,text/plain",
  audio: "audio/ogg,audio/mpeg,audio/mp4,audio/aac,audio/amr",
};

const KIND_LABEL: Record<ScheduledAttachmentKind, string> = {
  image: "Imagem",
  document: "Documento",
  video: "Vídeo",
  audio: "Áudio",
};

export interface ScheduleMessageInitialDraft {
  messageType?: ScheduledMessageType;
  contentText?: string;
  mediaUrl?: string | null;
  mediaPath?: string | null;
  filename?: string | null;
  attachments?: ScheduledMessageAttachment[] | null;
  defaultDate?: Date;
}

interface ScheduleMessageDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Quando aberto da Inbox, trava a conversa/contato alvo. */
  lockedConversationId?: string | null;
  lockedContact?: AgendaContactSummary | null;
  /** Quando preenchido, abre em modo de edição. */
  editingMessage?: ScheduledMessage | null;
  /** Rascunho pré-preenchido vindo do compositor da Inbox ou de um dia clicado. */
  initialDraft?: ScheduleMessageInitialDraft | null;
  onSaved?: (message: ScheduledMessage) => void;
}

function defaultScheduleDate(seed?: Date): Date {
  const base = seed ? new Date(seed) : new Date(Date.now() + 60 * 60_000);
  if (seed) {
    base.setHours(9, 0, 0, 0);
    if (base.getTime() <= Date.now()) {
      const next = new Date(Date.now() + 30 * 60_000);
      next.setSeconds(0, 0);
      return next;
    }
  } else {
    base.setSeconds(0, 0);
  }
  return base;
}

export function ScheduleMessageDialog({
  open,
  onOpenChange,
  lockedConversationId,
  lockedContact,
  editingMessage,
  initialDraft,
  onSaved,
}: ScheduleMessageDialogProps) {
  const [contact, setContact] = useState<AgendaContactSummary | null>(null);
  const [contentText, setContentText] = useState("");
  const [attachments, setAttachments] = useState<ScheduledMessageAttachment[]>(
    [],
  );
  // Rastreia apenas paths enviados nesta sessão do modal para GC se o usuário cancelar.
  const [uploadedPaths, setUploadedPaths] = useState<string[]>([]);
  const [scheduledForLocal, setScheduledForLocal] = useState("");
  const [recurrence, setRecurrence] =
    useState<ScheduledMessageRecurrence>("none");
  const [recurrenceInterval, setRecurrenceInterval] = useState(1);
  const [recurrenceUntilLocal, setRecurrenceUntilLocal] = useState("");
  const [cancelOnReply, setCancelOnReply] = useState(false);

  const [uploadingKind, setUploadingKind] =
    useState<ScheduledAttachmentKind | null>(null);
  const [saving, setSaving] = useState(false);

  const imageInputRef = useRef<HTMLInputElement>(null);
  const docInputRef = useRef<HTMLInputElement>(null);
  const videoInputRef = useRef<HTMLInputElement>(null);
  const audioInputRef = useRef<HTMLInputElement>(null);

  const presets = useMemo(() => buildQuickSchedulePresets(), [open]); // eslint-disable-line react-hooks/exhaustive-deps

  const browserTimezone = useMemo(() => {
    try {
      return (
        Intl.DateTimeFormat().resolvedOptions().timeZone || DEFAULT_TIMEZONE
      );
    } catch {
      return DEFAULT_TIMEZONE;
    }
  }, []);

  useEffect(() => {
    if (!open) return;

    if (editingMessage) {
      setContact(editingMessage.contact ?? lockedContact ?? null);
      setContentText(editingMessage.content_text ?? "");
      setAttachments(normalizeScheduledAttachments(editingMessage));
      setUploadedPaths([]);
      setScheduledForLocal(
        toDateTimeLocalValue(new Date(editingMessage.scheduled_for)),
      );
      setRecurrence(editingMessage.recurrence);
      setRecurrenceInterval(editingMessage.recurrence_interval ?? 1);
      setRecurrenceUntilLocal(
        editingMessage.recurrence_until
          ? toDateTimeLocalValue(new Date(editingMessage.recurrence_until))
          : "",
      );
      setCancelOnReply(editingMessage.cancel_on_reply);
      return;
    }

    setContact(lockedContact ?? null);
    setContentText(initialDraft?.contentText ?? "");
    setAttachments(
      initialDraft
        ? normalizeScheduledAttachments({
            attachments: initialDraft.attachments,
            message_type: initialDraft.messageType,
            media_url: initialDraft.mediaUrl,
            media_path: initialDraft.mediaPath,
            filename: initialDraft.filename,
          })
        : [],
    );
    setUploadedPaths([]);
    setScheduledForLocal(
      toDateTimeLocalValue(defaultScheduleDate(initialDraft?.defaultDate)),
    );
    setRecurrence("none");
    setRecurrenceInterval(1);
    setRecurrenceUntilLocal("");
    setCancelOnReply(false);
  }, [open, editingMessage, lockedContact, initialDraft]);

  const handleClose = (nextOpen: boolean) => {
    if (!nextOpen && uploadedPaths.length > 0 && !saving) {
      for (const path of uploadedPaths) {
        void deleteAccountMedia(CHAT_MEDIA_BUCKET, path).catch(() => undefined);
      }
      setUploadedPaths([]);
    }
    onOpenChange(nextOpen);
  };

  const handleFilesPicked = async (
    files: File[],
    kind: ScheduledAttachmentKind,
  ) => {
    if (files.length === 0) return;

    const remainingSlots = MAX_SCHEDULED_ATTACHMENTS - attachments.length;
    if (remainingSlots <= 0) {
      toast.error(
        `Limite de ${MAX_SCHEDULED_ATTACHMENTS} anexos por agendamento atingido.`,
      );
      return;
    }

    const toUpload = files.slice(0, remainingSlots);
    if (files.length > remainingSlots) {
      toast.info(
        `Apenas os primeiros ${remainingSlots} arquivo(s) foram adicionados (limite de ${MAX_SCHEDULED_ATTACHMENTS}).`,
      );
    }

    const maxBytes = MEDIA_MAX_BYTES_BY_KIND[kind];
    setUploadingKind(kind);
    try {
      for (const file of toUpload) {
        if (file.size > maxBytes) {
          toast.error(
            `"${file.name}" excede o limite de ${Math.round(maxBytes / (1024 * 1024))} MB para ${KIND_LABEL[kind].toLowerCase()}.`,
          );
          continue;
        }
        const { publicUrl, path } = await uploadAccountMedia(
          CHAT_MEDIA_BUCKET,
          file,
        );
        setAttachments((prev) => [
          ...prev,
          {
            kind,
            media_url: publicUrl,
            media_path: path,
            filename: file.name,
          },
        ]);
        setUploadedPaths((prev) => [...prev, path]);
      }
    } catch (err) {
      toast.error(
        err instanceof Error ? err.message : "Falha ao enviar arquivo.",
      );
    } finally {
      setUploadingKind(null);
    }
  };

  const handleRemoveAttachment = (index: number) => {
    const target = attachments[index];
    if (!target) return;
    setAttachments((prev) => prev.filter((_, idx) => idx !== index));
    if (target.media_path && uploadedPaths.includes(target.media_path)) {
      const pathToDelete = target.media_path;
      setUploadedPaths((prev) => prev.filter((p) => p !== pathToDelete));
      void deleteAccountMedia(CHAT_MEDIA_BUCKET, pathToDelete).catch(
        () => undefined,
      );
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();

    const scheduledDate = scheduledForLocal
      ? new Date(scheduledForLocal)
      : null;
    if (!scheduledDate || Number.isNaN(scheduledDate.getTime())) {
      toast.error("Informe uma data e hora válidas.");
      return;
    }

    const untilDate =
      recurrence !== "none" && recurrenceUntilLocal
        ? new Date(recurrenceUntilLocal)
        : null;

    const primary = attachments[0] ?? null;
    const payload = {
      contact_id: contact?.id ?? lockedContact?.id ?? null,
      conversation_id:
        lockedConversationId ?? editingMessage?.conversation_id ?? null,
      message_type: (primary ? primary.kind : "text") as ScheduledMessageType,
      content_text: contentText.trim() || null,
      media_url: primary?.media_url ?? null,
      media_path: primary?.media_path ?? null,
      filename: primary?.filename ?? null,
      attachments,
      scheduled_for: scheduledDate.toISOString(),
      timezone: browserTimezone,
      recurrence,
      recurrence_interval: recurrence === "none" ? 1 : recurrenceInterval,
      recurrence_until:
        untilDate && !Number.isNaN(untilDate.getTime())
          ? untilDate.toISOString()
          : null,
      cancel_on_reply: cancelOnReply,
    };

    const validation = validateScheduledMessageInput(payload);
    if (!validation.ok) {
      toast.error(validation.error);
      return;
    }

    setSaving(true);
    try {
      const url = editingMessage
        ? `/api/adapto/agenda/messages/${editingMessage.id}`
        : "/api/adapto/agenda/messages";
      const method = editingMessage ? "PATCH" : "POST";

      const res = await fetch(url, {
        method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(json?.error || "Não foi possível salvar o agendamento.");
        return;
      }

      setUploadedPaths([]);
      toast.success(
        editingMessage
          ? "Agendamento atualizado!"
          : "Mensagem agendada com sucesso!",
      );
      onSaved?.(json.message as ScheduledMessage);
      onOpenChange(false);
    } catch {
      toast.error("Erro de rede ao salvar agendamento.");
    } finally {
      setSaving(false);
    }
  };

  const contactLocked = Boolean(lockedConversationId || editingMessage);
  const canAddMore = attachments.length < MAX_SCHEDULED_ATTACHMENTS;
  const uploading = uploadingKind !== null;

  return (
    <Dialog open={open} onOpenChange={handleClose}>
      <DialogContent className="flex max-h-[90vh] w-[calc(100%-1.5rem)] max-w-lg flex-col overflow-x-hidden overflow-y-auto sm:max-w-xl">
        <DialogHeader className="min-w-0 pr-8">
          <DialogTitle className="flex items-center gap-2">
            <CalendarClock className="h-5 w-5 shrink-0 text-primary" />
            <span className="truncate">
              {editingMessage ? "Editar mensagem agendada" : "Agendar mensagem"}
            </span>
          </DialogTitle>
        </DialogHeader>

        <form onSubmit={handleSubmit} className="min-w-0 w-full space-y-4">
          {/* Inputs ocultos de upload por tipo */}
          <input
            ref={imageInputRef}
            type="file"
            accept={ACCEPT_BY_KIND.image}
            multiple
            className="hidden"
            onChange={(e) => {
              const files = Array.from(e.target.files ?? []);
              e.target.value = "";
              void handleFilesPicked(files, "image");
            }}
          />
          <input
            ref={docInputRef}
            type="file"
            accept={ACCEPT_BY_KIND.document}
            multiple
            className="hidden"
            onChange={(e) => {
              const files = Array.from(e.target.files ?? []);
              e.target.value = "";
              void handleFilesPicked(files, "document");
            }}
          />
          <input
            ref={videoInputRef}
            type="file"
            accept={ACCEPT_BY_KIND.video}
            className="hidden"
            onChange={(e) => {
              const files = Array.from(e.target.files ?? []);
              e.target.value = "";
              void handleFilesPicked(files, "video");
            }}
          />
          <input
            ref={audioInputRef}
            type="file"
            accept={ACCEPT_BY_KIND.audio}
            className="hidden"
            onChange={(e) => {
              const files = Array.from(e.target.files ?? []);
              e.target.value = "";
              void handleFilesPicked(files, "audio");
            }}
          />

          {/* Destinatário */}
          {!contactLocked ? (
            <div className="space-y-1.5">
              <Label>Contato destinatário</Label>
              <ContactPicker value={contact} onChange={setContact} />
            </div>
          ) : contact ? (
            <div className="space-y-1.5">
              <Label>Destinatário</Label>
              <ContactPicker
                value={contact}
                onChange={() => undefined}
                disabled
              />
            </div>
          ) : null}

          {/* Mensagem de texto (sempre visível) */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <Label htmlFor="schedule-msg-text">
                Mensagem{" "}
                {attachments.length > 0 ? (
                  <span className="font-normal text-muted-foreground">
                    (opcional com anexo)
                  </span>
                ) : null}
              </Label>
              <span className="text-[11px] text-muted-foreground">
                {contentText.length}/{TEXT_MESSAGE_MAX}
              </span>
            </div>
            <Textarea
              id="schedule-msg-text"
              rows={3}
              value={contentText}
              maxLength={TEXT_MESSAGE_MAX}
              onChange={(e) => setContentText(e.target.value)}
              placeholder="Digite a mensagem que será enviada no WhatsApp..."
            />
          </div>

          {/* Anexos opcionais adicionais à mensagem */}
          <div className="min-w-0 space-y-2.5 overflow-hidden rounded-lg border border-border bg-muted/20 p-3">
            <div className="flex items-center justify-between gap-2">
              <span className="flex items-center gap-1.5 text-xs font-medium text-foreground">
                <Paperclip className="h-3.5 w-3.5 shrink-0 text-primary" />
                Anexos opcionais
              </span>
              <span className="shrink-0 text-[11px] text-muted-foreground">
                {attachments.length}/{MAX_SCHEDULED_ATTACHMENTS}
              </span>
            </div>

            <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-4">
              {(
                [
                  {
                    kind: "image",
                    label: "Imagem",
                    icon: ImageIcon,
                    ref: imageInputRef,
                  },
                  {
                    kind: "document",
                    label: "Doc",
                    icon: FileText,
                    ref: docInputRef,
                  },
                  {
                    kind: "video",
                    label: "Vídeo",
                    icon: Video,
                    ref: videoInputRef,
                  },
                  {
                    kind: "audio",
                    label: "Áudio",
                    icon: Mic,
                    ref: audioInputRef,
                  },
                ] as const
              ).map((item) => {
                const Icon = item.icon;
                const isBusyThis = uploadingKind === item.kind;
                return (
                  <button
                    key={item.kind}
                    type="button"
                    disabled={uploading || !canAddMore}
                    onClick={() => item.ref.current?.click()}
                    className="flex min-w-0 items-center justify-center gap-1.5 rounded-lg border border-border bg-card px-2 py-2 text-xs font-medium text-foreground transition-colors hover:border-primary/50 hover:bg-primary/5 hover:text-primary disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    {isBusyThis ? (
                      <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" />
                    ) : (
                      <>
                        <Plus className="h-3 w-3 shrink-0 opacity-70" />
                        <Icon className="h-3.5 w-3.5 shrink-0" />
                      </>
                    )}
                    <span className="truncate">{item.label}</span>
                  </button>
                );
              })}
            </div>

            {attachments.length > 0 ? (
              <div className="min-w-0 space-y-2 pt-1">
                {attachments.map((att, idx) => (
                  <div
                    key={`${att.media_url}-${idx}`}
                    className="flex min-w-0 items-center justify-between gap-2 overflow-hidden rounded-lg border border-border bg-card p-2"
                  >
                    <div className="flex min-w-0 flex-1 items-center gap-2.5 overflow-hidden">
                      {att.kind === "image" ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img
                          src={att.media_url}
                          alt={att.filename ?? "Imagem"}
                          className="h-10 w-10 shrink-0 rounded object-cover"
                        />
                      ) : (
                        <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded bg-primary/10 text-primary">
                          {att.kind === "audio" ? (
                            <Mic className="h-4 w-4" />
                          ) : att.kind === "video" ? (
                            <Video className="h-4 w-4" />
                          ) : (
                            <FileText className="h-4 w-4" />
                          )}
                        </div>
                      )}
                      <div className="min-w-0 flex-1 overflow-hidden">
                        <p
                          className="truncate text-xs font-medium text-foreground"
                          title={att.filename || KIND_LABEL[att.kind]}
                        >
                          {att.filename || KIND_LABEL[att.kind]}
                        </p>
                        {att.kind === "audio" ? (
                          <audio
                            src={att.media_url}
                            controls
                            className="mt-1 h-8 w-full max-w-full"
                          />
                        ) : (
                          <p className="text-[11px] text-muted-foreground">
                            {KIND_LABEL[att.kind]}
                          </p>
                        )}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => handleRemoveAttachment(idx)}
                      aria-label="Remover anexo"
                      className="shrink-0 rounded p-1 text-muted-foreground hover:bg-muted hover:text-destructive"
                    >
                      <X className="h-4 w-4" />
                    </button>
                  </div>
                ))}

                {contentText.trim() &&
                (attachments.length > 1 ||
                  attachments[0]?.kind === "audio" ||
                  contentText.trim().length > 1024) ? (
                  <p className="text-[11px] text-muted-foreground">
                    O texto será enviado primeiro e, em seguida, os anexos na
                    ordem acima.
                  </p>
                ) : null}
              </div>
            ) : null}
          </div>

          {/* Data e Hora + Atalhos */}
          <div className="space-y-2">
            <Label htmlFor="schedule-msg-datetime">Data e hora do envio</Label>
            <div className="flex flex-wrap gap-1.5">
              {presets.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  onClick={() =>
                    setScheduledForLocal(toDateTimeLocalValue(p.date))
                  }
                  className="rounded-full border border-border bg-muted/50 px-2.5 py-1 text-xs text-foreground transition-colors hover:border-primary/50 hover:bg-primary/10 hover:text-primary"
                >
                  {p.label}
                </button>
              ))}
            </div>
            <Input
              id="schedule-msg-datetime"
              type="datetime-local"
              value={scheduledForLocal}
              onChange={(e) => setScheduledForLocal(e.target.value)}
              required
            />
          </div>

          {/* Recorrência */}
          <div className="space-y-2.5 rounded-lg border border-border bg-muted/20 p-3">
            <div className="flex items-center gap-2 text-xs font-medium text-foreground">
              <Repeat className="h-3.5 w-3.5 text-primary" />
              Recorrência
            </div>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <select
                value={recurrence}
                onChange={(e) =>
                  setRecurrence(e.target.value as ScheduledMessageRecurrence)
                }
                className="h-9 w-full rounded-md border border-input bg-card px-3 text-sm text-foreground outline-none focus:border-primary"
              >
                <option value="none">Não repetir (envio único)</option>
                <option value="daily">Diariamente</option>
                <option value="weekly">Semanalmente</option>
                <option value="monthly">Mensalmente</option>
              </select>

              {recurrence !== "none" ? (
                <div className="flex items-center gap-2">
                  <span className="shrink-0 text-xs text-muted-foreground">
                    A cada
                  </span>
                  <Input
                    type="number"
                    min={1}
                    max={365}
                    value={recurrenceInterval}
                    onChange={(e) =>
                      setRecurrenceInterval(
                        Math.max(1, Number(e.target.value) || 1),
                      )
                    }
                    className="h-9"
                  />
                  <span className="shrink-0 text-xs text-muted-foreground">
                    {recurrence === "daily"
                      ? "dia(s)"
                      : recurrence === "weekly"
                        ? "sem."
                        : "mês(es)"}
                  </span>
                </div>
              ) : null}
            </div>

            {recurrence !== "none" ? (
              <div className="space-y-1">
                <Label
                  htmlFor="schedule-msg-until"
                  className="text-xs text-muted-foreground"
                >
                  Repetir até (opcional)
                </Label>
                <Input
                  id="schedule-msg-until"
                  type="datetime-local"
                  value={recurrenceUntilLocal}
                  onChange={(e) => setRecurrenceUntilLocal(e.target.value)}
                />
              </div>
            ) : null}
          </div>

          {/* Cancelar ao responder */}
          <div className="flex items-start justify-between gap-3 rounded-lg border border-border bg-muted/20 p-3">
            <div className="space-y-0.5">
              <p className="text-sm font-medium text-foreground">
                Cancelar se o cliente responder antes
              </p>
              <p className="text-xs text-muted-foreground">
                Ideal para follow-ups: se o cliente enviar qualquer mensagem
                antes do horário agendado, este envio é cancelado
                automaticamente.
              </p>
            </div>
            <Switch
              checked={cancelOnReply}
              onCheckedChange={setCancelOnReply}
            />
          </div>

          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => handleClose(false)}
              disabled={saving}
            >
              Cancelar
            </Button>
            <Button type="submit" disabled={saving || uploading}>
              {saving ? (
                <>
                  <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />
                  Salvando...
                </>
              ) : editingMessage ? (
                "Salvar alterações"
              ) : (
                "Agendar envio"
              )}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
