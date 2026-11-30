// Pure rules for the workflow board. No I/O here so the rules are unit-tested
// on their own (tests/unit/task-workflow.test.ts).
//
// An occurrence is either open (status "pending" or "missed", sitting in one of
// the WorkStatus columns) or done. Moving a card is decided by decideMove();
// the server action then carries out the decision.

import type { WorkStatus } from "@/lib/types/tasks";

export type BoardColumn = WorkStatus | "done";

export const BOARD_COLUMNS: { id: BoardColumn; label: string }[] = [
  { id: "todo", label: "To do" },
  { id: "in_progress", label: "In progress" },
  { id: "in_review", label: "In review" },
  { id: "changes_requested", label: "Changes needed" },
  { id: "blocked", label: "Blocked" },
  { id: "done", label: "Done" },
];

export const COLUMN_LABEL: Record<BoardColumn, string> = Object.fromEntries(
  BOARD_COLUMNS.map((c) => [c.id, c.label])
) as Record<BoardColumn, string>;

export type MoveDecision =
  | { kind: "noop" }
  | { kind: "error"; error: string }
  /** Stay open, just change the column. */
  | { kind: "set"; workStatus: WorkStatus; notifyApprovers: boolean }
  /** Mark the occurrence done (runs the normal completion checks: proof, checklist). */
  | { kind: "complete"; approvedByMover: boolean }
  /** Undo a done occurrence, then put it in this column. */
  | { kind: "reopen"; workStatus: WorkStatus };

export function decideMove(params: {
  from: BoardColumn;
  to: BoardColumn;
  needsApproval: boolean;
  isApprover: boolean;
}): MoveDecision {
  const { from, to, needsApproval, isApprover } = params;
  if (from === to) return { kind: "noop" };

  if (to === "changes_requested" && !isApprover) {
    return { kind: "error", error: "Only an approver can send work back for changes" };
  }

  if (to === "done") {
    if (needsApproval && !isApprover) {
      // The work is finished from the doer's side: it waits for an approver.
      if (from === "in_review") return { kind: "noop" };
      return { kind: "set", workStatus: "in_review", notifyApprovers: true };
    }
    return { kind: "complete", approvedByMover: needsApproval && isApprover };
  }

  if (from === "done") {
    return { kind: "reopen", workStatus: to };
  }

  return { kind: "set", workStatus: to, notifyApprovers: to === "in_review" };
}

/** Which column a loaded occurrence belongs in. */
export function columnFor(occ: { status: string; workStatus?: WorkStatus | null }): BoardColumn | null {
  if (occ.status === "done") return "done";
  if (occ.status === "pending" || occ.status === "missed") return occ.workStatus ?? "todo";
  return null; // excused / skipped stay off the workflow board
}

/**
 * Finds @mentions of team people in a comment. Matches "@Full Name" first,
 * then "@FirstName", case-insensitive, and only at a word boundary so an
 * email address like "bola@school.ng" is not a mention.
 */
export function parseMentions(
  body: string,
  people: { id: string; name: string }[]
): string[] {
  const found = new Set<string>();
  const text = body.toLowerCase();
  const candidates: { id: string; key: string }[] = [];
  for (const p of people) {
    const full = p.name.trim().toLowerCase();
    if (!full) continue;
    candidates.push({ id: p.id, key: full });
    const first = full.split(/\s+/)[0];
    if (first && first !== full) candidates.push({ id: p.id, key: first });
  }
  // Longest keys first so "@Ada Obi" wins over "@Ada".
  candidates.sort((a, b) => b.key.length - a.key.length);

  for (const c of candidates) {
    const needle = "@" + c.key;
    let from = 0;
    while (true) {
      const at = text.indexOf(needle, from);
      if (at === -1) break;
      const before = at === 0 ? " " : text[at - 1];
      const after = text[at + needle.length] ?? " ";
      if (!/[a-z0-9._-]/.test(before) && !/[a-z0-9]/.test(after)) {
        found.add(c.id);
        break;
      }
      from = at + 1;
    }
  }
  return [...found];
}

/**
 * Who gets an email about a comment. Mentioned people get a "mention" email;
 * the assignee, the creator and watchers get a "comment" email. Nobody gets
 * both, and the author never gets their own.
 */
export function commentRecipients(params: {
  authorPersonId: string | null;
  ownerPersonId: string | null;
  creatorPersonId: string | null;
  watcherPersonIds: string[];
  mentionPersonIds: string[];
}): { mention: string[]; comment: string[] } {
  const skip = params.authorPersonId;
  const mention = [...new Set(params.mentionPersonIds)].filter((id) => id && id !== skip);
  const mentionSet = new Set(mention);
  const comment = [
    ...new Set(
      [params.ownerPersonId, params.creatorPersonId, ...params.watcherPersonIds].filter(
        (id): id is string => Boolean(id)
      )
    ),
  ].filter((id) => id !== skip && !mentionSet.has(id));
  return { mention, comment };
}

/**
 * Approvers come from tenants.settings.taskApproverPersonIds. With none set,
 * workspace owners and admins approve.
 */
export function isApproverFor(params: {
  approverPersonIds: string[];
  userPersonIds: string[];
  role: string;
}): boolean {
  if (params.approverPersonIds.length === 0) {
    return params.role === "owner" || params.role === "admin";
  }
  return params.userPersonIds.some((id) => params.approverPersonIds.includes(id));
}
