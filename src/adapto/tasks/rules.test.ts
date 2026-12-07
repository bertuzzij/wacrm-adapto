import { describe, expect, it } from "vitest";
import {
  buildSourceMessagePreview,
  classifyTaskBucket,
  compareTasksByUrgency,
  computeActionableTaskCount,
  computeTaskReminderAt,
  formatTaskDueBadge,
  getChecklistProgress,
  matchesTaskCategoryCard,
  sanitizeChecklist,
  validateCreateTaskInput,
  validateUpdateTaskInput,
} from "./rules";

describe("tasks rules", () => {
  const now = new Date("2026-12-06T15:00:00.000Z");

  describe("validateCreateTaskInput & validateUpdateTaskInput", () => {
    it("rejects empty title", () => {
      expect(validateCreateTaskInput({ title: "   " }).ok).toBe(false);
    });

    it("rejects reminder when no due_at is set", () => {
      const res = validateCreateTaskInput({
        title: "Retornar proposta",
        reminder_minutes_before: 15,
      });
      expect(res.ok).toBe(false);
    });

    it("accepts a valid undated task with checklist", () => {
      const res = validateCreateTaskInput({
        title: "Encaminhar catálogo para Maria",
        task_type: "forward",
        priority: "high",
        checklist: [{ id: "1", text: "Baixar PDF", done: false }],
      });
      expect(res).toEqual({ ok: true });
    });

    it("accepts a valid dated task with reminder", () => {
      const res = validateCreateTaskInput({
        title: "Ligar para cliente",
        due_at: "2026-12-07T14:00:00.000Z",
        reminder_minutes_before: 30,
      });
      expect(res).toEqual({ ok: true });
    });

    it("rejects empty title on update when explicitly provided", () => {
      expect(validateUpdateTaskInput({ title: "" }).ok).toBe(false);
      expect(validateUpdateTaskInput({ status: "completed" }).ok).toBe(true);
    });
  });

  describe("sanitizeChecklist & getChecklistProgress", () => {
    it("strips invalid/blank items and deduplicates ids", () => {
      const clean = sanitizeChecklist([
        { id: "a", text: "  Enviar PDF  ", done: true },
        { id: "a", text: "Confirmar recebimento", done: false },
        { id: "b", text: "   ", done: false },
        null,
      ]);
      expect(clean).toHaveLength(2);
      expect(clean[0]).toEqual({ id: "a", text: "Enviar PDF", done: true });
      expect(clean[1].id).not.toBe("a");
      expect(clean[1].text).toBe("Confirmar recebimento");
      expect(getChecklistProgress(clean)).toEqual({ done: 1, total: 2 });
    });
  });

  describe("classifyTaskBucket & computeActionableTaskCount", () => {
    it("places overdue and due-today open tasks into today bucket", () => {
      const overdue = {
        status: "pending" as const,
        due_at: "2026-12-01T10:00:00.000Z",
      };
      const dueLaterToday = {
        status: "in_progress" as const,
        due_at: new Date(now.getTime() + 60 * 60_000).toISOString(),
      };
      const future = {
        status: "pending" as const,
        due_at: "2026-12-10T10:00:00.000Z",
      };
      const undated = { status: "pending" as const, due_at: null };
      const done = {
        status: "completed" as const,
        due_at: "2026-12-01T10:00:00.000Z",
      };

      expect(classifyTaskBucket(overdue, now)).toBe("today");
      expect(classifyTaskBucket(dueLaterToday, now)).toBe("today");
      expect(classifyTaskBucket(future, now)).toBe("scheduled");
      expect(classifyTaskBucket(undated, now)).toBe("no_date");
      expect(classifyTaskBucket(done, now)).toBe("completed");

      expect(
        computeActionableTaskCount(
          [overdue, dueLaterToday, future, undated, done],
          now,
        ),
      ).toBe(2);
    });
  });

  describe("compareTasksByUrgency", () => {
    it("sorts overdue tasks first, then by priority, then soonest due date", () => {
      const overdueOld = {
        id: "overdue-old",
        status: "pending" as const,
        priority: "medium" as const,
        due_at: "2026-12-01T12:00:00.000Z",
        created_at: "2026-11-30T12:00:00.000Z",
      };
      const overdueRecent = {
        id: "overdue-recent",
        status: "pending" as const,
        priority: "urgent" as const,
        due_at: "2026-12-05T12:00:00.000Z",
        created_at: "2026-12-04T12:00:00.000Z",
      };
      const urgentUpcoming = {
        id: "urgent-upcoming",
        status: "pending" as const,
        priority: "urgent" as const,
        due_at: "2026-12-07T12:00:00.000Z",
        created_at: "2026-12-06T10:00:00.000Z",
      };
      const highUndated = {
        id: "high-undated",
        status: "pending" as const,
        priority: "high" as const,
        due_at: null,
        created_at: "2026-12-06T09:00:00.000Z",
      };

      const sorted = [
        highUndated,
        urgentUpcoming,
        overdueRecent,
        overdueOld,
      ].sort((a, b) => compareTasksByUrgency(a, b, now));

      expect(sorted.map((t) => t.id)).toEqual([
        "overdue-old",
        "overdue-recent",
        "urgent-upcoming",
        "high-undated",
      ]);
    });
  });

  describe("formatTaskDueBadge", () => {
    it("formats overdue days cleanly", () => {
      const res = formatTaskDueBadge(
        "2026-12-01T15:00:00.000Z",
        "pending",
        now,
      );
      expect(res.tone).toBe("overdue");
      expect(res.label).toBe("Atrasado há 5 dias");
    });

    it("formats completed and undated tasks", () => {
      expect(formatTaskDueBadge(null, "pending", now)).toEqual({
        label: "Sem prazo",
        tone: "none",
      });
      expect(
        formatTaskDueBadge("2026-12-01T15:00:00.000Z", "completed", now),
      ).toEqual({
        label: "Concluída",
        tone: "done",
      });
    });
  });

  describe("matchesTaskCategoryCard", () => {
    it("counts any task with scheduled_message_id under scheduled_action card", () => {
      expect(
        matchesTaskCategoryCard(
          { task_type: "follow_up", scheduled_message_id: "sm-1" },
          "scheduled_action",
        ),
      ).toBe(true);
      expect(
        matchesTaskCategoryCard(
          { task_type: "forward", scheduled_message_id: null },
          "forward",
        ),
      ).toBe(true);
      expect(
        matchesTaskCategoryCard(
          { task_type: "appointment", scheduled_message_id: null },
          "reminder",
        ),
      ).toBe(true);
    });
  });

  describe("computeTaskReminderAt & buildSourceMessagePreview", () => {
    it("computes reminder timestamp before due_at", () => {
      expect(computeTaskReminderAt(null, 15)).toBeNull();
      expect(computeTaskReminderAt("2026-12-06T16:00:00.000Z", 15)).toBe(
        "2026-12-06T15:45:00.000Z",
      );
    });

    it("falls back to media label when message has no text", () => {
      expect(
        buildSourceMessagePreview({ content_type: "document", content_text: "" }),
      ).toBe("[Documento]");
      expect(
        buildSourceMessagePreview({
          content_type: "text",
          content_text: "  Olá, segue orçamento  ",
        }),
      ).toBe("Olá, segue orçamento");
    });
  });
});
