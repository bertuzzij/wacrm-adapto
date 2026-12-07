export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const [{ startAgendaScheduler }, { startInstagramScheduler }] =
      await Promise.all([
        import("@/adapto/agenda/server/scheduler"),
        import("@/adapto/channels/server/instagram-scheduler"),
      ]);
    startAgendaScheduler();
    startInstagramScheduler();
  }
}
