"use client";

import { useMemo, useState, useTransition } from "react";
import { CheckCircle2, Columns3, MessageSquareWarning, ShieldCheck, UserCog } from "lucide-react";
import { EmptyState } from "@/components/ui/EmptyState";
import { Button } from "@/components/ui/button";
import { toast } from "@/components/ui/Toaster";
import {
  approveOccurrenceAction,
  moveOccurrenceAction,
  requestChangesAction,
  setTaskApproversAction,
} from "@/lib/actions/task-workflow";
import { BOARD_COLUMNS, columnFor, type BoardColumn } from "@/lib/tasks/workflow";
import { getTenantToday } from "@/lib/tasks/date-utils";
import type { TaskOccurrence, TeamPerson } from "@/lib/types/tasks";

interface WorkflowTabProps {
  occurrences: TaskOccurrence[];
  people: TeamPerson[];
  userPersonIds: string[];
  approverPersonIds: string[];
  isApprover: boolean;
  isAdmin: boolean;
  onOpenTask: (occ: TaskOccurrence) => void;
  onCreateTask?: () => void;
}

const COLUMN_TONE: Record<BoardColumn, string> = {
  todo: "border-t-gray-400",
  in_progress: "border-t-primary-500",
  in_review: "border-t-warning-500",
  changes_requested: "border-t-error-500",
  blocked: "border-t-gray-700",
  done: "border-t-success-500",
};

const PRIORITY_DOT: Record<string, string> = {
  urgent: "bg-error-500",
  high: "bg-warning-500",
  normal: "bg-primary-500",
  low: "bg-gray-400",
};

