"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useSearchParams } from "next/navigation";
import {
  addDays,
  addMonths,
  addWeeks,
  endOfDay,
  endOfMonth,
  endOfWeek,
  format,
  isSameDay,
  isSameMonth,
  startOfDay,
  startOfMonth,
  startOfWeek,
  subDays,
  subMonths,
  subWeeks,
} from "date-fns";
import { ptBR } from "date-fns/locale";
import {
  AlertTriangle,
  CalendarClock,
  CalendarDays,
  CalendarPlus,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clock,
  List,
  ListChecks,
  Loader2,
  Paperclip,
  Repeat,
  Search,
} from "lucide-react";
import { useAuth } from "@/hooks/use-auth";
import { useCan } from "@/hooks/use-can";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import {
  buildMonthGrid,
  buildWeekDays,
  EVENT_TYPE_META,
  groupFeedItemsByDay,
  normalizeScheduledAttachments,
  toDateKey,
} from "../rules";
import type {
  AgendaCalendarView,
  AgendaEvent,
  AgendaFeedItem,
  AgendaMemberSummary,
  ScheduledMessage,
} from "../types";
import { useAgendaRealtime } from "../hooks/use-agenda-realtime";
import { useTasksRealtime } from "@/adapto/tasks/hooks/use-tasks-realtime";
import { TASK_TYPE_META, isTaskOpenStatus } from "@/adapto/tasks/rules";
import type { Task } from "@/adapto/tasks/types";
import { TaskDialog } from "@/adapto/tasks/components/task-dialog";
import { TaskDetailDialog } from "@/adapto/tasks/components/task-detail-dialog";
import { AgendaEventDialog } from "./agenda-event-dialog";
import { ScheduleMessageDialog } from "./schedule-message-dialog";
import { AgendaItemDetailDialog } from "./agenda-item-detail-dialog";

type KindFilter = "all" | "events" | "tasks" | "messages";
type StatusFilter = "active" | "completed" | "attention" | "all";

const WEEKDAY_LABELS = ["Dom", "Seg", "Ter", "Qua", "Qui", "Sex", "Sáb"];

