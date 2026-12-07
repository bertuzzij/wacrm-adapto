import { describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { notifyTaskAssigned, processDueTaskReminders } from "./dispatcher";

describe("tasks dispatcher", () => {
  it("claims due task reminders atomically, creates notification and sends push", async () => {
    const insertedNotifications: unknown[] = [];
    const sendPush = vi.fn().mockResolvedValue({ ok: true });

    const dueRow = {
      id: "task-1",
      account_id: "acc-1",
      title: "Encaminhar proposta para Maria",
      due_at: "2026-12-06T16:00:00.000Z",
      assigned_to: "user-2",
      contact_id: "contact-1",
      conversation_id: "conv-1",
      contact: { id: "contact-1", name: "João", phone: "5511999999999" },
    };

    const fakeDb = {
      from: (table: string) => {
        if (table === "adapto_tasks") {
          return {
            select: () => ({
              in: () => ({
                is: () => ({
                  not: () => ({
                    lte: () => ({
                      order: () => ({
                        limit: async () => ({ data: [dueRow], error: null }),
                      }),
                    }),
                  }),
                }),
              }),
            }),
            update: () => ({
              eq: () => ({
                in: () => ({
                  is: () => ({
                    select: () => ({
                      maybeSingle: async () => ({
                        data: { id: "task-1" },
                        error: null,
                      }),
                    }),
                  }),
                }),
              }),
            }),
          };
        }
        if (table === "notifications") {
          return {
            insert: async (rows: unknown) => {
              insertedNotifications.push(rows);
              return { error: null };
            },
          };
        }
        throw new Error(`Unexpected table ${table}`);
      },
    } as unknown as SupabaseClient;

    const result = await processDueTaskReminders(
      fakeDb,
      new Date("2026-12-06T15:45:00.000Z"),
      { sendPush },
    );

    expect(result).toEqual({ taskRemindersSent: 1 });
    expect(insertedNotifications).toHaveLength(1);
    expect(insertedNotifications[0]).toEqual([
      expect.objectContaining({
        account_id: "acc-1",
        user_id: "user-2",
        type: "task_reminder",
        title: "Tarefa: Encaminhar proposta para Maria",
      }),
    ]);
    expect(sendPush).toHaveBeenCalledWith(
      "acc-1",
      expect.objectContaining({
        title: "Tarefa: Encaminhar proposta para Maria",
        url: "/tasks?task=task-1",
      }),
    );
  });

  it("skips reminder if another worker already claimed it", async () => {
    const sendPush = vi.fn().mockResolvedValue({ ok: true });
    const fakeDb = {
      from: (table: string) => {
        if (table === "adapto_tasks") {
          return {
            select: () => ({
              in: () => ({
                is: () => ({
                  not: () => ({
                    lte: () => ({
                      order: () => ({
                        limit: async () => ({
                          data: [{ id: "task-2", account_id: "acc-1", title: "Teste" }],
                          error: null,
                        }),
                      }),
                    }),
                  }),
                }),
              }),
            }),
            update: () => ({
              eq: () => ({
                in: () => ({
                  is: () => ({
                    select: () => ({
                      maybeSingle: async () => ({ data: null, error: null }),
                    }),
                  }),
                }),
              }),
            }),
          };
        }
        throw new Error(`Unexpected table ${table}`);
      },
    } as unknown as SupabaseClient;

    const result = await processDueTaskReminders(
      fakeDb,
      new Date("2026-12-06T15:45:00.000Z"),
      { sendPush },
    );
    expect(result).toEqual({ taskRemindersSent: 0 });
    expect(sendPush).not.toHaveBeenCalled();
  });

  it("does not notify when user assigns a task to themselves", async () => {
    const fromSpy = vi.fn();
    const fakeDb = { from: fromSpy } as unknown as SupabaseClient;

    await notifyTaskAssigned(fakeDb, {
      accountId: "acc-1",
      taskId: "task-1",
      taskTitle: "Auto-tarefa",
      assigneeUserId: "user-1",
      actorUserId: "user-1",
    });

    expect(fromSpy).not.toHaveBeenCalled();
  });
});
