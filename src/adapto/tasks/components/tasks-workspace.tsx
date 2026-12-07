"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { format } from "date-fns";
import { ptBR } from "date-fns/locale";
import {
  ArrowRight,
  ArrowRightLeft,
  Bell,
  CalendarClock,
  Check,
  CheckCircle2,
  CheckSquare,
  ChevronRight,
  Clock,
  Inbox,
  ListChecks,
  Loader2,
  MessageSquare,
  Plus,
  Repeat,
  Search,
  User,
} from "lucide-react";
import { toast } from "sonner";
import { useAuth } from "@/hooks/use-auth";
import { useCan } from "@/hooks/use-can";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import type { AgendaMemberSummary } from "@/adapto/agenda/types";
import {
  classifyTaskBucket,
  compareTasksByUrgency,
  formatTaskDueBadge,
  getChecklistProgress,
  isTaskOpenStatus,
  isTaskOverdue,
  matchesTaskCategoryCard,
  TASK_PRIORITY_META,
  TASK_STATUS_META,
  TASK_TYPE_META,
} from "../rules";
import {
  TASK_PRIORITIES,
  type Task,
  type TaskBucket,
  type TaskCategoryCardId,
  type TaskPriority,
} from "../types";
import { useTasksRealtime } from "../hooks/use-tasks-realtime";
import { TaskDialog } from "./task-dialog";
import { TaskDetailDialog } from "./task-detail-dialog";

type OpenStatusSubfilter = "all" | "pending" | "in_progress";

const CATEGORY_CARDS: ReadonlyArray<{
  id: TaskCategoryCardId;
  title: string;
  description: string;
  icon: typeof Bell;
}> = [
  {
    id: "reminder",
    title: "Lembretes",
    description: "Compromissos, avisos e pendências gerais",
    icon: Bell,
  },
  {
    id: "forward",
    title: "Encaminhamentos",
    description: "Itens ou mensagens para encaminhar a outro lead",
    icon: ArrowRightLeft,
  },
  {
    id: "follow_up",
    title: "Follow-ups",
    description: "Retornos de conversas e propostas sem resposta",
    icon: Repeat,
  },
  {
    id: "scheduled_action",
    title: "Com envio agendado",
    description: "Tarefas atreladas a mensagens agendadas",
    icon: CalendarClock,
  },
];

