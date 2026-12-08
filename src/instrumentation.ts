export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const [{ startAgendaScheduler }, { startInstagramScheduler }, { startAstraCallsBridge }] =
      await Promise.all([
        import("@/adapto/agenda/server/scheduler"),
        import("@/adapto/channels/server/instagram-scheduler"),
        import("@/adapto/whatsapp-calls/bridge"),
      ]);
    startAgendaScheduler();
    startInstagramScheduler();
    startAstraCallsBridge();
  }
}
