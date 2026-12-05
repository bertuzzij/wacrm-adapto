import { describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  cancelScheduledMessagesOnInboundReply,
  processDueScheduledMessages,
} from "./dispatcher";
import type { ScheduledMessage } from "../types";

function makeScheduledMessage(
  overrides: Partial<ScheduledMessage> = {},
): ScheduledMessage {
  return {
    id: "sm-1",
    account_id: "acc-1",
    created_by: "user-1",
    contact_id: "contact-1",
    conversation_id: "conv-1",
    deal_id: null,
    message_type: "text",
    content_text: "Bom dia! Tudo certo para hoje?",
    media_url: null,
    media_path: null,
    filename: null,
    scheduled_for: "2026-12-10T12:00:00.000Z",
    timezone: "America/Sao_Paulo",
    recurrence: "none",
    recurrence_interval: 1,
    recurrence_until: null,
    recurrence_parent_id: null,
    cancel_on_reply: false,
    status: "pending",
    cancel_reason: null,
    error_message: null,
    sent_at: null,
    sent_message_id: null,
    attempts: 0,
    locked_at: null,
    created_at: "2026-12-09T12:00:00.000Z",
    updated_at: "2026-12-09T12:00:00.000Z",
    ...overrides,
  };
}

describe("agenda dispatcher", () => {
  it("skips cancelScheduledMessagesOnInboundReply during historical backfill", async () => {
    const fromSpy = vi.fn();
    const fakeDb = { from: fromSpy } as unknown as SupabaseClient;

    const cancelled = await cancelScheduledMessagesOnInboundReply(fakeDb, {
      accountId: "acc-1",
      contactId: "contact-1",
      conversationId: "conv-1",
      isBackfill: true,
    });

    expect(cancelled).toBe(0);
    expect(fromSpy).not.toHaveBeenCalled();
  });

  it("cancels matching pending messages when contact replies", async () => {
    const selectMock = vi.fn().mockResolvedValue({
      data: [{ id: "sm-1" }, { id: "sm-2" }],
      error: null,
    });
    const orMock = vi.fn().mockReturnValue({ select: selectMock });
    const eq3 = vi.fn().mockReturnValue({ or: orMock });
    const eq2 = vi.fn().mockReturnValue({ eq: eq3 });
    const eq1 = vi.fn().mockReturnValue({ eq: eq2 });
    const updateMock = vi.fn().mockReturnValue({ eq: eq1 });
    const fakeDb = {
      from: vi.fn().mockReturnValue({ update: updateMock }),
    } as unknown as SupabaseClient;

    const cancelled = await cancelScheduledMessagesOnInboundReply(fakeDb, {
      accountId: "acc-1",
      contactId: "contact-1",
      conversationId: "conv-1",
      isBackfill: false,
    });

    expect(cancelled).toBe(2);
    expect(updateMock).toHaveBeenCalledWith({
      status: "cancelled",
      cancel_reason: "contact_replied",
    });
  });

  it("claims due recurring message atomically, sends it, and inserts the next occurrence", async () => {
    const row = makeScheduledMessage({
      recurrence: "daily",
      recurrence_interval: 1,
    });

    const insertedRows: unknown[] = [];
    const updatedPayloads: unknown[] = [];

    const fakeDb = {
      from: (table: string) => {
        if (table !== "adapto_scheduled_messages") {
          throw new Error(`Unexpected table ${table}`);
        }
        return {
          select: () => ({
            eq: () => ({
              lte: () => ({
                order: () => ({
                  limit: async () => ({ data: [row], error: null }),
                }),
              }),
            }),
          }),
          update: (payload: Record<string, unknown>) => {
            updatedPayloads.push(payload);
            if (payload.status === "sending") {
              return {
                eq: () => ({
                  eq: () => ({
                    select: () => ({
                      maybeSingle: async () => ({
                        data: { ...row, status: "sending", attempts: 1 },
                        error: null,
                      }),
                    }),
                  }),
                }),
              };
            }
            return {
              eq: async () => ({ data: null, error: null }),
            };
          },
          insert: async (payload: unknown) => {
            insertedRows.push(payload);
            return { data: null, error: null };
          },
        };
      },
    } as unknown as SupabaseClient;

    const sendMessage = vi.fn().mockResolvedValue({
      messageId: "msg-999",
      whatsappMessageId: "wamid-999",
    });
    const sendPush = vi.fn().mockResolvedValue({
      sent: 0,
      pruned: 0,
      skipped: true,
    });

    const result = await processDueScheduledMessages(
      fakeDb,
      new Date("2026-12-10T12:01:00.000Z"),
      { sendMessage, sendPush },
    );

    expect(result).toEqual({ sent: 1, failed: 0, recurrencesCreated: 1 });
    expect(sendMessage).toHaveBeenCalledTimes(1);
    expect(insertedRows).toHaveLength(1);
    expect(insertedRows[0]).toMatchObject({
      scheduled_for: "2026-12-11T12:00:00.000Z",
      recurrence: "daily",
      recurrence_parent_id: "sm-1",
      status: "pending",
    });
  });

  it("skips sending if atomic claim returns null (already claimed by another worker)", async () => {
    const row = makeScheduledMessage();

    const fakeDb = {
      from: () => ({
        select: () => ({
          eq: () => ({
            lte: () => ({
              order: () => ({
                limit: async () => ({ data: [row], error: null }),
              }),
            }),
          }),
        }),
        update: () => ({
          eq: () => ({
            eq: () => ({
              select: () => ({
                maybeSingle: async () => ({ data: null, error: null }),
              }),
            }),
          }),
        }),
      }),
    } as unknown as SupabaseClient;

    const sendMessage = vi.fn();

    const result = await processDueScheduledMessages(
      fakeDb,
      new Date("2026-12-10T12:01:00.000Z"),
      { sendMessage },
    );

    expect(result).toEqual({ sent: 0, failed: 0, recurrencesCreated: 0 });
    expect(sendMessage).not.toHaveBeenCalled();
  });

  it("marks failed and notifies team when WhatsApp send throws", async () => {
    const row = makeScheduledMessage();
    const notificationsInserted: unknown[] = [];

    const fakeDb = {
      from: (table: string) => {
        if (table === "notifications") {
          return {
            insert: async (rows: unknown[]) => {
              notificationsInserted.push(...rows);
              return { error: null };
            },
          };
        }
        return {
          select: () => ({
            eq: () => ({
              lte: () => ({
                order: () => ({
                  limit: async () => ({ data: [row], error: null }),
                }),
              }),
            }),
          }),
          update: (payload: Record<string, unknown>) => {
            if (payload.status === "sending") {
              return {
                eq: () => ({
                  eq: () => ({
                    select: () => ({
                      maybeSingle: async () => ({
                        data: { ...row, status: "sending", attempts: 1 },
                        error: null,
                      }),
                    }),
                  }),
                }),
              };
            }
            return {
              eq: async () => ({ data: null, error: null }),
            };
          },
        };
      },
    } as unknown as SupabaseClient;

    const sendMessage = vi
      .fn()
      .mockRejectedValue(new Error("WAHA offline"));
    const sendPush = vi.fn().mockResolvedValue({
      sent: 1,
      pruned: 0,
      skipped: false,
    });

    const result = await processDueScheduledMessages(
      fakeDb,
      new Date("2026-12-10T12:01:00.000Z"),
      { sendMessage, sendPush },
    );

    expect(result).toEqual({ sent: 0, failed: 1, recurrencesCreated: 0 });
    expect(notificationsInserted).toHaveLength(1);
    expect(notificationsInserted[0]).toMatchObject({
      type: "scheduled_message_failed",
      user_id: "user-1",
    });
    expect(sendPush).toHaveBeenCalledTimes(1);
  });

  it("sends text followed by audio attachment when both are scheduled together", async () => {
    const row = makeScheduledMessage({
      message_type: "audio",
      content_text: "Oi! Segue o áudio explicando:",
      media_url: "https://cdn/audio.ogg",
      filename: "explicacao.ogg",
      attachments: [
        {
          kind: "audio",
          media_url: "https://cdn/audio.ogg",
          filename: "explicacao.ogg",
        },
      ],
    });

    const fakeDb = {
      from: () => ({
        select: () => ({
          eq: () => ({
            lte: () => ({
              order: () => ({
                limit: async () => ({ data: [row], error: null }),
              }),
            }),
          }),
        }),
        update: (payload: Record<string, unknown>) => {
          if (payload.status === "sending") {
            return {
              eq: () => ({
                eq: () => ({
                  select: () => ({
                    maybeSingle: async () => ({
                      data: { ...row, status: "sending", attempts: 1 },
                      error: null,
                    }),
                  }),
                }),
              }),
            };
          }
          return {
            eq: async () => ({ data: null, error: null }),
          };
        },
      }),
    } as unknown as SupabaseClient;

    const sendMessage = vi
      .fn()
      .mockResolvedValueOnce({ messageId: "msg-text", whatsappMessageId: "w1" })
      .mockResolvedValueOnce({ messageId: "msg-audio", whatsappMessageId: "w2" });

    const result = await processDueScheduledMessages(
      fakeDb,
      new Date("2026-12-10T12:01:00.000Z"),
      { sendMessage },
    );

    expect(result).toEqual({ sent: 1, failed: 0, recurrencesCreated: 0 });
    expect(sendMessage).toHaveBeenCalledTimes(2);
    expect(sendMessage.mock.calls[0]?.[2]).toMatchObject({
      messageType: "text",
      contentText: "Oi! Segue o áudio explicando:",
    });
    expect(sendMessage.mock.calls[1]?.[2]).toMatchObject({
      messageType: "audio",
      mediaUrl: "https://cdn/audio.ogg",
      filename: "explicacao.ogg",
    });
  });
});
