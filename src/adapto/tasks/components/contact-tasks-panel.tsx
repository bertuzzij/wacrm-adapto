"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import {
  ArrowRight,
  CalendarClock,
  Check,
  ListChecks,
  Plus,
} from "lucide-react";
import { toast } from "sonner";
import { useAuth } from "@/hooks/use-auth";
import { useCan } from "@/hooks/use-can";
import { cn } from "@/lib/utils";
import type { Contact } from "@/types";
import {
  compareTasksByUrgency,
  formatTaskDueBadge,
  TASK_TYPE_META,
} from "../rules";
import type { Task } from "../types";
import { useTasksRealtime } from "../hooks/use-tasks-realtime";
import { TaskDialog } from "./task-dialog";
import { TaskDetailDialog } from "./task-detail-dialog";

interface ContactTasksPanelProps {
  contact: Contact;
  conversationId?: string | null;
}

export function ContactTasksPanel({
  contact,
  conversationId,
}: ContactTasksPanelProps) {
  const { accountId } = useAuth();
  const canEdit = useCan("send-messages");
  const [tasks, setTasks] = useState<Task[]>([]);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [editingTask, setEditingTask] = useState<Task | null>(null);
  const [selectedTask, setSelectedTask] = useState<Task | null>(null);

  const contactId = contact.id;

  const load = useCallback(async () => {
    if (!accountId || !contactId) return;
    try {
      const qs = new URLSearchParams({
        contact_id: contactId,
        open: "1",
        limit: "8",
      });
      const res = await fetch(`/api/adapto/tasks?${qs.toString()}`, {
        cache: "no-store",
      });
      if (!res.ok) return;
      const json = await res.json().catch(() => ({}));
      const list = ((json.tasks ?? []) as Task[]).sort((a, b) =>
        compareTasksByUrgency(a, b),
      );
      setTasks(list);
      setSelectedTask((prev) =>
        prev ? (list.find((t) => t.id === prev.id) ?? null) : null,
      );
    } catch {
      // Painel auxiliar silencioso
    }
  }, [accountId, contactId]);

  useEffect(() => {
    if (!accountId || !contactId) return;
    let alive = true;
    const qs = new URLSearchParams({
      contact_id: contactId,
      open: "1",
      limit: "8",
    });
    fetch(`/api/adapto/tasks?${qs.toString()}`, { cache: "no-store" })
      .then((res) => (res.ok ? res.json().catch(() => ({})) : null))
      .then((json) => {
        if (!alive || !json) return;
        const list = ((json.tasks ?? []) as Task[]).sort((a, b) =>
          compareTasksByUrgency(a, b),
        );
        setTasks(list);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [accountId, contactId]);

  useTasksRealtime({
    accountId,
    onChanged: load,
  });

  const handleQuickDone = async (e: React.MouseEvent, task: Task) => {
    e.stopPropagation();
    if (!canEdit) return;
    setTasks((prev) => prev.filter((t) => t.id !== task.id));
    try {
      const res = await fetch(`/api/adapto/tasks/${task.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: "completed" }),
      });
      if (!res.ok) {
        toast.error("Não foi possível concluir a tarefa.");
        void load();
        return;
      }
      toast.success("Tarefa concluída!");
    } catch {
      void load();
    }
  };

  const contactSummary = {
    id: contact.id,
    name: contact.name ?? null,
    phone: contact.phone ?? null,
    wa_username: contact.wa_username ?? null,
    avatar_url: contact.avatar_url ?? null,
  };

  return (
    <div>
      <div className="flex items-center justify-between px-1">
        <div className="flex items-center gap-2 text-xs font-medium uppercase tracking-wider text-muted-foreground">
          <ListChecks className="h-3 w-3" />
          Tarefas{tasks.length > 0 ? ` (${tasks.length})` : ""}
        </div>
        <Link
          href="/tasks"
          className="text-[11px] font-medium text-primary hover:underline"
        >
          Ver tudo
        </Link>
      </div>

      {canEdit ? (
        <button
          type="button"
          onClick={() => {
            setEditingTask(null);
            setDialogOpen(true);
          }}
          className="mt-2 flex w-full items-center justify-center gap-1 rounded-lg border border-border bg-muted/40 px-2 py-1.5 text-[11px] font-medium text-foreground transition-colors hover:border-primary/40 hover:bg-primary/5"
        >
          <Plus className="h-3 w-3 text-primary" />
          Nova tarefa para este chat
        </button>
      ) : null}

      <div className="mt-2.5 space-y-1.5">
        {tasks.length === 0 ? (
          <p className="px-1 text-xs text-muted-foreground">
            Nenhuma tarefa aberta para este contato.
          </p>
        ) : (
          tasks.map((task) => {
            const typeMeta = TASK_TYPE_META[task.task_type];
            const due = formatTaskDueBadge(task.due_at, task.status);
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
                className="group flex cursor-pointer items-start gap-2 rounded-lg border border-border bg-muted/20 px-2.5 py-2 transition-colors hover:border-primary/40"
              >
                {canEdit ? (
                  <button
                    type="button"
                    onClick={(e) => void handleQuickDone(e, task)}
                    title="Concluir tarefa"
                    className="mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full border border-muted-foreground/40 text-transparent transition-colors hover:border-emerald-500 hover:bg-emerald-500/10 hover:text-emerald-600"
                  >
                    <Check className="h-2.5 w-2.5" />
                  </button>
                ) : null}
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5">
                    <span
                      className={cn(
                        "h-1.5 w-1.5 shrink-0 rounded-full",
                        typeMeta.dotClass,
                      )}
                    />
                    <span className="truncate text-xs font-medium text-foreground">
                      {task.title}
                    </span>
                  </div>
                  <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-muted-foreground">
                    <span
                      className={cn(
                        due.tone === "overdue" && "font-medium text-destructive",
                        due.tone === "today" &&
                          "font-medium text-amber-600 dark:text-amber-400",
                      )}
                    >
                      {due.label}
                    </span>
                    {task.target_contact ? (
                      <span className="inline-flex items-center gap-0.5 text-violet-600 dark:text-violet-400">
                        <ArrowRight className="h-2.5 w-2.5" />
                        {task.target_contact.name || task.target_contact.phone}
                      </span>
                    ) : null}
                    {task.scheduled_message ? (
                      <CalendarClock className="h-3 w-3 text-indigo-500" />
                    ) : null}
                  </div>
                </div>
              </div>
            );
          })
        )}
      </div>

      <TaskDialog
        open={dialogOpen}
        onOpenChange={setDialogOpen}
        editingTask={editingTask}
        lockedContact={contactSummary}
        lockedConversationId={conversationId ?? undefined}
        onSaved={() => void load()}
      />

      <TaskDetailDialog
        task={selectedTask}
        onClose={() => setSelectedTask(null)}
        onEdit={(t) => {
          setEditingTask(t);
          setDialogOpen(true);
        }}
        onMutated={(updated) => {
          if (updated) setSelectedTask(updated);
          void load();
        }}
      />
    </div>
  );
}
