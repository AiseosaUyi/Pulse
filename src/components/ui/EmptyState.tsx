import Link from "next/link";
import type { LucideIcon } from "lucide-react";
import { ArrowRight } from "lucide-react";

/** Paper-cut illustrations in public/empty, one per area of the app. */
export type EmptyIllustration =
  | "analytics"
  | "intel"
  | "calendar"
  | "leads"
  | "inbox"
  | "ads"
  | "seo"
  | "tasks"
  | "vault";

export type EmptyStateAction =
  | { label: string; href: string; onClick?: never }
  /** For client components: opens a drawer or modal instead of navigating. */
  | { label: string; onClick: () => void; href?: never };

const PRIMARY =
  "inline-flex items-center gap-1.5 rounded-full bg-primary-500 px-4 py-2 text-sm font-medium text-white hover:bg-primary-600 transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary-500";
const SECONDARY = "text-sm font-medium text-primary-500 hover:underline";

function ActionLink({ action, className, arrow }: { action: EmptyStateAction; className: string; arrow?: boolean }) {
  const inner = (
    <>
      {action.label}
      {arrow && <ArrowRight size={14} aria-hidden />}
    </>
  );
  if (action.onClick) {
    return (
      <button type="button" onClick={action.onClick} className={className}>
        {inner}
      </button>
    );
  }
  return (
    <Link href={action.href} className={className}>
      {inner}
    </Link>
  );
}

/**
 * What a page shows when the workspace has no data for it yet: an
 * illustration (or an icon), what
 * the page is for, one line on how it fills up, and the next step. Every
 * feature is on by default, so a new workspace lands on these instead of a
 * "switched off" note or a blank table.
 */
export function EmptyState({
  icon: Icon,
  illustration,
  title,
  description,
  action,
  secondary,
  compact = false,
  children,
}: {
  /** Needed when there is no illustration. */
  icon?: LucideIcon;
  /** Shown instead of the icon. On dark backgrounds it sits on a light tile. */
  illustration?: EmptyIllustration;
  title: string;
  description: React.ReactNode;
  action?: EmptyStateAction;
  secondary?: EmptyStateAction;
  /** Smaller version for a card or panel inside a page. */
  compact?: boolean;
  /** A page's own action control (e.g. an existing "Add" button with its modal). */
  children?: React.ReactNode;
}) {
  return (
    <div
      className={`flex flex-col items-center text-center rounded-2xl border border-dashed border-border bg-card/40 ${
        compact ? "px-5 py-8" : "px-6 py-14"
      }`}
    >
      {illustration ? (
        <div className={`rounded-3xl dark:bg-[#F3EDE6] dark:p-2 ${compact ? "mb-3" : "mb-5"}`}>
          {/* eslint-disable-next-line @next/next/no-img-element -- small static art, no optimisation needed */}
          <img
            src={`/empty/${illustration}.webp`}
            alt=""
            aria-hidden
            width={320}
            height={320}
            loading="lazy"
            decoding="async"
            className={compact ? "size-24" : "size-36 md:size-40"}
          />
        </div>
      ) : Icon ? (
        <div
          className={`rounded-2xl bg-primary-50 dark:bg-primary-500/10 flex items-center justify-center ${
            compact ? "w-10 h-10 mb-3" : "w-14 h-14 mb-4"
          }`}
        >
          <Icon size={compact ? 18 : 24} className="text-primary-500" aria-hidden />
        </div>
      ) : null}
      <h2 className={`font-semibold text-foreground text-balance ${compact ? "text-sm" : "text-base"}`}>{title}</h2>
      <p className={`mt-1.5 max-w-[44ch] text-text-muted ${compact ? "text-xs" : "text-sm"}`}>{description}</p>
      {(action || secondary || children) && (
        <div className="mt-5 flex flex-wrap items-center justify-center gap-3">
          {children}
          {action && <ActionLink action={action} className={PRIMARY} arrow />}
          {secondary && <ActionLink action={secondary} className={SECONDARY} />}
        </div>
      )}
    </div>
  );
}
