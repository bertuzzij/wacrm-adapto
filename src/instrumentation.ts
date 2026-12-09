export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const [
      { startAgendaScheduler },
      { startInstagramScheduler },
      { startAstraCallsBridge },
      { startPipelineArchiveScheduler },
    ] = await Promise.all([
      import("@/adapto/agenda/server/scheduler"),
      import("@/adapto/channels/server/instagram-scheduler"),
      import("@/adapto/whatsapp-calls/bridge"),
      import("@/adapto/pipeline-reports/server/scheduler"),
    ]);
    startAgendaScheduler();
    startInstagramScheduler();
    startAstraCallsBridge();
    startPipelineArchiveScheduler();
  }
}
