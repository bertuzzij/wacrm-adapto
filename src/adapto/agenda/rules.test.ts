import { describe, expect, it } from "vitest";
import {
  buildMonthGrid,
  buildQuickSchedulePresets,
  buildWeekDays,
  computeNextRecurrence,
  computeReminderAt,
  formatRecurrenceLabel,
  formatReminderOffsetLabel,
  normalizeScheduledAttachments,
  normalizeTimezone,
  planScheduledDeliverySteps,
  renderReminderTemplate,
  validateAgendaEventInput,
  validateScheduledMessageInput,
} from "./rules";

describe("agenda rules", () => {
  it("computes reminder timestamps accurately", () => {
    expect(computeReminderAt("2026-12-10T15:00:00.000Z", 15)).toBe(
      "2026-12-10T14:45:00.000Z",
    );
    expect(computeReminderAt("2026-12-10T15:00:00.000Z", 0)).toBe(
      "2026-12-10T15:00:00.000Z",
    );
    expect(computeReminderAt("2026-12-10T15:00:00.000Z", null)).toBeNull();
    expect(computeReminderAt("2026-12-10T15:00:00.000Z", -5)).toBeNull();
  });

  it("validates agenda event inputs", () => {
    expect(
      validateAgendaEventInput({
        title: "Reunião comercial",
        starts_at: "2026-12-10T15:00:00.000Z",
        ends_at: "2026-12-10T16:00:00.000Z",
      }),
    ).toEqual({ ok: true });

    expect(
      validateAgendaEventInput({
        title: "   ",
        starts_at: "2026-12-10T15:00:00.000Z",
      }).ok,
    ).toBe(false);

    expect(
      validateAgendaEventInput({
        title: "Fim antes do início",
        starts_at: "2026-12-10T16:00:00.000Z",
        ends_at: "2026-12-10T15:00:00.000Z",
      }).ok,
    ).toBe(false);

    expect(
      validateAgendaEventInput({
        title: "Sem contato no lembrete WhatsApp",
        starts_at: "2026-12-10T15:00:00.000Z",
        whatsapp_reminder_enabled: true,
        whatsapp_reminder_minutes_before: 60,
        whatsapp_reminder_message: "Lembrete!",
      }).ok,
    ).toBe(false);

    expect(
      validateAgendaEventInput({
        title: "Com contato no lembrete WhatsApp",
        starts_at: "2026-12-10T15:00:00.000Z",
        contact_id: "contact-1",
        whatsapp_reminder_enabled: true,
        whatsapp_reminder_minutes_before: 60,
        whatsapp_reminder_message: "Lembrete!",
      }),
    ).toEqual({ ok: true });
  });

  it("validates scheduled message inputs for text and media", () => {
    expect(
      validateScheduledMessageInput({
        contact_id: "c1",
        message_type: "text",
        content_text: "Oi, tudo bem?",
        scheduled_for: "2026-12-10T15:00:00.000Z",
      }),
    ).toEqual({ ok: true });

    expect(
      validateScheduledMessageInput({
        contact_id: "c1",
        message_type: "text",
        content_text: "   ",
        scheduled_for: "2026-12-10T15:00:00.000Z",
      }).ok,
    ).toBe(false);

    expect(
      validateScheduledMessageInput({
        conversation_id: "conv-1",
        message_type: "image",
        media_url: "https://example.supabase.co/storage/v1/object/public/chat-media/a.jpg",
        content_text: "Proposta",
        scheduled_for: "2026-12-10T15:00:00.000Z",
      }),
    ).toEqual({ ok: true });

    expect(
      validateScheduledMessageInput({
        conversation_id: "conv-1",
        message_type: "document",
        media_url: "",
        scheduled_for: "2026-12-10T15:00:00.000Z",
      }).ok,
    ).toBe(false);

    expect(
      validateScheduledMessageInput({
        contact_id: "c1",
        message_type: "text",
        content_text: "Recorrente",
        scheduled_for: "2026-12-10T15:00:00.000Z",
        recurrence: "daily",
        recurrence_until: "2026-12-09T15:00:00.000Z",
      }).ok,
    ).toBe(false);

    expect(
      validateScheduledMessageInput({
        contact_id: "c1",
        content_text: "Oi! Segue o áudio com os detalhes",
        attachments: [
          {
            kind: "audio",
            media_url: "https://example.supabase.co/storage/v1/object/public/chat-media/a.ogg",
            filename: "detalhes.ogg",
          },
        ],
        scheduled_for: "2026-12-10T15:00:00.000Z",
      }),
    ).toEqual({ ok: true });
  });

  it("plans WhatsApp delivery steps for text + optional attachments", () => {
    // Texto puro
    expect(planScheduledDeliverySteps("Olá!", [])).toEqual([
      { messageType: "text", contentText: "Olá!" },
    ]);

    // 1 imagem + texto curto -> 1 mensagem com legenda
    expect(
      planScheduledDeliverySteps("Segue a foto", [
        { kind: "image", media_url: "https://cdn/img.jpg", filename: "img.jpg" },
      ]),
    ).toEqual([
      {
        messageType: "image",
        contentText: "Segue a foto",
        mediaUrl: "https://cdn/img.jpg",
        filename: "img.jpg",
      },
    ]);

    // Texto + áudio -> envia texto primeiro e depois o áudio
    expect(
      planScheduledDeliverySteps("Ouça esse recado", [
        { kind: "audio", media_url: "https://cdn/a.ogg", filename: "a.ogg" },
      ]),
    ).toEqual([
      { messageType: "text", contentText: "Ouça esse recado" },
      { messageType: "audio", mediaUrl: "https://cdn/a.ogg", filename: "a.ogg" },
    ]);

    // Texto + múltiplos anexos -> texto primeiro, depois cada anexo em ordem
    expect(
      planScheduledDeliverySteps("Proposta completa", [
        { kind: "document", media_url: "https://cdn/p.pdf", filename: "p.pdf" },
        { kind: "audio", media_url: "https://cdn/a.ogg", filename: "a.ogg" },
      ]),
    ).toEqual([
      { messageType: "text", contentText: "Proposta completa" },
      { messageType: "document", mediaUrl: "https://cdn/p.pdf", filename: "p.pdf" },
      { messageType: "audio", mediaUrl: "https://cdn/a.ogg", filename: "a.ogg" },
    ]);

    // Fallback de colunas legadas
    expect(
      normalizeScheduledAttachments({
        message_type: "image",
        media_url: "https://cdn/legacy.png",
        filename: "legacy.png",
      }),
    ).toEqual([
      {
        kind: "image",
        media_url: "https://cdn/legacy.png",
        media_path: null,
        filename: "legacy.png",
      },
    ]);
  });

  it("computes next recurrence for daily, weekly, and monthly (with end-of-month clamping)", () => {
    // 09:00 America/Sao_Paulo = 12:00 UTC
    expect(
      computeNextRecurrence({
        scheduledFor: "2026-01-10T12:00:00.000Z",
        recurrence: "daily",
        interval: 1,
        timezone: "America/Sao_Paulo",
      }),
    ).toBe("2026-01-11T12:00:00.000Z");

    expect(
      computeNextRecurrence({
        scheduledFor: "2026-01-10T12:00:00.000Z",
        recurrence: "weekly",
        interval: 2,
        timezone: "America/Sao_Paulo",
      }),
    ).toBe("2026-01-24T12:00:00.000Z");

    // 31 de janeiro → 28 de fevereiro (2026 não é bissexto)
    expect(
      computeNextRecurrence({
        scheduledFor: "2026-01-31T12:00:00.000Z",
        recurrence: "monthly",
        interval: 1,
        timezone: "America/Sao_Paulo",
      }),
    ).toBe("2026-02-28T12:00:00.000Z");

    // Respeita recurrence_until
    expect(
      computeNextRecurrence({
        scheduledFor: "2026-01-10T12:00:00.000Z",
        recurrence: "daily",
        interval: 1,
        timezone: "America/Sao_Paulo",
        until: "2026-01-10T23:59:59.000Z",
      }),
    ).toBeNull();

    // none sempre retorna null
    expect(
      computeNextRecurrence({
        scheduledFor: "2026-01-10T12:00:00.000Z",
        recurrence: "none",
      }),
    ).toBeNull();
  });

  it("renders WhatsApp reminder templates with pt-BR formatting", () => {
    const rendered = renderReminderTemplate(
      'Olá {{nome}}, lembrete: "{{titulo}}" dia {{data}} às {{hora}}.',
      {
        contactName: "Maria Silva",
        title: "Visita técnica",
        startsAt: "2026-12-15T17:30:00.000Z", // 14:30 BRT
        timezone: "America/Sao_Paulo",
      },
    );
    expect(rendered).toBe(
      'Olá Maria, lembrete: "Visita técnica" dia 15/12/2026 às 14:30.',
    );
  });

  it("builds calendar grids and human labels", () => {
    expect(buildMonthGrid(2026, 11)).toHaveLength(42);
    expect(buildWeekDays(new Date(2026, 11, 4))).toHaveLength(7);
    expect(normalizeTimezone("Invalid/Zone")).toBe("America/Sao_Paulo");
    expect(formatReminderOffsetLabel(60)).toBe("1 hora antes");
    expect(formatReminderOffsetLabel(1440)).toBe("1 dia antes");
    expect(formatRecurrenceLabel("weekly", 1)).toBe("Semanalmente");
    expect(buildQuickSchedulePresets(new Date("2026-12-04T13:00:00.000Z")).length).toBeGreaterThanOrEqual(3);
  });
});
