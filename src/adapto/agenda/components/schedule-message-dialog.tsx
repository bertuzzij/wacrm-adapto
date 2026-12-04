"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import {
  CalendarClock,
  FileText,
  Image as ImageIcon,
  Loader2,
  Mic,
  Paperclip,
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
  MEDIA_CAPTION_MAX,
  TEXT_MESSAGE_MAX,
  toDateTimeLocalValue,
  validateScheduledMessageInput,
} from "../rules";
import type {
  AgendaContactSummary,
  ScheduledMessage,
  ScheduledMessageRecurrence,
  ScheduledMessageType,
} from "../types";
import { ContactPicker } from "./contact-picker";

const CHAT_MEDIA_BUCKET = "chat-media";

const ACCEPT_BY_KIND: Record<Exclude<ScheduledMessageType, "text">, string> = {
  image: "image/png,image/jpeg,image/webp",
  video: "video/mp4,video/3gpp",
  document:
    "application/pdf,application/msword,application/vnd.openxmlformats-officedocument.wordprocessingml.document,application/vnd.ms-excel,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.ms-powerpoint,application/vnd.openxmlformats-officedocument.presentationml.presentation,text/plain",
  audio: "audio/ogg,audio/mpeg,audio/mp4,audio/aac,audio/amr",
};

export interface ScheduleMessageInitialDraft {
  messageType?: ScheduledMessageType;
  contentText?: string;
  mediaUrl?: string | null;
  mediaPath?: string | null;
  filename?: string | null;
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
  const [messageType, setMessageType] = useState<ScheduledMessageType>("text");
  const [contentText, setContentText] = useState("");
  const [mediaUrl, setMediaUrl] = useState<string | null>(null);
  const [mediaPath, setMediaPath] = useState<string | null>(null);
  const [uploadedInsideModalPath, setUploadedInsideModalPath] = useState<
    string | null
  >(null);
  const [filename, setFilename] = useState<string | null>(null);
  const [scheduledForLocal, setScheduledForLocal] = useState("");
  const [recurrence, setRecurrence] =
    useState<ScheduledMessageRecurrence>("none");
  const [recurrenceInterval, setRecurrenceInterval] = useState(1);
  const [recurrenceUntilLocal, setRecurrenceUntilLocal] = useState("");
  const [cancelOnReply, setCancelOnReply] = useState(false);

  const [uploading, setUploading] = useState(false);
  const [saving, setSaving] = useState(false);

