import { timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { runAgendaTick } from "@/adapto/agenda/server/dispatcher";

/**
 * Endpoint HTTP para drenar mensagens agendadas e lembretes da Agenda sob
 * demanda ou por um cron externo.
 *
 * Em ambiente self-hosted Docker o agendador interno (`src/instrumentation.ts`)
 * já executa `runAgendaTick()` automaticamente a cada 30s; este endpoint existe
 * como redundância e compatibilidade com ambientes serverless.
 */
export async function GET(request: Request) {
  const expected = process.env.AUTOMATION_CRON_SECRET;
  if (!expected) {
    return NextResponse.json({ error: "cron not configured" }, { status: 503 });
  }

  const supplied = request.headers.get("x-cron-secret") ?? "";
  const suppliedBuf = Buffer.from(supplied);
  const expectedBuf = Buffer.from(expected);
  if (
    suppliedBuf.length !== expectedBuf.length ||
    !timingSafeEqual(suppliedBuf, expectedBuf)
  ) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const summary = await runAgendaTick();
  return NextResponse.json(summary);
}