export function TasksWorkspace() {
  const { accountId, user } = useAuth();
  const canEdit = useCan("send-messages");
  const searchParams = useSearchParams();
  const deepLinkedTaskId = searchParams.get("task");

  const [tasks, setTasks] = useState<Task[]>([]);
  const [members, setMembers] = useState<AgendaMemberSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Navegação e filtros
  const [activeBucket, setActiveBucket] = useState<TaskBucket>("today");
  const [activeCategory, setActiveCategory] =
    useState<TaskCategoryCardId | null>(null);
  const [onlyMine, setOnlyMine] = useState(false);
  const [assigneeFilter, setAssigneeFilter] = useState<string>("all");
  const [priorityFilter, setPriorityFilter] = useState<TaskPriority | "all">(
    "all",
  );
  const [openStatusFilter, setOpenStatusFilter] =
    useState<OpenStatusSubfilter>("all");
  const [searchQuery, setSearchQuery] = useState("");

  // Modais e estados de mutação rápida
  const [dialogOpen, setDialogOpen] = useState(false);
  const [editingTask, setEditingTask] = useState<Task | null>(null);
  const [selectedTask, setSelectedTask] = useState<Task | null>(null);
  const [togglingId, setTogglingId] = useState<string | null>(null);

  const loadData = useCallback(async () => {
    if (!accountId) return;
    setError(null);
    try {
      const res = await fetch("/api/adapto/tasks?limit=400", {
        cache: "no-store",
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(json?.error || "Falha ao carregar tarefas.");
        return;
      }
      const fetched = (json.tasks ?? []) as Task[];
      setTasks(fetched);
      setMembers((json.members ?? []) as AgendaMemberSummary[]);
      setSelectedTask((prev) =>
        prev ? (fetched.find((t) => t.id === prev.id) ?? null) : null,
      );
    } catch {
      setError("Erro de rede ao carregar Tarefas.");
    } finally {
      setLoading(false);
    }
  }, [accountId]);

  useEffect(() => {
    setLoading(true);
    void loadData();
  }, [loadData]);

  useTasksRealtime({
    accountId,
    onChanged: loadData,
  });

  // Abre automaticamente a tarefa vinda de link de notificação/Push (?task=...)
  useEffect(() => {
    if (!deepLinkedTaskId || tasks.length === 0) return;
    const match = tasks.find((t) => t.id === deepLinkedTaskId);
    if (match) {
      setSelectedTask(match);
      setActiveBucket(classifyTaskBucket(match));
    }
  }, [deepLinkedTaskId, tasks]);

  // Base filtrada por responsável/prioridade/status/busca (antes de dividir por aba/card)
  const baseFilteredTasks = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return tasks.filter((task) => {
      if (onlyMine && user?.id && task.assigned_to !== user.id) return false;
      if (!onlyMine && assigneeFilter !== "all" && task.assigned_to !== assigneeFilter) {
        return false;
      }
      if (priorityFilter !== "all" && task.priority !== priorityFilter) {
        return false;
      }
      if (
        openStatusFilter !== "all" &&
        isTaskOpenStatus(task.status) &&
        task.status !== openStatusFilter
      ) {
        return false;
      }
      if (q) {
        const hay = [
          task.title,
          task.description ?? "",
          task.contact?.name ?? "",
          task.contact?.phone ?? "",
          task.target_contact?.name ?? "",
          task.target_contact?.phone ?? "",
          task.source_message_preview ?? "",
          task.scheduled_message?.content_text ?? "",
          task.deal?.title ?? "",
          task.assignee?.full_name ?? "",
        ]
          .join(" ")
          .toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [
    tasks,
    onlyMine,
    user?.id,
    assigneeFilter,
    priorityFilter,
    openStatusFilter,
    searchQuery,
  ]);

  // Contagens por aba (respeitando filtros globais + categoria selecionada)
  const bucketCounts = useMemo(() => {
    const now = new Date();
    const counts: Record<TaskBucket, number> = {
      today: 0,
      scheduled: 0,
      no_date: 0,
      completed: 0,
    };
    for (const task of baseFilteredTasks) {
      if (activeCategory && !matchesTaskCategoryCard(task, activeCategory)) {
        continue;
      }
      const bucket = classifyTaskBucket(task, now);
      counts[bucket] += 1;
    }
    return counts;
  }, [baseFilteredTasks, activeCategory]);

  // Contagens dos 4 cards de categoria (sempre sobre tarefas em aberto no filtro atual)
  const categoryCounts = useMemo(() => {
    const counts: Record<TaskCategoryCardId, number> = {
      reminder: 0,
      forward: 0,
      follow_up: 0,
      scheduled_action: 0,
    };
    for (const task of baseFilteredTasks) {
      if (!isTaskOpenStatus(task.status)) continue;
      for (const card of CATEGORY_CARDS) {
        if (matchesTaskCategoryCard(task, card.id)) {
          counts[card.id] += 1;
        }
      }
    }
    return counts;
  }, [baseFilteredTasks]);

  // Lista final visível na aba ativa, ordenada por urgência/prioridade
  const visibleTasks = useMemo(() => {
    const now = new Date();
    const filtered = baseFilteredTasks.filter((task) => {
      if (classifyTaskBucket(task, now) !== activeBucket) return false;
      if (activeCategory && !matchesTaskCategoryCard(task, activeCategory)) {
        return false;
      }
      return true;
    });

    if (activeBucket === "completed") {
      return filtered.sort((a, b) => {
        const aTime = new Date(a.completed_at ?? a.updated_at).getTime();
        const bTime = new Date(b.completed_at ?? b.updated_at).getTime();
        return bTime - aTime;
      });
    }

    return filtered.sort((a, b) => compareTasksByUrgency(a, b, now));
  }, [baseFilteredTasks, activeBucket, activeCategory]);

  const handleQuickToggleDone = async (
    e: React.MouseEvent,
    task: Task,
  ) => {
    e.stopPropagation();
    if (!canEdit || togglingId === task.id) return;

    const nextStatus = task.status === "completed" ? "pending" : "completed";
    setTogglingId(task.id);
    // Otimista
    setTasks((prev) =>
      prev.map((item) =>
        item.id === task.id
          ? {
              ...item,
              status: nextStatus,
              completed_at:
                nextStatus === "completed" ? new Date().toISOString() : null,
            }
          : item,
      ),
    );

    try {
      const res = await fetch(`/api/adapto/tasks/${task.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: nextStatus }),
      });
      if (!res.ok) {
        toast.error("Não foi possível atualizar o status da tarefa.");
        void loadData();
        return;
      }
      const json = await res.json().catch(() => ({}));
      if (json.task) {
        setTasks((prev) =>
          prev.map((item) => (item.id === task.id ? (json.task as Task) : item)),
        );
      }
      toast.success(
        nextStatus === "completed" ? "Tarefa concluída!" : "Tarefa reaberta.",
      );
    } catch {
      toast.error("Erro de rede ao atualizar tarefa.");
      void loadData();
    } finally {
      setTogglingId(null);
    }
  };

  const openCreateModal = () => {
    setEditingTask(null);
    setDialogOpen(true);
  };

  const now = new Date();

  const bucketTabs: ReadonlyArray<{
    id: TaskBucket;
    label: string;
    icon?: typeof Clock;
    count: number;
  }> = [
    { id: "today", label: "Hoje", count: bucketCounts.today },
    {
      id: "scheduled",
      label: "Programadas",
      icon: Clock,
      count: bucketCounts.scheduled,
    },
    {
      id: "no_date",
      label: "Sem prazo",
      icon: Inbox,
      count: bucketCounts.no_date,
    },
    {
      id: "completed",
      label: "Concluídas",
      icon: CheckCircle2,
      count: bucketCounts.completed,
    },
  ];

  return (
    <div className="space-y-5">
      {/* Cabeçalho */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-2xl font-bold text-foreground">Tarefas</h1>
          <p className="mt-0.5 text-sm text-muted-foreground">
            Lembretes, encaminhamentos para outros leads, follow-ups e ações
            vinculadas a chats e envios agendados.
          </p>
        </div>

        {canEdit ? (
          <Button size="sm" onClick={openCreateModal} className="gap-1.5">
            <Plus className="h-4 w-4" />
            Nova tarefa
          </Button>
        ) : null}
      </div>

      {/* Abas superiores (estilo do print de referência) */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border">
        <div className="flex items-center gap-1 overflow-x-auto">
          {bucketTabs.map((tab) => {
            const active = activeBucket === tab.id;
            const Icon = tab.icon;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveBucket(tab.id)}
                className={cn(
                  "relative inline-flex items-center gap-2 whitespace-nowrap px-3 py-2.5 text-sm font-medium transition-colors",
                  active
                    ? "text-foreground"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                {Icon ? <Icon className="h-3.5 w-3.5" /> : null}
                <span>{tab.label}</span>
                <span
                  className={cn(
                    "inline-flex h-5 min-w-5 items-center justify-center rounded-full px-1.5 text-[11px] font-semibold",
                    active
                      ? "bg-primary text-primary-foreground"
                      : "bg-muted text-muted-foreground",
                  )}
                >
                  {tab.count}
                </span>
                {active ? (
                  <span className="absolute inset-x-0 bottom-0 h-0.5 rounded-full bg-primary" />
                ) : null}
              </button>
            );
          })}
        </div>

        {activeCategory ? (
          <button
            type="button"
            onClick={() => setActiveCategory(null)}
            className="mb-1.5 inline-flex items-center gap-1.5 rounded-full border border-primary/30 bg-primary/10 px-2.5 py-1 text-xs font-medium text-primary hover:bg-primary/15"
          >
            Categoria:{" "}
            {CATEGORY_CARDS.find((c) => c.id === activeCategory)?.title}
            <span className="ml-0.5 text-[10px]">✕</span>
          </button>
        ) : null}
      </div>

      {/* Barra de filtros rápidos */}
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative min-w-48 flex-1">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Buscar por título, contato, lead destino ou mensagem..."
            className="h-8 pl-8 text-xs"
          />
        </div>

        <button
          type="button"
          onClick={() => {
            setOnlyMine((v) => !v);
            setAssigneeFilter("all");
          }}
          className={cn(
            "h-8 rounded-md border px-2.5 text-xs font-medium transition-colors",
            onlyMine
              ? "border-primary/40 bg-primary/10 text-primary"
              : "border-input bg-card text-muted-foreground hover:text-foreground",
          )}
        >
          Minhas tarefas
        </button>

        {!onlyMine && members.length > 1 ? (
          <select
            value={assigneeFilter}
            onChange={(e) => setAssigneeFilter(e.target.value)}
            className="h-8 rounded-md border border-input bg-card px-2.5 text-xs text-foreground outline-none focus:border-primary"
          >
            <option value="all">Todos os responsáveis</option>
            {members.map((m) => (
              <option key={m.user_id} value={m.user_id}>
                {m.full_name || m.email}
              </option>
            ))}
          </select>
        ) : null}

        <select
          value={priorityFilter}
          onChange={(e) =>
            setPriorityFilter(e.target.value as TaskPriority | "all")
          }
          className="h-8 rounded-md border border-input bg-card px-2.5 text-xs text-foreground outline-none focus:border-primary"
        >
          <option value="all">Todas as prioridades</option>
          {TASK_PRIORITIES.map((p) => (
            <option key={p} value={p}>
              Prioridade: {TASK_PRIORITY_META[p].label}
            </option>
          ))}
        </select>

        {activeBucket !== "completed" ? (
          <select
            value={openStatusFilter}
            onChange={(e) =>
              setOpenStatusFilter(e.target.value as OpenStatusSubfilter)
            }
            className="h-8 rounded-md border border-input bg-card px-2.5 text-xs text-foreground outline-none focus:border-primary"
          >
            <option value="all">A fazer + Em andamento</option>
            <option value="pending">Somente A fazer</option>
            <option value="in_progress">Somente Em andamento</option>
          </select>
        ) : null}
      </div>

      {/* Lista priorizada */}
      <div className="space-y-2">
        <div className="flex items-center justify-between text-xs text-muted-foreground">
          <span>
            {activeBucket === "completed"
              ? "Mais recentes primeiro."
              : "Em ordem de prioridade."}
          </span>
          <span>
            {visibleTasks.length}{" "}
            {visibleTasks.length === 1 ? "tarefa" : "tarefas"}
          </span>
        </div>

        {error ? (
          <div className="flex flex-col items-center justify-center gap-2 rounded-xl border border-destructive/30 bg-destructive/5 py-12">
            <p className="text-sm text-destructive">{error}</p>
            <Button variant="outline" size="sm" onClick={() => void loadData()}>
              Tentar novamente
            </Button>
          </div>
        ) : loading ? (
          <div className="flex h-56 items-center justify-center rounded-xl border border-border bg-card">
            <Loader2 className="h-6 w-6 animate-spin text-primary" />
          </div>
        ) : visibleTasks.length === 0 ? (
          <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-border bg-card/60 py-14 text-center">
            <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-primary/10">
              <ListChecks className="h-5 w-5 text-primary" />
            </div>
            <p className="mt-3 text-sm font-medium text-foreground">
              Nenhuma tarefa por aqui
            </p>
            <p className="mt-1 max-w-sm text-xs text-muted-foreground">
              {activeCategory
                ? "Não há tarefas nesta categoria para os filtros selecionados."
                : activeBucket === "today"
                  ? "Você está em dia com as tarefas de hoje!"
                  : "Crie uma tarefa ou atrele pendências direto das conversas na Inbox."}
            </p>
            {canEdit ? (
              <Button
                variant="outline"
                size="sm"
                className="mt-4 gap-1.5"
                onClick={openCreateModal}
              >
                <Plus className="h-3.5 w-3.5" />
                Nova tarefa
              </Button>
            ) : null}
          </div>
        ) : (
          <div className="max-h-[460px] divide-y divide-border overflow-y-auto rounded-xl border border-border bg-card shadow-xs">
            {visibleTasks.map((task, idx) => {
              const typeMeta = TASK_TYPE_META[task.task_type];
              const priorityMeta = TASK_PRIORITY_META[task.priority];
              const dueBadge = formatTaskDueBadge(task.due_at, task.status, now);
              const overdue = isTaskOverdue(task, now);
              const checklistProg = getChecklistProgress(task.checklist);
              const isCompleted = task.status === "completed";
              const contactLabel =
                task.contact?.name ||
                task.contact?.phone ||
                task.contact?.wa_username ||
                null;
              const targetLabel =
                task.target_contact?.name ||
                task.target_contact?.phone ||
                task.target_contact?.wa_username ||
                null;

              // Barra de acento à esquerda inspirada no print de referência
              const accentBarClass = overdue
                ? "border-l-destructive"
                : dueBadge.tone === "today" || task.priority === "urgent"
                  ? "border-l-amber-500"
                  : isCompleted
                    ? "border-l-emerald-500/50"
                    : "border-l-primary/50";

              return (
                <div
                  key={task.id}
                  role="button"
                  tabIndex={0}
                  onClick={() => setSelectedTask(task)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      setSelectedTask(task);
                    }
                  }}
                  className={cn(
                    "group flex cursor-pointer items-center gap-3 border-l-[3px] px-4 py-3 text-left transition-colors hover:bg-muted/40 focus:bg-muted/40 focus:outline-none",
                    accentBarClass,
                  )}
                >
                  {/* Indicador numerado / check rápido de conclusão */}
                  <button
                    type="button"
                    disabled={!canEdit || togglingId === task.id}
                    onClick={(e) => void handleQuickToggleDone(e, task)}
                    title={
                      isCompleted
                        ? "Reabrir tarefa"
                        : "Marcar tarefa como concluída"
                    }
                    aria-label={
                      isCompleted
                        ? `Reabrir ${task.title}`
                        : `Concluir ${task.title}`
                    }
                    className={cn(
                      "flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-xs font-bold transition-all",
                      isCompleted
                        ? "bg-emerald-500/15 text-emerald-600 hover:bg-emerald-500/25 dark:text-emerald-400"
                        : "bg-primary text-primary-foreground hover:brightness-110",
                    )}
                  >
                    {isCompleted ? (
                      <Check className="h-3.5 w-3.5" />
                    ) : (
                      <>
                        <span className="group-hover:hidden">{idx + 1}</span>
                        <Check className="hidden h-3.5 w-3.5 group-hover:block" />
                      </>
                    )}
                  </button>

                  {/* Conteúdo principal */}
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span
                        className={cn(
                          "truncate text-sm font-semibold text-foreground",
                          isCompleted && "text-muted-foreground line-through",
                        )}
                      >
                        {task.title}
                      </span>

                      <span
                        className={cn(
                          "inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium",
                          typeMeta.badgeClass,
                        )}
                      >
                        {typeMeta.label}
                      </span>

                      {task.status === "in_progress" ? (
                        <span
                          className={cn(
                            "rounded-full border px-2 py-0.5 text-[10px] font-medium",
                            TASK_STATUS_META.in_progress.badgeClass,
                          )}
                        >
                          Em andamento
                        </span>
                      ) : null}

                      {(task.priority === "urgent" ||
                        task.priority === "high") &&
                      !isCompleted ? (
                        <span
                          className={cn(
                            "inline-flex items-center gap-1 rounded-full border px-1.5 py-0.5 text-[10px] font-medium",
                            priorityMeta.badgeClass,
                          )}
                        >
                          <span
                            className={cn(
                              "h-1.5 w-1.5 rounded-full",
                              priorityMeta.dotClass,
                            )}
                          />
                          {priorityMeta.label}
                        </span>
                      ) : null}
                    </div>

                    {/* Linha secundária de contexto */}
                    <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
                      {contactLabel ? (
                        <span className="inline-flex items-center gap-1">
                          <MessageSquare className="h-3 w-3 shrink-0" />
                          <span className="max-w-44 truncate">
                            {contactLabel}
                          </span>
                        </span>
                      ) : null}

                      {targetLabel ? (
                        <span className="inline-flex items-center gap-1 font-medium text-violet-600 dark:text-violet-400">
                          <ArrowRight className="h-3 w-3 shrink-0" />
                          <span className="max-w-44 truncate">
                            {targetLabel}
                          </span>
                        </span>
                      ) : null}

                      {task.scheduled_message ? (
                        <span className="inline-flex items-center gap-1 text-indigo-600 dark:text-indigo-400">
                          <CalendarClock className="h-3 w-3 shrink-0" />
                          <span>
                            Envio{" "}
                            {format(
                              new Date(task.scheduled_message.scheduled_for),
                              "dd/MM HH:mm",
                              { locale: ptBR },
                            )}
                          </span>
                        </span>
                      ) : null}

                      {checklistProg.total > 0 ? (
                        <span className="inline-flex items-center gap-1">
                          <CheckSquare className="h-3 w-3 shrink-0" />
                          <span>
                            {checklistProg.done}/{checklistProg.total} itens
                          </span>
                        </span>
                      ) : null}

                      {task.assignee ? (
                        <span className="inline-flex items-center gap-1">
                          <User className="h-3 w-3 shrink-0" />
                          <span className="max-w-36 truncate">
                            {task.assignee.full_name || task.assignee.email}
                          </span>
                        </span>
                      ) : null}
                    </div>
                  </div>

                  {/* Direita: pílula de atraso/prazo + atalho chat + chevron */}
                  <div className="flex shrink-0 items-center gap-2">
                    {task.conversation_id ? (
                      <Link
                        href={`/inbox?c=${task.conversation_id}`}
                        onClick={(e) => e.stopPropagation()}
                        title="Abrir conversa na Inbox"
                        className="hidden h-7 w-7 items-center justify-center rounded-md border border-border bg-background text-muted-foreground transition-colors hover:border-primary/40 hover:text-primary sm:inline-flex"
                      >
                        <MessageSquare className="h-3.5 w-3.5" />
                      </Link>
                    ) : null}

                    <span
                      className={cn(
                        "rounded-full px-2.5 py-1 text-[11px] font-medium whitespace-nowrap",
                        dueBadge.tone === "overdue"
                          ? "bg-destructive/10 text-destructive"
                          : dueBadge.tone === "today"
                            ? "bg-amber-500/15 text-amber-700 dark:text-amber-300"
                            : dueBadge.tone === "done"
                              ? "bg-emerald-500/10 text-emerald-600 dark:text-emerald-400"
                              : "bg-muted text-muted-foreground",
                      )}
                    >
                      {dueBadge.label}
                    </span>

                    <ChevronRight className="h-4 w-4 text-muted-foreground/70 transition-transform group-hover:translate-x-0.5 group-hover:text-foreground" />
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Cards de categoria clicáveis (inspirados nos 4 cards do print de referência) */}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {CATEGORY_CARDS.map((card) => {
          const Icon = card.icon;
          const isSelected = activeCategory === card.id;
          const count = categoryCounts[card.id];
          return (
            <button
              key={card.id}
              type="button"
              onClick={() =>
                setActiveCategory((prev) => (prev === card.id ? null : card.id))
              }
              className={cn(
                "flex flex-col justify-between rounded-xl border p-4 text-left transition-all",
                isSelected
                  ? "border-primary bg-primary/5 ring-1 ring-primary/30"
                  : "border-border bg-card hover:border-primary/40 hover:bg-muted/30",
              )}
            >
              <div className="flex items-center justify-between gap-2">
                <Icon
                  className={cn(
                    "h-4 w-4",
                    isSelected ? "text-primary" : "text-muted-foreground",
                  )}
                />
                <span
                  className={cn(
                    "text-base font-bold",
                    isSelected ? "text-primary" : "text-foreground",
                  )}
                >
                  {count}
                </span>
              </div>
              <div className="mt-3">
                <p className="text-sm font-semibold text-foreground">
                  {card.title}
                </p>
                <p className="mt-0.5 text-xs leading-relaxed text-muted-foreground">
                  {card.description}
                </p>
              </div>
            </button>
          );
        })}
      </div>

      {/* Modais */}
      <TaskDialog
        open={dialogOpen}
        onOpenChange={setDialogOpen}
        editingTask={editingTask}
        members={members}
        onSaved={() => void loadData()}
      />

      <TaskDetailDialog
        task={selectedTask}
        onClose={() => setSelectedTask(null)}
        onEdit={(task) => {
          setEditingTask(task);
          setDialogOpen(true);
        }}
        onMutated={(updated) => {
          if (updated) {
            setSelectedTask(updated);
          }
          void loadData();
        }}
      />
    </div>
  );
}
