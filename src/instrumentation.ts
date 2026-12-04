export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { startAgendaScheduler } = await import(
      "@/adapto/agenda/server/scheduler"
    );
    startAgendaScheduler();
  }
}
