"use client";

// Owner-only role picker for one teammate on Settings > Team.

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Loader2 } from "lucide-react";
import { toast } from "@/components/ui/Toaster";
import { changeMemberRole } from "@/app/(app)/settings/actions";

const ROLES = [
  { value: "owner", label: "Owner" },
  { value: "admin", label: "Admin" },
  { value: "member", label: "Member" },
  { value: "support", label: "Support" },
] as const;

export function MemberRoleSelect({ userId, name, role }: { userId: string; name: string; role: string }) {
  const router = useRouter();
  const [value, setValue] = useState(role);
  const [pending, start] = useTransition();

  const change = (next: string) => {
    const prev = value;
    setValue(next);
    start(async () => {
      const res = await changeMemberRole(userId, next);
      if (!res.success) {
        setValue(prev);
        toast.error("Couldn't change the role", res.message);
        return;
      }
      toast.success("Role updated", `${name} is now ${ROLES.find((r) => r.value === next)?.label ?? next}`);
      router.refresh();
    });
  };

  return (
    <span className="inline-flex items-center gap-1.5">
      {pending && <Loader2 className="size-3.5 animate-spin text-text-muted" aria-hidden />}
      <select
        aria-label={`Role for ${name}`}
        value={value}
        disabled={pending}
        onChange={(e) => change(e.target.value)}
        className="h-8 rounded-lg border border-border bg-card px-2 text-xs text-foreground outline-none focus-visible:border-blue-500 focus-visible:ring-1 focus-visible:ring-blue-500/30 cursor-pointer disabled:opacity-60"
      >
        {ROLES.map((r) => (
          <option key={r.value} value={r.value}>
            {r.label}
          </option>
        ))}
      </select>
    </span>
  );
}
