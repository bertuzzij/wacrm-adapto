"use client";

import { useEffect, useMemo, useState } from "react";
import { Bell, CalendarPlus, Loader2, MessageSquare } from "lucide-react";
import { toast } from "sonner";
import { createClient } from "@/lib/supabase/client";
import { useAuth } from "@/hooks/use-auth";
import { useEntitlements } from "@/adapto/entitlements/context";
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
  DEFAULT_TIMEZONE,
  DEFAULT_WHATSAPP_REMINDER_TEMPLATE,
  EVENT_TYPE_META,
  formatReminderOffsetLabel,
  REMINDER_PRESETS_MINUTES,
  renderReminderTemplate,
  toDateTimeLocalValue,
  validateAgendaEventInput,
} from "../rules";
import {
  AGENDA_EVENT_TYPES,
  type AgendaContactSummary,
  type AgendaDealSummary,
  type AgendaEvent,
  type AgendaEventType,
  type AgendaMemberSummary,
} from "../types";
import { ContactPicker } from "./contact-picker";

interface AgendaEventDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  editingEvent?: AgendaEvent | null;
  defaultDate?: Date;
  lockedContact?: AgendaContactSummary | null;
  members?: AgendaMemberSummary[];
  onSaved?: (event: AgendaEvent) => void;
}

const TEMPLATE_TOKENS = [
  { token: "{{nome}}", label: "Nome" },
  { token: "{{titulo}}", label: "Título" },
  { token: "{{data}}", label: "Data" },
  { token: "{{hora}}", label: "Hora" },
] as const;

function defaultStartForDate(seed?: Date): Date {
  const base = seed ? new Date(seed) : new Date(Date.now() + 60 * 60_000);
  if (seed) {
    base.setHours(10, 0, 0, 0);
  } else {
    base.setMinutes(0, 0, 0);
  }
  return base;
}