export function AgendaWorkspace() {
  const { accountId } = useAuth();
  const canEdit = useCan("send-messages");
  const searchParams = useSearchParams();
  const deepLinkedEventId = searchParams.get("event");

  const [view, setView] = useState<AgendaCalendarView>("month");
  const [anchorDate, setAnchorDate] = useState<Date>(() => new Date());
  const [kindFilter, setKindFilter] = useState<KindFilter>("all");
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("all");
  const [assigneeFilter, setAssigneeFilter] = useState<string>("all");
  const [searchQuery, setSearchQuery] = useState("");

  const [events, setEvents] = useState<AgendaEvent[]>([]);
  const [messages, setMessages] = useState<ScheduledMessage[]>([]);
  const [tasks, setTasks] = useState<Task[]>([]);
  const [members, setMembers] = useState<AgendaMemberSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Modais
  const [eventDialogOpen, setEventDialogOpen] = useState(false);
  const [editingEvent, setEditingEvent] = useState<AgendaEvent | null>(null);
  const [seedDate, setSeedDate] = useState<Date | undefined>(undefined);

  const [messageDialogOpen, setMessageDialogOpen] = useState(false);
  const [editingMessage, setEditingMessage] =
    useState<ScheduledMessage | null>(null);

  const [taskDialogOpen, setTaskDialogOpen] = useState(false);
  const [editingTask, setEditingTask] = useState<Task | null>(null);
  const [selectedTask, setSelectedTask] = useState<Task | null>(null);

  const [selectedItem, setSelectedItem] = useState<AgendaFeedItem | null>(null);

  // Calcula janela de busca conforme a visão atual
  const range = useMemo(() => {
    if (view === "month") {
      const monthStart = startOfMonth(anchorDate);
      const monthEnd = endOfMonth(anchorDate);
      return {
        from: startOfWeek(monthStart, { weekStartsOn: 0 }),
        to: endOfWeek(monthEnd, { weekStartsOn: 0 }),
      };
    }
    if (view === "week") {
      return {
        from: startOfWeek(anchorDate, { weekStartsOn: 0 }),
        to: endOfWeek(anchorDate, { weekStartsOn: 0 }),
      };
    }
    if (view === "day") {
      return {
        from: startOfDay(anchorDate),
        to: endOfDay(anchorDate),
      };
    }
    // Lista: 7 dias atrás até 60 dias à frente
    return {
      from: startOfDay(subDays(anchorDate, 7)),
      to: endOfDay(addDays(anchorDate, 60)),
    };
  }, [view, anchorDate]);

  const loadData = useCallback(async () => {
    if (!accountId) return;
    setError(null);
    const qs = new URLSearchParams({
      from: range.from.toISOString(),
      to: range.to.toISOString(),
    });
    try {
      const [evRes, msgRes, taskRes] = await Promise.all([
        fetch(`/api/adapto/agenda/events?${qs.toString()}`),
        fetch(`/api/adapto/agenda/messages?${qs.toString()}`),
        fetch(`/api/adapto/tasks?${qs.toString()}`),
      ]);
      const evJson = await evRes.json().catch(() => ({}));
      const msgJson = await msgRes.json().catch(() => ({}));
      const taskJson = await taskRes.json().catch(() => ({}));

      if (!evRes.ok) {
        setError(evJson?.error || "Falha ao carregar compromissos.");
        return;
      }
      if (!msgRes.ok) {
        setError(msgJson?.error || "Falha ao carregar mensagens agendadas.");
        return;
      }

      setEvents((evJson.events ?? []) as AgendaEvent[]);
      setMembers((evJson.members ?? []) as AgendaMemberSummary[]);
      setMessages((msgJson.messages ?? []) as ScheduledMessage[]);
      if (taskRes.ok) {
        const fetchedTasks = (taskJson.tasks ?? []) as Task[];
        setTasks(fetchedTasks);
        setSelectedTask((prev) =>
          prev ? (fetchedTasks.find((t) => t.id === prev.id) ?? null) : null,
        );
      }
    } catch {
      setError("Erro de rede ao carregar a Agenda.");
    } finally {
      setLoading(false);
    }
  }, [accountId, range]);

  useEffect(() => {
    setLoading(true);
    void loadData();
  }, [loadData]);

  useAgendaRealtime({
    accountId,
    events: true,
    messages: true,
    onChanged: loadData,
  });

  useTasksRealtime({
    accountId,
    onChanged: loadData,
  });

  // Abre automaticamente o compromisso vindo de link de notificação/Push (?event=...)
  useEffect(() => {
    if (!deepLinkedEventId || events.length === 0) return;
    const match = events.find((e) => e.id === deepLinkedEventId);
    if (match) {
      setSelectedItem({
        kind: "event",
        id: match.id,
        timestamp: match.starts_at,
        event: match,
      });
    }
  }, [deepLinkedEventId, events]);

  // Feed unificado com filtros aplicados
  const feedItems = useMemo<AgendaFeedItem[]>(() => {
    const q = searchQuery.trim().toLowerCase();
    const list: AgendaFeedItem[] = [];

    if (kindFilter === "all" || kindFilter === "events") {
      for (const ev of events) {
        if (assigneeFilter !== "all" && ev.assigned_to !== assigneeFilter) {
          continue;
        }
        if (statusFilter === "active" && ev.status !== "scheduled") continue;
        if (statusFilter === "completed" && ev.status !== "completed") continue;
        if (
          statusFilter === "attention" &&
          !(
            (ev.status === "scheduled" &&
              new Date(ev.starts_at).getTime() < Date.now()) ||
            ev.whatsapp_reminder_status === "failed"
          )
        ) {
          continue;
        }
        if (q) {
          const hay = [
            ev.title,
            ev.description ?? "",
            ev.contact?.name ?? "",
            ev.contact?.phone ?? "",
            ev.deal?.title ?? "",
          ]
            .join(" ")
            .toLowerCase();
          if (!hay.includes(q)) continue;
        }
        list.push({
          kind: "event",
          id: ev.id,
          timestamp: ev.starts_at,
          event: ev,
        });
      }
    }

    if (kindFilter === "all" || kindFilter === "messages") {
      for (const msg of messages) {
        if (assigneeFilter !== "all" && msg.created_by !== assigneeFilter) {
          continue;
        }
        if (
          statusFilter === "active" &&
          msg.status !== "pending" &&
          msg.status !== "sending"
        ) {
          continue;
        }
        if (statusFilter === "completed" && msg.status !== "sent") continue;
        if (statusFilter === "attention" && msg.status !== "failed") continue;

        if (q) {
          const hay = [
            msg.content_text ?? "",
            msg.filename ?? "",
            msg.contact?.name ?? "",
            msg.contact?.phone ?? "",
          ]
            .join(" ")
            .toLowerCase();
          if (!hay.includes(q)) continue;
        }
        list.push({
          kind: "message",
          id: msg.id,
          timestamp: msg.scheduled_for,
          message: msg,
        });
      }
    }

    if (kindFilter === "all" || kindFilter === "tasks") {
      for (const task of tasks) {
        if (!task.due_at) continue;
        if (assigneeFilter !== "all" && task.assigned_to !== assigneeFilter) {
          continue;
        }
        if (statusFilter === "active" && !isTaskOpenStatus(task.status)) continue;
        if (statusFilter === "completed" && task.status !== "completed") continue;
        if (
          statusFilter === "attention" &&
          !(
            isTaskOpenStatus(task.status) &&
            new Date(task.due_at).getTime() < Date.now()
          )
        ) {
          continue;
        }
        if (q) {
          const hay = [
            task.title,
            task.description ?? "",
            task.contact?.name ?? "",
            task.contact?.phone ?? "",
            task.target_contact?.name ?? "",
          ]
            .join(" ")
            .toLowerCase();
          if (!hay.includes(q)) continue;
        }
        list.push({
          kind: "task",
          id: task.id,
          timestamp: task.due_at,
          task,
        });
      }
    }

    return list.sort(
      (a, b) => new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime(),
    );
  }, [events, messages, tasks, kindFilter, statusFilter, assigneeFilter, searchQuery]);

  const itemsByDay = useMemo(() => groupFeedItemsByDay(feedItems), [feedItems]);

  // KPIs rápidos
  const kpis = useMemo(() => {
    const today = new Date();
    const todayEvents = events.filter(
      (e) => e.status === "scheduled" && isSameDay(new Date(e.starts_at), today),
    ).length;
    const pendingMessages = messages.filter(
      (m) => m.status === "pending" || m.status === "sending",
    ).length;
    const sentMessages = messages.filter((m) => m.status === "sent").length;
    const failedCount =
      messages.filter((m) => m.status === "failed").length +
      events.filter((e) => e.whatsapp_reminder_status === "failed").length;
    return { todayEvents, pendingMessages, sentMessages, failedCount };
  }, [events, messages]);

  const handleNavigate = (dir: -1 | 0 | 1) => {
    if (dir === 0) {
      setAnchorDate(new Date());
      return;
    }
    if (view === "month") {
      setAnchorDate((d) => (dir === 1 ? addMonths(d, 1) : subMonths(d, 1)));
    } else if (view === "week") {
      setAnchorDate((d) => (dir === 1 ? addWeeks(d, 1) : subWeeks(d, 1)));
    } else {
      setAnchorDate((d) => (dir === 1 ? addDays(d, 1) : subDays(d, 1)));
    }
  };

  const rangeHeading = useMemo(() => {
    if (view === "month") {
      return format(anchorDate, "MMMM 'de' yyyy", { locale: ptBR });
    }
    if (view === "week") {
      const ws = startOfWeek(anchorDate, { weekStartsOn: 0 });
      const we = endOfWeek(anchorDate, { weekStartsOn: 0 });
      return `${format(ws, "dd MMM", { locale: ptBR })} – ${format(we, "dd MMM yyyy", { locale: ptBR })}`;
    }
    if (view === "day") {
      return format(anchorDate, "EEEE, dd 'de' MMMM 'de' yyyy", {
        locale: ptBR,
      });
    }
    return "Próximos agendamentos";
  }, [view, anchorDate]);

  const openNewEvent = (date?: Date) => {
    setEditingEvent(null);
    setSeedDate(date);
    setEventDialogOpen(true);
  };

  const openNewMessage = (date?: Date) => {
    setEditingMessage(null);
    setSeedDate(date);
    setMessageDialogOpen(true);
  };

  const renderCompactPill = (item: AgendaFeedItem) => {
    const timeLabel = format(new Date(item.timestamp), "HH:mm");
    if (item.kind === "event") {
      const ev = item.event;
      const meta = EVENT_TYPE_META[ev.event_type];
      const muted = ev.status !== "scheduled";
      return (
        <button
          key={`ev-${ev.id}`}
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            setSelectedItem(item);
          }}
          className={cn(
            "flex w-full items-center gap-1.5 truncate rounded-md border px-1.5 py-0.5 text-left text-[11px] font-medium transition-colors hover:brightness-95",
            muted
              ? "border-border bg-muted/60 text-muted-foreground line-through"
              : meta.badgeClass,
          )}
          title={`${timeLabel} · ${ev.title}`}
        >
          <span className={cn("h-1.5 w-1.5 shrink-0 rounded-full", meta.dotClass)} />
          <span className="shrink-0 opacity-80">{timeLabel}</span>
          <span className="truncate">{ev.title}</span>
        </button>
      );
    }

    if (item.kind === "task") {
      const task = item.task;
      const meta = TASK_TYPE_META[task.task_type];
      const muted = !isTaskOpenStatus(task.status);
      return (
        <button
          key={`task-${task.id}`}
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            setSelectedTask(task);
          }}
          className={cn(
            "flex w-full items-center gap-1 truncate rounded-md border px-1.5 py-0.5 text-left text-[11px] font-medium transition-colors hover:brightness-95",
            muted
              ? "border-border bg-muted/60 text-muted-foreground line-through"
              : meta.badgeClass,
          )}
          title={`${timeLabel} · Tarefa: ${task.title}`}
        >
          <ListChecks className="h-3 w-3 shrink-0" />
          <span className="shrink-0 opacity-80">{timeLabel}</span>
          <span className="truncate">{task.title}</span>
        </button>
      );
    }

    const msg = item.message;
    const isFailed = msg.status === "failed";
    const isSent = msg.status === "sent";
    const isCancelled = msg.status === "cancelled";
    const contactName =
      msg.contact?.name || msg.contact?.phone || "Contato";
    return (
      <button
        key={`msg-${msg.id}`}
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          setSelectedItem(item);
        }}
        className={cn(
          "flex w-full items-center gap-1 truncate rounded-md border px-1.5 py-0.5 text-left text-[11px] font-medium transition-colors hover:brightness-95",
          isFailed
            ? "border-destructive/40 bg-destructive/10 text-destructive"
            : isSent
              ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400"
              : isCancelled
                ? "border-border bg-muted/60 text-muted-foreground line-through"
                : "border-indigo-500/30 bg-indigo-500/10 text-indigo-600 dark:text-indigo-400",
        )}
        title={`${timeLabel} · Mensagem para ${contactName}`}
      >
        <CalendarClock className="h-3 w-3 shrink-0" />
        <span className="shrink-0 opacity-80">{timeLabel}</span>
        <span className="truncate">{contactName}</span>
        {msg.recurrence !== "none" ? (
          <Repeat className="ml-auto h-2.5 w-2.5 shrink-0 opacity-75" />
        ) : null}
      </button>
    );
  };

  const renderDetailedRow = (item: AgendaFeedItem) => {
    const timeLabel = format(new Date(item.timestamp), "HH:mm");
    const dateLabel = format(new Date(item.timestamp), "dd/MM", { locale: ptBR });

    if (item.kind === "event") {
      const ev = item.event;
      const meta = EVENT_TYPE_META[ev.event_type];
      return (
        <button
          key={`ev-row-${ev.id}`}
          type="button"
          onClick={() => setSelectedItem(item)}
          className="flex w-full items-start gap-3 rounded-xl border border-border bg-card p-3.5 text-left transition-colors hover:border-primary/40 hover:bg-muted/30"
        >
          <div className="flex w-14 shrink-0 flex-col items-center rounded-lg bg-muted/60 py-1.5 text-center">
            <span className="text-[11px] font-medium text-muted-foreground">
              {dateLabel}
            </span>
            <span className="text-sm font-semibold text-foreground">
              {ev.all_day ? "Dia" : timeLabel}
            </span>
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-1.5">
              <span
                className={cn(
                  "inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-medium",
                  meta.badgeClass,
                )}
              >
                <span className={cn("h-1.5 w-1.5 rounded-full", meta.dotClass)} />
                {meta.label}
              </span>
              {ev.status === "completed" ? (
                <span className="inline-flex items-center gap-1 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 text-[10px] font-medium text-emerald-600 dark:text-emerald-400">
                  <CheckCircle2 className="h-3 w-3" />
                  Concluído
                </span>
              ) : ev.status === "cancelled" ? (
                <span className="rounded-full border border-border bg-muted px-2 py-0.5 text-[10px] text-muted-foreground">
                  Cancelado
                </span>
              ) : null}
              {ev.whatsapp_reminder_enabled ? (
                <span className="rounded-full border border-emerald-500/20 bg-emerald-500/5 px-2 py-0.5 text-[10px] text-emerald-600 dark:text-emerald-400">
                  Lembrete WhatsApp
                </span>
              ) : null}
            </div>
            <p
              className={cn(
                "mt-1 text-sm font-semibold text-foreground",
                ev.status !== "scheduled" && "line-through opacity-70",
              )}
            >
              {ev.title}
            </p>
            <div className="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-muted-foreground">
              {ev.contact ? (
                <span>{ev.contact.name || ev.contact.phone}</span>
              ) : null}
              {ev.deal ? <span>Negócio: {ev.deal.title}</span> : null}
              {ev.assignee ? (
                <span>Resp.: {ev.assignee.full_name || ev.assignee.email}</span>
              ) : null}
            </div>
          </div>
        </button>
      );
    }

    if (item.kind === "task") {
      const task = item.task;
      const meta = TASK_TYPE_META[task.task_type];
      const isDone = task.status === "completed";
      return (
        <button
          key={`task-row-${task.id}`}
          type="button"
          onClick={() => setSelectedTask(task)}
          className="flex w-full items-start gap-3 rounded-xl border border-border bg-card p-3.5 text-left transition-colors hover:border-primary/40 hover:bg-muted/30"
        >
          <div className="flex w-14 shrink-0 flex-col items-center rounded-lg bg-primary/10 py-1.5 text-center text-primary">
            <span className="text-[11px] font-medium opacity-80">{dateLabel}</span>
            <span className="text-sm font-semibold">{timeLabel}</span>
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-1.5">
              <span
                className={cn(
                  "inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-medium",
                  meta.badgeClass,
                )}
              >
                <ListChecks className="h-3 w-3" />
                Tarefa · {meta.label}
              </span>
              {isDone ? (
                <span className="inline-flex items-center gap-1 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 text-[10px] font-medium text-emerald-600 dark:text-emerald-400">
                  <CheckCircle2 className="h-3 w-3" />
                  Concluída
                </span>
              ) : null}
            </div>
            <p
              className={cn(
                "mt-1 text-sm font-semibold text-foreground",
                !isTaskOpenStatus(task.status) && "line-through opacity-70",
              )}
            >
              {task.title}
            </p>
            <div className="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-muted-foreground">
              {task.contact ? (
                <span>{task.contact.name || task.contact.phone}</span>
              ) : null}
              {task.target_contact ? (
                <span>
                  → {task.target_contact.name || task.target_contact.phone}
                </span>
              ) : null}
              {task.assignee ? (
                <span>Resp.: {task.assignee.full_name || task.assignee.email}</span>
              ) : null}
            </div>
          </div>
        </button>
      );
    }

    const msg = item.message;
    const contactLabel =
      msg.contact?.name || msg.contact?.phone || "Contato";
    return (
      <button
        key={`msg-row-${msg.id}`}
        type="button"
        onClick={() => setSelectedItem(item)}
        className="flex w-full items-start gap-3 rounded-xl border border-border bg-card p-3.5 text-left transition-colors hover:border-primary/40 hover:bg-muted/30"
      >
        <div className="flex w-14 shrink-0 flex-col items-center rounded-lg bg-indigo-500/10 py-1.5 text-center text-indigo-600 dark:text-indigo-400">
          <span className="text-[11px] font-medium opacity-80">{dateLabel}</span>
          <span className="text-sm font-semibold">{timeLabel}</span>
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="inline-flex items-center gap-1 rounded-full border border-indigo-500/30 bg-indigo-500/10 px-2 py-0.5 text-[10px] font-medium text-indigo-600 dark:text-indigo-400">
              <CalendarClock className="h-3 w-3" />
              Mensagem agendada
            </span>
            <span
              className={cn(
                "rounded-full border px-2 py-0.5 text-[10px] font-medium",
                msg.status === "sent"
                  ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400"
                  : msg.status === "failed"
                    ? "border-destructive/30 bg-destructive/10 text-destructive"
                    : msg.status === "cancelled"
                      ? "border-border bg-muted text-muted-foreground"
                      : "border-primary/30 bg-primary/10 text-primary",
              )}
            >
              {msg.status === "pending"
                ? "Pendente"
                : msg.status === "sending"
                  ? "Enviando"
                  : msg.status === "sent"
                    ? "Enviada"
                    : msg.status === "failed"
                      ? "Falhou"
                      : "Cancelada"}
            </span>
            {msg.recurrence !== "none" ? (
              <span className="inline-flex items-center gap-1 rounded-full border border-border bg-muted/50 px-2 py-0.5 text-[10px] text-muted-foreground">
                <Repeat className="h-2.5 w-2.5" />
                Recorrente
              </span>
            ) : null}
            {(() => {
              const atts = normalizeScheduledAttachments(msg);
              if (atts.length === 0) return null;
              return (
                <span className="inline-flex items-center gap-1 rounded-full border border-border bg-muted/50 px-2 py-0.5 text-[10px] text-muted-foreground">
                  <Paperclip className="h-2.5 w-2.5" />
                  {atts.length === 1 ? atts[0].kind : `${atts.length} anexos`}
                </span>
              );
            })()}
          </div>
          <p className="mt-1 text-sm font-semibold text-foreground">
            {contactLabel}
          </p>
          <p className="mt-0.5 line-clamp-2 text-xs text-muted-foreground">
            {msg.content_text || msg.filename || `[${msg.message_type}]`}
          </p>
          {msg.error_message ? (
            <p className="mt-1 flex items-center gap-1 text-xs text-destructive">
              <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
              {msg.error_message}
            </p>
          ) : null}
        </div>
      </button>
    );
  };

  const monthDays = useMemo(
    () => buildMonthGrid(anchorDate.getFullYear(), anchorDate.getMonth()),
    [anchorDate],
  );
  const weekDays = useMemo(() => buildWeekDays(anchorDate), [anchorDate]);
  const today = new Date();

  return (
    <div className="space-y-5">
      {/* Cabeçalho e ações */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-2xl font-bold text-foreground">Agenda</h1>
          <p className="mt-0.5 text-sm text-muted-foreground">
            Compromissos, retornos e envios agendados de WhatsApp em um só lugar.
          </p>
        </div>

        {canEdit ? (
          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="outline"
              size="sm"
              onClick={() => openNewMessage()}
              className="gap-1.5"
            >
              <CalendarClock className="h-4 w-4 text-primary" />
              Agendar mensagem
            </Button>
            <Button
              size="sm"
              onClick={() => openNewEvent()}
              className="gap-1.5"
            >
              <CalendarPlus className="h-4 w-4" />
              Novo compromisso
            </Button>
          </div>
        ) : null}
      </div>

      {/* KPIs rápidos */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <div className="rounded-xl border border-border bg-card p-3.5">
          <div className="flex items-center justify-between text-xs text-muted-foreground">
            <span>Compromissos hoje</span>
            <CalendarDays className="h-4 w-4 text-primary" />
          </div>
          <p className="mt-1.5 text-2xl font-bold text-foreground">
            {kpis.todayEvents}
          </p>
        </div>
        <div className="rounded-xl border border-border bg-card p-3.5">
          <div className="flex items-center justify-between text-xs text-muted-foreground">
            <span>Mensagens pendentes</span>
            <Clock className="h-4 w-4 text-indigo-500" />
          </div>
          <p className="mt-1.5 text-2xl font-bold text-foreground">
            {kpis.pendingMessages}
          </p>
        </div>
        <div className="rounded-xl border border-border bg-card p-3.5">
          <div className="flex items-center justify-between text-xs text-muted-foreground">
            <span>Enviadas no período</span>
            <CheckCircle2 className="h-4 w-4 text-emerald-500" />
          </div>
          <p className="mt-1.5 text-2xl font-bold text-foreground">
            {kpis.sentMessages}
          </p>
        </div>
        <button
          type="button"
          onClick={() =>
            setStatusFilter((prev) =>
              prev === "attention" ? "all" : "attention",
            )
          }
          className={cn(
            "rounded-xl border bg-card p-3.5 text-left transition-colors",
            kpis.failedCount > 0
              ? "border-destructive/40 hover:bg-destructive/5"
              : "border-border hover:bg-muted/30",
          )}
        >
          <div className="flex items-center justify-between text-xs text-muted-foreground">
            <span>Falhas / Atenção</span>
            <AlertTriangle
              className={cn(
                "h-4 w-4",
                kpis.failedCount > 0
                  ? "text-destructive"
                  : "text-muted-foreground",
              )}
            />
          </div>
          <p
            className={cn(
              "mt-1.5 text-2xl font-bold",
              kpis.failedCount > 0 ? "text-destructive" : "text-foreground",
            )}
          >
            {kpis.failedCount}
          </p>
        </button>
      </div>

      {/* Barra de navegação + visões + filtros */}
      <div className="flex flex-col gap-3 rounded-xl border border-border bg-card p-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          {/* Navegação de data */}
          <div className="flex items-center gap-2">
            <div className="inline-flex items-center rounded-lg border border-border bg-background p-0.5">
              <Button
                variant="ghost"
                size="sm"
                className="h-7 w-7 p-0"
                onClick={() => handleNavigate(-1)}
                aria-label="Período anterior"
              >
                <ChevronLeft className="h-4 w-4" />
              </Button>
              <Button
                variant="ghost"
                size="sm"
                className="h-7 px-2.5 text-xs"
                onClick={() => handleNavigate(0)}
              >
                Hoje
              </Button>
              <Button
                variant="ghost"
                size="sm"
                className="h-7 w-7 p-0"
                onClick={() => handleNavigate(1)}
                aria-label="Próximo período"
              >
                <ChevronRight className="h-4 w-4" />
              </Button>
            </div>
            <h2 className="text-sm font-semibold capitalize text-foreground sm:text-base">
              {rangeHeading}
            </h2>
          </div>

          {/* Seletor de visão */}
          <div className="inline-flex rounded-lg border border-border bg-muted/40 p-0.5">
            {(
              [
                { id: "month", label: "Mês" },
                { id: "week", label: "Semana" },
                { id: "day", label: "Dia" },
                { id: "list", label: "Lista" },
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setView(tab.id)}
                className={cn(
                  "rounded-md px-3 py-1 text-xs font-medium transition-colors",
                  view === tab.id
                    ? "bg-card text-foreground shadow-sm"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                {tab.label}
              </button>
            ))}
          </div>
        </div>

        {/* Filtros secundários */}
        <div className="flex flex-wrap items-center gap-2 border-t border-border pt-2.5">
          <div className="relative min-w-48 flex-1">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Filtrar por contato, título ou texto..."
              className="h-8 pl-8 text-xs"
            />
          </div>

          <select
            value={kindFilter}
            onChange={(e) => setKindFilter(e.target.value as KindFilter)}
            className="h-8 rounded-md border border-input bg-background px-2.5 text-xs text-foreground outline-none focus:border-primary"
          >
            <option value="all">Tudo (Compromissos + Tarefas + Mensagens)</option>
            <option value="events">Somente compromissos</option>
            <option value="tasks">Somente tarefas</option>
            <option value="messages">Somente mensagens agendadas</option>
          </select>

          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value as StatusFilter)}
            className="h-8 rounded-md border border-input bg-background px-2.5 text-xs text-foreground outline-none focus:border-primary"
          >
            <option value="all">Todos os status</option>
            <option value="active">Pendentes / Agendados</option>
            <option value="completed">Concluídos / Enviados</option>
            <option value="attention">Falhas / Atrasados</option>
          </select>

          {members.length > 1 ? (
            <select
              value={assigneeFilter}
              onChange={(e) => setAssigneeFilter(e.target.value)}
              className="h-8 rounded-md border border-input bg-background px-2.5 text-xs text-foreground outline-none focus:border-primary"
            >
              <option value="all">Todos os responsáveis</option>
              {members.map((m) => (
                <option key={m.user_id} value={m.user_id}>
                  {m.full_name || m.email}
                </option>
              ))}
            </select>
          ) : null}
        </div>
      </div>

      {/* Conteúdo principal */}
      {error ? (
        <div className="flex flex-col items-center justify-center gap-2 rounded-xl border border-destructive/30 bg-destructive/5 py-12">
          <p className="text-sm text-destructive">{error}</p>
          <Button variant="outline" size="sm" onClick={() => void loadData()}>
            Tentar novamente
          </Button>
        </div>
      ) : loading ? (
        <div className="flex h-64 items-center justify-center rounded-xl border border-border bg-card">
          <Loader2 className="h-6 w-6 animate-spin text-primary" />
        </div>
      ) : view === "month" ? (
        <div className="overflow-hidden rounded-xl border border-border bg-card">
          <div className="grid grid-cols-7 border-b border-border bg-muted/40">
            {WEEKDAY_LABELS.map((day) => (
              <div
                key={day}
                className="px-2 py-2 text-center text-xs font-semibold text-muted-foreground"
              >
                {day}
              </div>
            ))}
          </div>
          <div className="grid grid-cols-7 divide-x divide-y divide-border">
            {monthDays.map((day) => {
              const key = toDateKey(day);
              const dayItems = itemsByDay.get(key) ?? [];
              const inCurrentMonth = isSameMonth(day, anchorDate);
              const isToday = isSameDay(day, today);
              return (
                <div
                  key={key}
                  onClick={() => {
                    if (canEdit) openNewEvent(day);
                  }}
                  className={cn(
                    "min-h-28 p-1.5 transition-colors sm:min-h-32 sm:p-2",
                    !inCurrentMonth && "bg-muted/20 text-muted-foreground/60",
                    canEdit && "cursor-pointer hover:bg-muted/30",
                  )}
                >
                  <div className="mb-1 flex items-center justify-between">
                    <span
                      className={cn(
                        "flex h-6 w-6 items-center justify-center rounded-full text-xs font-medium",
                        isToday
                          ? "bg-primary font-semibold text-primary-foreground"
                          : "text-foreground",
                      )}
                    >
                      {day.getDate()}
                    </span>
                    {dayItems.length > 0 ? (
                      <span className="text-[10px] text-muted-foreground">
                        {dayItems.length}
                      </span>
                    ) : null}
                  </div>
                  <div className="space-y-1">
                    {dayItems.slice(0, 3).map(renderCompactPill)}
                    {dayItems.length > 3 ? (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          setAnchorDate(day);
                          setView("day");
                        }}
                        className="w-full px-1 text-left text-[10px] font-medium text-primary hover:underline"
                      >
                        +{dayItems.length - 3} mais
                      </button>
                    ) : null}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      ) : view === "week" ? (
        <div className="grid grid-cols-1 gap-3 md:grid-cols-7">
          {weekDays.map((day) => {
            const key = toDateKey(day);
            const dayItems = itemsByDay.get(key) ?? [];
            const isToday = isSameDay(day, today);
            return (
              <div
                key={key}
                className={cn(
                  "flex min-h-64 flex-col rounded-xl border bg-card",
                  isToday ? "border-primary/60" : "border-border",
                )}
              >
                <div
                  className={cn(
                    "flex items-center justify-between border-b border-border px-3 py-2",
                    isToday && "bg-primary/5",
                  )}
                >
                  <div>
                    <p className="text-[11px] font-medium uppercase text-muted-foreground">
                      {format(day, "EEE", { locale: ptBR })}
                    </p>
                    <p
                      className={cn(
                        "text-base font-bold",
                        isToday ? "text-primary" : "text-foreground",
                      )}
                    >
                      {day.getDate()}
                    </p>
                  </div>
                  {canEdit ? (
                    <button
                      type="button"
                      onClick={() => openNewEvent(day)}
                      className="rounded-md p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
                      title="Novo compromisso neste dia"
                    >
                      <CalendarPlus className="h-4 w-4" />
                    </button>
                  ) : null}
                </div>
                <div className="flex-1 space-y-1.5 p-2">
                  {dayItems.length === 0 ? (
                    <p className="py-4 text-center text-[11px] text-muted-foreground/70">
                      Livre
                    </p>
                  ) : (
                    dayItems.map(renderCompactPill)
                  )}
                </div>
              </div>
            );
          })}
        </div>
      ) : view === "day" ? (
        <div className="space-y-3">
          {feedItems.length === 0 ? (
            <div className="flex h-52 flex-col items-center justify-center rounded-xl border border-dashed border-border bg-muted/30 text-center">
              <CalendarDays className="h-8 w-8 text-muted-foreground/60" />
              <p className="mt-2 text-sm font-medium text-foreground">
                Nenhum compromisso ou envio neste dia
              </p>
              {canEdit ? (
                <div className="mt-3 flex gap-2">
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => openNewMessage(anchorDate)}
                  >
                    Agendar mensagem
                  </Button>
                  <Button size="sm" onClick={() => openNewEvent(anchorDate)}>
                    Novo compromisso
                  </Button>
                </div>
              ) : null}
            </div>
          ) : (
            <div className="space-y-2">{feedItems.map(renderDetailedRow)}</div>
          )}
        </div>
      ) : (
        /* Visão Lista */
        <div className="space-y-2">
          {feedItems.length === 0 ? (
            <div className="flex h-52 flex-col items-center justify-center rounded-xl border border-dashed border-border bg-muted/30 text-center">
              <List className="h-8 w-8 text-muted-foreground/60" />
              <p className="mt-2 text-sm font-medium text-foreground">
                Nenhum item encontrado com os filtros atuais
              </p>
              <p className="mt-0.5 text-xs text-muted-foreground">
                Crie um compromisso ou agende uma mensagem para começar.
              </p>
            </div>
          ) : (
            feedItems.map(renderDetailedRow)
          )}
        </div>
      )}

      {/* Modais */}
      <AgendaEventDialog
        open={eventDialogOpen}
        onOpenChange={setEventDialogOpen}
        editingEvent={editingEvent}
        defaultDate={seedDate}
        members={members}
        onSaved={() => void loadData()}
      />

      <ScheduleMessageDialog
        open={messageDialogOpen}
        onOpenChange={setMessageDialogOpen}
        editingMessage={editingMessage}
        initialDraft={seedDate ? { defaultDate: seedDate } : null}
        onSaved={() => void loadData()}
      />

      <AgendaItemDetailDialog
        item={selectedItem}
        onClose={() => setSelectedItem(null)}
        onEditEvent={(ev) => {
          setEditingEvent(ev);
          setEventDialogOpen(true);
        }}
        onEditMessage={(msg) => {
          setEditingMessage(msg);
          setMessageDialogOpen(true);
        }}
        onMutated={() => void loadData()}
      />

      <TaskDialog
        open={taskDialogOpen}
        onOpenChange={setTaskDialogOpen}
        editingTask={editingTask}
        members={members}
        onSaved={() => void loadData()}
      />

      <TaskDetailDialog
        task={selectedTask}
        onClose={() => setSelectedTask(null)}
        onEdit={(task) => {
          setEditingTask(task);
          setTaskDialogOpen(true);
        }}
        onMutated={(updated) => {
          if (updated) setSelectedTask(updated);
          void loadData();
        }}
      />
    </div>
  );
}
