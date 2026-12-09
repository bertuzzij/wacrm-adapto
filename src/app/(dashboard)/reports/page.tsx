import { Suspense } from "react";
import { Loader2 } from "lucide-react";
import { ReportsWorkspace } from "@/adapto/pipeline-reports/components/reports-workspace";

export default function ReportsPage() {
  return (
    <Suspense
      fallback={
        <div className="flex h-64 items-center justify-center">
          <Loader2 className="h-6 w-6 animate-spin text-primary" />
        </div>
      }
    >
      <ReportsWorkspace />
    </Suspense>
  );
}