  const fileInputRef = useRef<HTMLInputElement>(null);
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
      setMessageType(editingMessage.message_type);
      setContentText(editingMessage.content_text ?? "");
      setMediaUrl(editingMessage.media_url ?? null);
      setMediaPath(editingMessage.media_path ?? null);
      setUploadedInsideModalPath(null);
      setFilename(editingMessage.filename ?? null);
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
    setMessageType(initialDraft?.messageType ?? "text");
    setContentText(initialDraft?.contentText ?? "");
    setMediaUrl(initialDraft?.mediaUrl ?? null);
    setMediaPath(initialDraft?.mediaPath ?? null);
    setUploadedInsideModalPath(null);
    setFilename(initialDraft?.filename ?? null);
    setScheduledForLocal(
      toDateTimeLocalValue(defaultScheduleDate(initialDraft?.defaultDate)),
    );
    setRecurrence("none");
    setRecurrenceInterval(1);
    setRecurrenceUntilLocal("");
    setCancelOnReply(false);
  }, [open, editingMessage, lockedContact, initialDraft]);

  const handleClose = (nextOpen: boolean) => {
    if (!nextOpen && uploadedInsideModalPath && !saving) {
      // Descartou anexo enviado dentro do modal sem salvar → GC best-effort
      void deleteAccountMedia(CHAT_MEDIA_BUCKET, uploadedInsideModalPath).catch(
        () => undefined,
      );
      setUploadedInsideModalPath(null);
    }
    onOpenChange(nextOpen);
  };

  const handleFilePicked = async (
    file: File,
    kind: Exclude<ScheduledMessageType, "text">,
  ) => {
    const maxBytes = MEDIA_MAX_BYTES_BY_KIND[kind];
    if (file.size > maxBytes) {
      toast.error(
        `Arquivo muito grande (limite de ${Math.round(maxBytes / (1024 * 1024))} MB para ${kind}).`,
      );
      return;
    }

    setUploading(true);
    try {
      if (uploadedInsideModalPath) {
        void deleteAccountMedia(
          CHAT_MEDIA_BUCKET,
          uploadedInsideModalPath,
        ).catch(() => undefined);
      }
      const { publicUrl, path } = await uploadAccountMedia(
        CHAT_MEDIA_BUCKET,
        file,
      );
      setMediaUrl(publicUrl);
      setMediaPath(path);
      setUploadedInsideModalPath(path);
      setFilename(file.name);
    } catch (err) {
      toast.error(
        err instanceof Error ? err.message : "Falha ao enviar arquivo.",
      );
    } finally {
      setUploading(false);
    }
  };

  const handleRemoveMedia = () => {
    if (uploadedInsideModalPath) {
      void deleteAccountMedia(CHAT_MEDIA_BUCKET, uploadedInsideModalPath).catch(
        () => undefined,
      );
      setUploadedInsideModalPath(null);
    }
    setMediaUrl(null);
    setMediaPath(null);
    setFilename(null);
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

    const payload = {
      contact_id: contact?.id ?? lockedContact?.id ?? null,
      conversation_id: lockedConversationId ?? editingMessage?.conversation_id ?? null,
      message_type: messageType,
      content_text: messageType === "audio" ? null : contentText.trim() || null,
      media_url: messageType === "text" ? null : mediaUrl,
      media_path: messageType === "text" ? null : mediaPath,
      filename: messageType === "text" ? null : filename,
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

      setUploadedInsideModalPath(null);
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

  return (
    <Dialog open={open} onOpenChange={handleClose}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <CalendarClock className="h-5 w-5 text-primary" />
            {editingMessage ? "Editar mensagem agendada" : "Agendar mensagem"}
          </DialogTitle>
        </DialogHeader>

        <form onSubmit={handleSubmit} className="space-y-4">
          {/* Destinatário */}
          {!contactLocked ? (
            <div className="space-y-1.5">
              <Label>Contato destinatário</Label>
              <ContactPicker value={contact} onChange={setContact} />
            </div>
          ) : contact ? (
            <div className="space-y-1.5">
              <Label>Destinatário</Label>
              <ContactPicker value={contact} onChange={() => undefined} disabled />
            </div>
          ) : null}

          {/* Tipo de mensagem */}
          <div className="space-y-1.5">
            <Label>Tipo de conteúdo</Label>
            <div className="grid grid-cols-5 gap-1.5">
              {(
                [
                  { id: "text", label: "Texto", icon: FileText },
                  { id: "image", label: "Imagem", icon: ImageIcon },
                  { id: "document", label: "Doc", icon: Paperclip },
                  { id: "video", label: "Vídeo", icon: Video },
                  { id: "audio", label: "Áudio", icon: Mic },
                ] as const
              ).map((item) => {
                const Icon = item.icon;
                const active = messageType === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      if (item.id !== messageType) {
                        handleRemoveMedia();
                        setMessageType(item.id);
                      }
                    }}
                    className={`flex flex-col items-center justify-center gap-1 rounded-lg border px-2 py-2 text-xs font-medium transition-colors ${
                      active
                        ? "border-primary bg-primary/10 text-primary"
                        : "border-border bg-card text-muted-foreground hover:bg-muted hover:text-foreground"
                    }`}
                  >
                    <Icon className="h-4 w-4" />
                    <span>{item.label}</span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Anexo quando não for texto */}
          {messageType !== "text" ? (
            <div className="space-y-2">
              <Label>Arquivo ({messageType})</Label>
              <input
                ref={fileInputRef}
                type="file"
                accept={ACCEPT_BY_KIND[messageType]}
                className="hidden"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  e.target.value = "";
                  if (file) void handleFilePicked(file, messageType);
                }}
              />
              {mediaUrl ? (
                <div className="flex items-center justify-between gap-3 rounded-lg border border-border bg-muted/40 p-2.5">
                  <div className="flex min-w-0 items-center gap-2.5">
                    {messageType === "image" ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img
                        src={mediaUrl}
                        alt={filename ?? "Anexo"}
                        className="h-12 w-12 shrink-0 rounded object-cover"
                      />
                    ) : (
                      <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded bg-primary/10 text-primary">
                        <Paperclip className="h-4 w-4" />
                      </div>
                    )}
                    <div className="min-w-0">
                      <p className="truncate text-sm font-medium text-foreground">
                        {filename || "Arquivo anexado"}
                      </p>
                      <p className="text-[11px] text-muted-foreground">
                        Pronto para envio agendado
                      </p>
                    </div>
                  </div>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={handleRemoveMedia}
                  >
                    <X className="h-4 w-4" />
                  </Button>
                </div>
              ) : (
                <Button
                  type="button"
                  variant="outline"
                  disabled={uploading}
                  onClick={() => fileInputRef.current?.click()}
                  className="w-full justify-center gap-2 border-dashed py-6"
                >
                  {uploading ? (
                    <>
                      <Loader2 className="h-4 w-4 animate-spin" />
                      Enviando arquivo...
                    </>
                  ) : (
                    <>
                      <Paperclip className="h-4 w-4" />
                      Selecionar arquivo
                    </>
                  )}
                </Button>
              )}
            </div>
          ) : null}

          {/* Texto / Legenda */}
          {messageType !== "audio" ? (
            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <Label htmlFor="schedule-msg-text">
                  {messageType === "text" ? "Mensagem" : "Legenda (opcional)"}
                </Label>
                <span className="text-[11px] text-muted-foreground">
                  {contentText.length}/
                  {messageType === "text" ? TEXT_MESSAGE_MAX : MEDIA_CAPTION_MAX}
                </span>
              </div>
              <Textarea
                id="schedule-msg-text"
                rows={3}
                value={contentText}
                maxLength={
                  messageType === "text" ? TEXT_MESSAGE_MAX : MEDIA_CAPTION_MAX
                }
                onChange={(e) => setContentText(e.target.value)}
                placeholder={
                  messageType === "text"
                    ? "Digite a mensagem que será enviada no WhatsApp..."
                    : "Adicione uma legenda opcional..."
                }
              />
            </div>
          ) : null}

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