export function AgendaEventDialog({
  open,
  onOpenChange,
  editingEvent,
  defaultDate,
  lockedContact,
  members: providedMembers,
  onSaved,
}: AgendaEventDialogProps) {
  const { accountId, user } = useAuth();
  const { hasModule } = useEntitlements();
  const pipelinesEnabled = hasModule("pipelines");

  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [eventType, setEventType] = useState<AgendaEventType>("meeting");
  const [startsAtLocal, setStartsAtLocal] = useState("");
  const [endsAtLocal, setEndsAtLocal] = useState("");
  const [allDay, setAllDay] = useState(false);
  const [contact, setContact] = useState<AgendaContactSummary | null>(null);
  const [dealId, setDealId] = useState<string>("");
  const [assignedTo, setAssignedTo] = useState<string>("");

  const [reminderMinutes, setReminderMinutes] = useState<string>("15");
  const [waReminderEnabled, setWaReminderEnabled] = useState(false);
  const [waReminderMinutes, setWaReminderMinutes] = useState<string>("60");
  const [waReminderMessage, setWaReminderMessage] = useState(
    DEFAULT_WHATSAPP_REMINDER_TEMPLATE,
  );

  const [members, setMembers] = useState<AgendaMemberSummary[]>(
    providedMembers ?? [],
  );
  const [contactDeals, setContactDeals] = useState<AgendaDealSummary[]>([]);
  const [saving, setSaving] = useState(false);

  // Carrega lista de membros caso não tenha sido passada
  useEffect(() => {
    if (providedMembers && providedMembers.length > 0) {
      setMembers(providedMembers);
      return;
    }
    if (!open || !accountId) return;
    let cancelled = false;
    const supabase = createClient();
    supabase
      .from("profiles")
      .select("user_id, full_name, email, avatar_url")
      .eq("account_id", accountId)
      .then(({ data }) => {
        if (!cancelled && data) setMembers(data as AgendaMemberSummary[]);
      });
    return () => {
      cancelled = true;
    };
  }, [open, accountId, providedMembers]);

  // Carrega negócios do contato selecionado quando pipelines estiver ativo
  useEffect(() => {
    if (!open || !accountId || !pipelinesEnabled || !contact?.id) {
      setContactDeals([]);
      return;
    }
    let cancelled = false;
    const supabase = createClient();
    supabase
      .from("deals")
      .select("id, title, value, status")
      .eq("account_id", accountId)
      .eq("contact_id", contact.id)
      .order("updated_at", { ascending: false })
      .limit(20)
      .then(({ data }) => {
        if (!cancelled) {
          setContactDeals((data ?? []) as AgendaDealSummary[]);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [open, accountId, pipelinesEnabled, contact?.id]);

  // Inicializa o formulário ao abrir
  useEffect(() => {
    if (!open) return;
    if (editingEvent) {
      setTitle(editingEvent.title);
      setDescription(editingEvent.description ?? "");
      setEventType(editingEvent.event_type);
      setStartsAtLocal(toDateTimeLocalValue(new Date(editingEvent.starts_at)));
      setEndsAtLocal(
        editingEvent.ends_at
          ? toDateTimeLocalValue(new Date(editingEvent.ends_at))
          : "",
      );
      setAllDay(editingEvent.all_day);
      setContact(editingEvent.contact ?? lockedContact ?? null);
      setDealId(editingEvent.deal_id ?? "");
      setAssignedTo(editingEvent.assigned_to ?? user?.id ?? "");
      setReminderMinutes(
        editingEvent.reminder_minutes_before === null
          ? "off"
          : String(editingEvent.reminder_minutes_before),
      );
      setWaReminderEnabled(editingEvent.whatsapp_reminder_enabled);
      setWaReminderMinutes(
        String(editingEvent.whatsapp_reminder_minutes_before ?? 60),
      );
      setWaReminderMessage(
        editingEvent.whatsapp_reminder_message ||
          DEFAULT_WHATSAPP_REMINDER_TEMPLATE,
      );
      return;
    }

    const start = defaultStartForDate(defaultDate);
    const end = new Date(start.getTime() + 60 * 60_000);
    setTitle("");
    setDescription("");
    setEventType("meeting");
    setStartsAtLocal(toDateTimeLocalValue(start));
    setEndsAtLocal(toDateTimeLocalValue(end));
    setAllDay(false);
    setContact(lockedContact ?? null);
    setDealId("");
    setAssignedTo(user?.id ?? "");
    setReminderMinutes("15");
    setWaReminderEnabled(false);
    setWaReminderMinutes("60");
    setWaReminderMessage(DEFAULT_WHATSAPP_REMINDER_TEMPLATE);
  }, [open, editingEvent, defaultDate, lockedContact, user?.id]);

  const liveReminderPreview = useMemo(() => {
    const startDate = startsAtLocal ? new Date(startsAtLocal) : new Date();
    const startsIso = Number.isNaN(startDate.getTime())
      ? new Date().toISOString()
      : startDate.toISOString();
    return renderReminderTemplate(waReminderMessage, {
      contactName: contact?.name,
      title: title || "Nosso compromisso",
      startsAt: startsIso,
      timezone: DEFAULT_TIMEZONE,
    });
  }, [waReminderMessage, contact?.name, title, startsAtLocal]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();

    const startDate = startsAtLocal ? new Date(startsAtLocal) : null;
    if (!startDate || Number.isNaN(startDate.getTime())) {
      toast.error("Informe uma data e hora de início válidas.");
      return;
    }
    const endDate =
      !allDay && endsAtLocal ? new Date(endsAtLocal) : null;

    const payload = {
      title: title.trim(),
      description: description.trim() || null,
      event_type: eventType,
      starts_at: startDate.toISOString(),
      ends_at:
        endDate && !Number.isNaN(endDate.getTime())
          ? endDate.toISOString()
          : null,
      all_day: allDay,
      contact_id: contact?.id ?? null,
      deal_id: dealId || null,
      assigned_to: assignedTo || null,
      reminder_minutes_before:
        reminderMinutes === "off" ? null : Number(reminderMinutes),
      whatsapp_reminder_enabled: waReminderEnabled,
      whatsapp_reminder_minutes_before: waReminderEnabled
        ? Number(waReminderMinutes)
        : null,
      whatsapp_reminder_message: waReminderEnabled
        ? waReminderMessage.trim()
        : null,
    };

    const validation = validateAgendaEventInput(payload);
    if (!validation.ok) {
      toast.error(validation.error);
      return;
    }

    setSaving(true);
    try {
      const url = editingEvent
        ? `/api/adapto/agenda/events/${editingEvent.id}`
        : "/api/adapto/agenda/events";
      const method = editingEvent ? "PATCH" : "POST";

      const res = await fetch(url, {
        method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(json?.error || "Não foi possível salvar o compromisso.");
        return;
      }

      toast.success(
        editingEvent ? "Compromisso atualizado!" : "Compromisso criado na Agenda!",
      );
      onSaved?.(json.event as AgendaEvent);
      onOpenChange(false);
    } catch {
      toast.error("Erro de rede ao salvar compromisso.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[90vh] w-[calc(100%-1.5rem)] max-w-xl flex-col overflow-x-hidden overflow-y-auto sm:max-w-xl">
        <DialogHeader className="min-w-0 pr-8">
          <DialogTitle className="flex items-center gap-2">
            <CalendarPlus className="h-5 w-5 shrink-0 text-primary" />
            <span className="truncate">
              {editingEvent ? "Editar compromisso" : "Novo compromisso"}
            </span>
          </DialogTitle>
        </DialogHeader>

        <form onSubmit={handleSubmit} className="min-w-0 w-full space-y-4">
          {/* Título */}
          <div className="space-y-1.5">
            <Label htmlFor="agenda-event-title">Título</Label>
            <Input
              id="agenda-event-title"
              value={title}
              maxLength={200}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="Ex.: Reunião de apresentação, Retornar orçamento..."
              required
            />
          </div>

          {/* Tipo */}
          <div className="space-y-1.5">
            <Label>Tipo</Label>
            <div className="flex flex-wrap gap-1.5">
              {AGENDA_EVENT_TYPES.map((typeKey) => {
                const meta = EVENT_TYPE_META[typeKey];
                const active = eventType === typeKey;
                return (
                  <button
                    key={typeKey}
                    type="button"
                    onClick={() => setEventType(typeKey)}
                    className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-medium transition-colors ${
                      active
                        ? meta.badgeClass
                        : "border-border bg-card text-muted-foreground hover:bg-muted"
                    }`}
                  >
                    <span className={`h-2 w-2 rounded-full ${meta.dotClass}`} />
                    {meta.label}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Data / Hora */}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="agenda-event-start">Início</Label>
              <Input
                id="agenda-event-start"
                type="datetime-local"
                value={startsAtLocal}
                onChange={(e) => setStartsAtLocal(e.target.value)}
                required
              />
            </div>
            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <Label htmlFor="agenda-event-end">Término</Label>
                <label className="flex cursor-pointer items-center gap-1.5 text-xs text-muted-foreground">
                  <input
                    type="checkbox"
                    checked={allDay}
                    onChange={(e) => setAllDay(e.target.checked)}
                    className="rounded border-input"
                  />
                  Dia inteiro
                </label>
              </div>
              <Input
                id="agenda-event-end"
                type="datetime-local"
                value={endsAtLocal}
                disabled={allDay}
                onChange={(e) => setEndsAtLocal(e.target.value)}
              />
            </div>
          </div>

          {/* Contato + Negócio */}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label>Contato (opcional)</Label>
              <ContactPicker
                value={contact}
                onChange={(c) => {
                  setContact(c);
                  setDealId("");
                  if (!c) setWaReminderEnabled(false);
                }}
                disabled={Boolean(lockedContact)}
              />
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="agenda-event-assignee">Responsável</Label>
              <select
                id="agenda-event-assignee"
                value={assignedTo}
                onChange={(e) => setAssignedTo(e.target.value)}
                className="h-9 w-full rounded-md border border-input bg-card px-3 text-sm text-foreground outline-none focus:border-primary"
              >
                <option value="">Toda a equipe</option>
                {members.map((m) => (
                  <option key={m.user_id} value={m.user_id}>
                    {m.full_name || m.email || m.user_id}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {pipelinesEnabled && contact && contactDeals.length > 0 ? (
            <div className="space-y-1.5">
              <Label htmlFor="agenda-event-deal">
                Negócio vinculado (opcional)
              </Label>
              <select
                id="agenda-event-deal"
                value={dealId}
                onChange={(e) => setDealId(e.target.value)}
                className="h-9 w-full rounded-md border border-input bg-card px-3 text-sm text-foreground outline-none focus:border-primary"
              >
                <option value="">Nenhum negócio</option>
                {contactDeals.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.title}
                  </option>
                ))}
              </select>
            </div>
          ) : null}

          {/* Descrição */}
          <div className="space-y-1.5">
            <Label htmlFor="agenda-event-desc">Observações (opcional)</Label>
            <Textarea
              id="agenda-event-desc"
              rows={2}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Detalhes do compromisso, endereço, pauta..."
            />
          </div>

          {/* Lembrete interno / Push */}
          <div className="space-y-2 rounded-lg border border-border bg-muted/20 p-3">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-sm font-medium text-foreground">
                <Bell className="h-4 w-4 text-primary" />
                Lembrete para a equipe (CRM + Push)
              </div>
              <select
                value={reminderMinutes}
                onChange={(e) => setReminderMinutes(e.target.value)}
                className="h-8 rounded-md border border-input bg-card px-2.5 text-xs text-foreground outline-none focus:border-primary"
              >
                <option value="off">Desativado</option>
                {REMINDER_PRESETS_MINUTES.map((mins) => (
                  <option key={mins} value={String(mins)}>
                    {formatReminderOffsetLabel(mins)}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {/* Lembrete automático no WhatsApp do cliente */}
          <div className="space-y-3 rounded-lg border border-border bg-muted/20 p-3">
            <div className="flex items-start justify-between gap-3">
              <div className="space-y-0.5">
                <div className="flex items-center gap-2 text-sm font-medium text-foreground">
                  <MessageSquare className="h-4 w-4 text-emerald-500" />
                  Lembrete automático no WhatsApp do cliente
                </div>
                <p className="text-xs text-muted-foreground">
                  {contact
                    ? "Envia uma mensagem automática antes do compromisso."
                    : "Selecione um contato acima para habilitar o lembrete no WhatsApp."}
                </p>
              </div>
              <Switch
                checked={waReminderEnabled}
                disabled={!contact}
                onCheckedChange={setWaReminderEnabled}
              />
            </div>

            {waReminderEnabled && contact ? (
              <div className="space-y-2.5 border-t border-border pt-3">
                <div className="flex items-center justify-between gap-2">
                  <Label className="text-xs text-muted-foreground">
                    Enviar lembrete ao cliente
                  </Label>
                  <select
                    value={waReminderMinutes}
                    onChange={(e) => setWaReminderMinutes(e.target.value)}
                    className="h-8 rounded-md border border-input bg-card px-2.5 text-xs text-foreground outline-none focus:border-primary"
                  >
                    {REMINDER_PRESETS_MINUTES.map((mins) => (
                      <option key={mins} value={String(mins)}>
                        {formatReminderOffsetLabel(mins)}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="space-y-1">
                  <div className="flex flex-wrap items-center justify-between gap-1">
                    <Label
                      htmlFor="agenda-wa-msg"
                      className="text-xs text-muted-foreground"
                    >
                      Texto do lembrete
                    </Label>
                    <div className="flex flex-wrap gap-1">
                      {TEMPLATE_TOKENS.map((tk) => (
                        <button
                          key={tk.token}
                          type="button"
                          onClick={() =>
                            setWaReminderMessage((prev) =>
                              prev ? `${prev} ${tk.token}` : tk.token,
                            )
                          }
                          className="rounded border border-border bg-card px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground hover:border-primary/50 hover:text-primary"
                        >
                          +{tk.label}
                        </button>
                      ))}
                    </div>
                  </div>
                  <Textarea
                    id="agenda-wa-msg"
                    rows={2}
                    value={waReminderMessage}
                    onChange={(e) => setWaReminderMessage(e.target.value)}
                  />
                </div>

                <div className="rounded-md border border-emerald-500/20 bg-emerald-500/5 px-2.5 py-2 text-xs text-foreground">
                  <span className="font-medium text-emerald-600 dark:text-emerald-400">
                    Prévia:{" "}
                  </span>
                  {liveReminderPreview}
                </div>
              </div>
            ) : null}
          </div>

          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => onOpenChange(false)}
              disabled={saving}
            >
              Cancelar
            </Button>
            <Button type="submit" disabled={saving}>
              {saving ? (
                <>
                  <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />
                  Salvando...
                </>
              ) : editingEvent ? (
                "Salvar alterações"
              ) : (
                "Criar compromisso"
              )}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
