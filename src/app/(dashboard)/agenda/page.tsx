import { Suspense } from "react";
import { Loader2 } from "lucide-react";
import { AgendaWorkspace } from "@/adapto/agenda/components/agenda-workspace";

export default function AgendaPage() {
  return (
    <Suspense
      fallback={
        <div className="flex h-64 items-center justify-center">
          <Loader2 className="h-6 w-6 animate-spin text-primary" />
        </div>
      }
    >
      <AgendaWorkspace />
    </Suspense>
  );
}