export function WorkflowTab({
  occurrences,
  people,
  userPersonIds,
  approverPersonIds,
  isApprover,
  isAdmin,
  onOpenTask,
  onCreateTask,
}: WorkflowTabProps) {
  const [items, setItems] = useState(occurrences);
  // Re-sync when the server sends fresh data (e.g. after creating a task),
  // keeping optimistic moves in between.
  const [seen, setSeen] = useState(occurrences);
  if (occurrences !== seen) {
    setSeen(occurrences);
    setItems(occurrences);
  }
  const [filterPerson, setFilterPerson] = useState<string>("all");
  const [filterTag, setFilterTag] = useState<string>("all");
  const [dragId, setDragId] = useState<string | null>(null);
  const [overCol, setOverCol] = useState<BoardColumn | null>(null);
  const [changesFor, setChangesFor] = useState<string | null>(null);
  const [changesNote, setChangesNote] = useState("");
  const [editingApprovers, setEditingApprovers] = useState(false);
  const [approvers, setApprovers] = useState<string[]>(approverPersonIds);
  const [isPending, startTransition] = useTransition();
  const today = getTenantToday();

  const allTags = useMemo(
    () => Array.from(new Set(items.flatMap((o) => o.task?.tags ?? []))).sort(),
    [items]
  );

  const visible = items.filter((o) => {
    if (filterPerson === "me" && !userPersonIds.includes(o.ownerPersonId)) return false;
    if (filterPerson !== "all" && filterPerson !== "me" && o.ownerPersonId !== filterPerson) return false;
    if (filterTag !== "all" && !(o.task?.tags ?? []).includes(filterTag)) return false;
    return true;
  });

  const byColumn = (col: BoardColumn) =>
    visible
      .filter((o) => columnFor(o) === col)
      .sort((a, b) => (a.occursOn < b.occursOn ? -1 : a.occursOn > b.occursOn ? 1 : 0));

  const nameOf = (id: string) => people.find((p) => p.id === id)?.name ?? "Unassigned";

  function applyMove(occ: TaskOccurrence, to: BoardColumn) {
    const before = items;
    // Optimistic: show it where it's going; the server may send it to review instead.
    setItems((prev) =>
      prev.map((o) =>
        o.id === occ.id
          ? to === "done"
            ? { ...o, status: "done" }
            : { ...o, status: o.status === "done" ? "pending" : o.status, workStatus: to }
          : o
      )
    );
    startTransition(async () => {
      const res = await moveOccurrenceAction(occ.id, to);
      if (!res.success) {
        setItems(before);
        toast.error("Couldn't move it", res.error);
        return;
      }
      if (res.movedTo && res.movedTo !== to) {
        setItems((prev) =>
          prev.map((o) =>
            o.id === occ.id
              ? res.movedTo === "done"
                ? { ...o, status: "done" }
                : { ...o, status: o.status === "done" ? "pending" : o.status, workStatus: res.movedTo as TaskOccurrence["workStatus"] }
              : o
          )
        );
      }
      if (res.message) toast.success(res.message);
    });
  }

  function approve(occ: TaskOccurrence) {
    startTransition(async () => {
      const res = await approveOccurrenceAction(occ.id);
      if (!res.success) return toast.error("Couldn't approve it", res.error);
      setItems((prev) => prev.map((o) => (o.id === occ.id ? { ...o, status: "done" } : o)));
      toast.success("Approved");
    });
  }

  function sendBack(occ: TaskOccurrence) {
    const note = changesNote.trim();
    if (!note) return;
    startTransition(async () => {
      const res = await requestChangesAction(occ.id, note);
      if (!res.success) return toast.error("Couldn't send it back", res.error);
      setItems((prev) =>
        prev.map((o) =>
          o.id === occ.id ? { ...o, status: "pending", workStatus: "changes_requested" } : o
        )
      );
      setChangesFor(null);
      setChangesNote("");
      toast.success("Sent back with your note");
    });
  }

  function saveApprovers() {
    startTransition(async () => {
      const res = await setTaskApproversAction(approvers);
      if (!res.success) return toast.error("Couldn't save approvers", res.error);
      setEditingApprovers(false);
      toast.success("Approvers saved");
    });
  }

  return (
    <div className="space-y-4">
      {/* Filters + approvers */}
      <div className="flex flex-wrap items-center gap-3 p-3 rounded-xl border border-border bg-card">
        <select
          aria-label="Filter by person"
          value={filterPerson}
          onChange={(e) => setFilterPerson(e.target.value)}
          className="h-8 px-2.5 rounded-lg border border-border bg-background text-foreground text-xs"
        >
          <option value="all">Everyone</option>
          {userPersonIds.length > 0 && <option value="me">My tasks</option>}
          {people
            .filter((p) => p.active)
            .map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
        </select>
        <select
          aria-label="Filter by tag"
          value={filterTag}
          onChange={(e) => setFilterTag(e.target.value)}
          className="h-8 px-2.5 rounded-lg border border-border bg-background text-foreground text-xs"
        >
          <option value="all">All tags</option>
          {allTags.map((t) => (
            <option key={t} value={t}>
              #{t}
            </option>
          ))}
        </select>

        <div className="ml-auto flex items-center gap-2 text-xs text-text-muted">
          <ShieldCheck size={14} />
          <span>
            Approvers:{" "}
            <span className="text-foreground font-medium">
              {approvers.length ? approvers.map(nameOf).join(", ") : "owners and admins"}
            </span>
          </span>
          {isAdmin && (
            <Button size="sm" variant="outline" className="h-7 text-xs" onClick={() => setEditingApprovers((v) => !v)}>
              <UserCog size={13} className="mr-1" /> Change
            </Button>
          )}
        </div>
      </div>

      {editingApprovers && (
        <div className="p-3 rounded-xl border border-border bg-card space-y-2">
          <p className="text-xs text-text-muted">
            Approvers get an email when work moves to In review, and only they can approve or ask for changes.
          </p>
          <div className="flex flex-wrap gap-1.5">
            {people
              .filter((p) => p.active)
              .map((p) => {
                const on = approvers.includes(p.id);
                return (
                  <button
                    key={p.id}
                    type="button"
                    aria-pressed={on}
                    onClick={() => setApprovers(on ? approvers.filter((x) => x !== p.id) : [...approvers, p.id])}
                    className={`px-2.5 py-1 rounded-full text-xs border ${
                      on ? "bg-primary-500 text-white border-primary-500" : "bg-muted text-foreground border-border"
                    }`}
                  >
                    {p.name}
                  </button>
                );
              })}
          </div>
          <Button size="sm" className="h-8 text-xs" onClick={saveApprovers} disabled={isPending}>
            Save approvers
          </Button>
        </div>
      )}

      {items.length === 0 && (
        <EmptyState
          icon={Columns3}
          illustration="tasks"
          title="No one-off tasks on the board yet"
          description="Create a task with a due date and it starts in To do. Move it along as work happens; tasks that need approval stop at In review until an approver says yes."
          action={onCreateTask ? { label: "Create a task", onClick: onCreateTask } : undefined}
        />
      )}

      {/* Board */}
      <div className="flex gap-3 overflow-x-auto pb-2">
        {BOARD_COLUMNS.map((col) => {
          const list = byColumn(col.id);
          return (
            <section
              key={col.id}
              aria-label={col.label}
              onDragOver={(e) => {
                e.preventDefault();
                setOverCol(col.id);
              }}
              onDragLeave={() => setOverCol((c) => (c === col.id ? null : c))}
              onDrop={(e) => {
                e.preventDefault();
                setOverCol(null);
                const occ = items.find((o) => o.id === dragId);
                setDragId(null);
                if (occ) applyMove(occ, col.id);
              }}
              className={`min-w-[230px] w-[230px] flex-shrink-0 rounded-xl border border-border border-t-4 ${COLUMN_TONE[col.id]} bg-card/50 p-2 space-y-2 ${
                overCol === col.id ? "ring-2 ring-primary-500/40" : ""
              }`}
            >
              <header className="flex items-center justify-between px-1 pt-1">
                <h3 className="text-xs font-semibold text-foreground">{col.label}</h3>
                <span className="text-[11px] text-text-muted tabular-nums">{list.length}</span>
              </header>

              {list.length === 0 && (
                <p className="text-[11px] text-text-muted px-1 py-3">Nothing here.</p>
              )}

              {list.map((occ) => {
                const overdue = occ.status !== "done" && occ.occursOn < today;
                const current = columnFor(occ) as BoardColumn;
                return (
                  <article
                    key={occ.id}
                    draggable
                    onDragStart={() => setDragId(occ.id)}
                    onDragEnd={() => setDragId(null)}
                    className={`relative rounded-lg border border-border bg-background p-2.5 space-y-2 cursor-grab active:cursor-grabbing ${
                      dragId === occ.id ? "opacity-50" : ""
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => onOpenTask(occ)}
                      className="text-left text-xs font-semibold text-foreground hover:underline leading-snug"
                    >
                      <span className={`inline-block w-1.5 h-1.5 rounded-full mr-1.5 align-middle ${PRIORITY_DOT[occ.task?.priority ?? "normal"]}`} />
                      {occ.task?.title ?? "Task"}
                    </button>

                    <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-text-muted">
                      <span>{occ.owner?.name ?? nameOf(occ.ownerPersonId)}</span>
                      <span aria-hidden>·</span>
                      <span className={overdue ? "text-error-500 font-semibold" : ""}>
                        {overdue ? "Overdue " : "Due "}
                        {occ.occursOn}
                      </span>
                      {occ.task?.needsApproval && (
                        <span className="px-1.5 py-0.5 rounded bg-warning-500/10 text-warning-500">needs approval</span>
                      )}
                    </div>

                    {(occ.task?.tags ?? []).length > 0 && (
                      <div className="flex flex-wrap gap-1">
                        {occ.task!.tags.map((t) => (
                          <span key={t} className="px-1.5 py-0.5 rounded bg-muted text-[10px] text-text-muted">
                            #{t}
                          </span>
                        ))}
                      </div>
                    )}

                    {current === "in_review" && isApprover && (
                      <div className="flex gap-1.5">
                        <Button size="sm" className="h-7 text-[11px] flex-1" onClick={() => approve(occ)} disabled={isPending}>
                          <CheckCircle2 size={12} className="mr-1" /> Approve
                        </Button>
                        <Button
                          size="sm"
                          variant="outline"
                          className="h-7 text-[11px] flex-1"
                          onClick={() => {
                            setChangesFor(changesFor === occ.id ? null : occ.id);
                            setChangesNote("");
                          }}
                        >
                          <MessageSquareWarning size={12} className="mr-1" /> Changes
                        </Button>
                      </div>
                    )}

                    {changesFor === occ.id && (
                      <div className="space-y-1.5">
                        <label htmlFor={`changes-${occ.id}`} className="sr-only">
                          What needs to change
                        </label>
                        <textarea
                          id={`changes-${occ.id}`}
                          value={changesNote}
                          onChange={(e) => setChangesNote(e.target.value)}
                          placeholder="What needs to change?"
                          rows={3}
                          className="w-full rounded-md border border-border bg-background p-2 text-xs"
                        />
                        <Button size="sm" className="h-7 text-[11px] w-full" onClick={() => sendBack(occ)} disabled={!changesNote.trim() || isPending}>
                          Send back
                        </Button>
                      </div>
                    )}

                    <label className="block">
                      <span className="sr-only">Move to</span>
                      <select
                        value={current}
                        onChange={(e) => applyMove(occ, e.target.value as BoardColumn)}
                        className="w-full h-7 px-2 rounded-md border border-border bg-background text-[11px] text-text-muted"
                      >
                        {BOARD_COLUMNS.map((c) => (
                          <option key={c.id} value={c.id}>
                            {c.id === current ? `In: ${c.label}` : `Move to ${c.label}`}
                          </option>
                        ))}
                      </select>
                    </label>
                  </article>
                );
              })}
            </section>
          );
        })}
      </div>
      <p className="text-[11px] text-text-muted">
        Drag a card or use its menu. One-off tasks show here; daily and weekly habits stay on Today.
      </p>
    </div>
  );
}
