import { Suspense } from 'react';
import { Loader2 } from 'lucide-react';
import { InstagramWorkspace } from '@/adapto/instagram/components/instagram-workspace';

export default function InstagramPage() {
  return (
    <Suspense
      fallback={
        <div className="flex h-64 items-center justify-center">
          <Loader2 className="h-6 w-6 animate-spin text-primary" />
        </div>
      }
    >
      <InstagramWorkspace />
    </Suspense>
  );
}
