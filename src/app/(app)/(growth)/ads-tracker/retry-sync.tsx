"use client";

import { useTransition } from "react";
import { useRouter } from "next/navigation";
import { Loader2 } from "lucide-react";
import { toast } from "@/components/ui/Toaster";
import { retryAdSyncAction } from "@/lib/actions/ads-control";

export function RetrySync() {
  const router = useRouter();
  const [pending, start] = useTransition();
  return (
    <button
      type="button"
      disabled={pending}
      onClick={() =>
        start(async () => {
          const res = await retryAdSyncAction();
          if (!res.success) toast.error("Couldn't sync", res.error);
          else toast.success("Synced", res.failed ? `${res.failed} account still failing.` : "Numbers are up to date.");
          router.refresh();
        })
      }
      className="inline-flex items-center gap-1 font-medium text-primary-500 hover:underline disabled:opacity-60"
    >
      {pending && <Loader2 className="size-3 animate-spin" aria-hidden />}
      {pending ? "Syncing" : "Retry"}
    </button>
  );
}
