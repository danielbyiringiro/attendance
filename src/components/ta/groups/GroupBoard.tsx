import { useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CARD_PADDING_NO_HEADER } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Download,
  Loader2,
  Lock,
  LockOpen,
  Pencil,
  Plus,
  Sparkles,
  Trash2,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { useToast } from "@/hooks/use-toast";
import { toCsv } from "@/lib/csv";
import { downloadCsv } from "@/lib/attendanceExport";
import {
  applyPlan,
  clearGroups,
  createGroup,
  deleteGroup,
  placeStudent,
  setAllLocked,
  updateGroup,
  type Board,
  type BoardStudentRow,
  type GroupRow,
} from "@/lib/api/groups";
import {
  attributeKeys,
  autoAssign,
  evaluateGroup,
  refusal,
  type AssignPlan,
} from "@/lib/groupRules";
import ConfirmDelete from "@/components/ta/ConfirmDelete";
import StudentProfileDialog from "@/components/ta/groups/StudentProfileDialog";

interface GroupBoardProps {
  board: Board;
  classId: string;
  onChanged: () => Promise<void>;
}

const NONE = "__none__";

const nextName = (prefix: string, groups: GroupRow[]) => {
  const re = new RegExp(`^${prefix.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} (\\d+)$`);
  const used = groups.map((g) => Number(re.exec(g.name)?.[1] ?? 0));
  return `${prefix} ${Math.max(0, ...used) + 1}`;
};

/**
 * Who is in which group, and the tools for the deadline: auto-assign whoever
 * is left, move people by hand, lock, export.
 *
 * Staff see everything the rules use — gender, programme, whatever the roster
 * carried — because they are the ones balancing the groups. Moving somebody
 * by hand is allowed even when it breaks a rule; the card then says so.
 */
const GroupBoard = ({ board, classId, onChanged }: GroupBoardProps) => {
  const { toast } = useToast();
  const { set, groups, students, topics } = board;
  const [busy, setBusy] = useState<string | null>(null);
  const [plan, setPlan] = useState<AssignPlan | null>(null);
  const [query, setQuery] = useState("");
  const [renaming, setRenaming] = useState<GroupRow | null>(null);
  const [renameTo, setRenameTo] = useState("");
  const [editing, setEditing] = useState<BoardStudentRow | null>(null);

  // The class's own columns; gender and country are shown and exported apart.
  const keys = useMemo(
    () => attributeKeys(students).filter((k) => k !== "gender" && k !== "country"),
    [students],
  );
  const byGroup = useMemo(() => {
    const m = new Map<string, BoardStudentRow[]>();
    for (const g of groups) m.set(g.id, []);
    for (const s of students) if (s.group_id && m.has(s.group_id)) m.get(s.group_id)!.push(s);
    return m;
  }, [groups, students]);
  const unplaced = students.filter((s) => !s.group_id);
  const placed = students.length - unplaced.length;
  const topicTitle = (id: string | null) => topics.find((t) => t.id === id)?.title ?? null;

  const q = query.trim().toLowerCase();
  const matches = (s: BoardStudentRow) =>
    !q || s.student_id.toLowerCase().includes(q) || (s.name ?? "").toLowerCase().includes(q);

  const run = async (label: string, fn: () => Promise<unknown>, done?: string) => {
    setBusy(label);
    try {
      await fn();
      await onChanged();
      if (done) toast({ title: done });
    } catch (e) {
      toast({
        title: "That did not work",
        description: e instanceof Error ? e.message : "Unexpected error.",
        variant: "destructive",
      });
    } finally {
      setBusy(null);
    }
  };

  const move = (s: BoardStudentRow, target: string) => {
    const groupId = target === NONE ? null : target;
    if (groupId) {
      const members = (byGroup.get(groupId) ?? []).filter((m) => m.student_id !== s.student_id);
      const why = refusal(members, s, set);
      if (why) {
        toast({
          title: why === "full" ? "That group is now over its size" : "That group now breaks a rule",
          description: "Moved anyway — staff can. Its card says what is wrong.",
        });
      }
    }
    void run(`move-${s.student_id}`, () => placeStudent(set.id, s.student_id, groupId));
  };

  const proposeAutoAssign = () => {
    const p = autoAssign(
      students.map((s) => ({ ...s, attributes: s.attributes ?? {} })),
      groups.map((g) => ({ id: g.id, name: g.name, locked: g.locked })),
      set,
    );
    if (p.placements.length === 0) {
      toast({ title: "Everybody already has a group" });
      return;
    }
    setPlan(p);
  };

  const exportCsv = () => {
    const header = ["Group", "Topic", "Student ID", "Name", "Cohort", "Email", "Gender", "Country", ...keys];
    const rows: string[][] = [];
    for (const g of groups) {
      for (const s of byGroup.get(g.id) ?? []) {
        rows.push([g.name, topicTitle(g.topic_id) ?? "", s.student_id, s.name ?? "", s.cohort,
          s.email ?? "", s.gender ?? "", s.country ?? "", ...keys.map((k) => s.attributes?.[k] ?? "")]);
      }
    }
    for (const s of unplaced) {
      rows.push(["(no group)", "", s.student_id, s.name ?? "", s.cohort, s.email ?? "",
        s.gender ?? "", s.country ?? "", ...keys.map((k) => s.attributes?.[k] ?? "")]);
    }
    downloadCsv(toCsv(header, rows), `${set.name.replace(/[^\w-]+/g, "_")}_groups.csv`);
  };

  const details = (s: BoardStudentRow) =>
    [s.gender, s.country, ...keys.map((k) => s.attributes?.[k])].filter(Boolean).join(" · ");

  const moveSelect = (s: BoardStudentRow) => (
    <Select value={s.group_id ?? NONE} onValueChange={(v) => move(s, v)}>
      <SelectTrigger className="h-8 w-36 shrink-0 text-xs" aria-label={`Move ${s.name ?? s.student_id}`}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value={NONE}>No group</SelectItem>
        {groups.map((g) => (
          <SelectItem key={g.id} value={g.id}>
            {g.name} ({byGroup.get(g.id)?.length ?? 0}/{set.max_size})
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );

  const studentLine = (s: BoardStudentRow) => (
    <li key={s.student_id} className="flex items-center justify-between gap-2 py-1.5">
      <button
        type="button"
        className="min-w-0 text-left hover:underline"
        onClick={() => setEditing(s)}
        title="Edit gender, email and attributes"
      >
        <span className="block truncate text-sm">
          {s.name ?? <span className="text-muted-foreground">No name</span>}
          {s.auto_placed && (
            <Badge variant="outline" className="ml-2 px-1 py-0 text-[10px]">auto</Badge>
          )}
        </span>
        <span className="block truncate text-xs text-muted-foreground">
          {s.student_id}
          {details(s) && ` · ${details(s)}`}
        </span>
      </button>
      {moveSelect(s)}
    </li>
  );

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <p className="mr-auto text-sm">
          <span className="font-medium">{placed}</span> of {students.length} placed ·{" "}
          {groups.length} group{groups.length === 1 ? "" : "s"}
          {!set.is_visible && <span className="text-muted-foreground"> · hidden from students</span>}
          {set.is_visible && !set.is_open && <span className="text-muted-foreground"> · closed</span>}
        </p>
        <Button size="sm" onClick={proposeAutoAssign} disabled={busy !== null || unplaced.length === 0}>
          <Sparkles className="mr-1 h-4 w-4" />
          Auto-assign the rest
        </Button>
        <Button
          size="sm"
          variant="outline"
          disabled={busy !== null}
          onClick={() => void run("new", () => createGroup(set.id, nextName(set.group_prefix, groups)))}
        >
          <Plus className="mr-1 h-4 w-4" />
          New group
        </Button>
        <Button
          size="sm"
          variant="outline"
          disabled={busy !== null || groups.length === 0}
          onClick={() => {
            const lock = groups.some((g) => !g.locked);
            void run("lock", () => setAllLocked(set.id, lock), lock ? "All groups locked" : "All groups unlocked");
          }}
        >
          {groups.some((g) => !g.locked) ? <Lock className="mr-1 h-4 w-4" /> : <LockOpen className="mr-1 h-4 w-4" />}
          {groups.some((g) => !g.locked) ? "Lock all" : "Unlock all"}
        </Button>
        <Button size="sm" variant="outline" onClick={exportCsv} disabled={students.length === 0}>
          <Download className="mr-1 h-4 w-4" />
          CSV
        </Button>
      </div>

      {students.length > 8 && (
        <Input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Find a student by name or ID"
          className="max-w-sm"
        />
      )}

      {unplaced.length > 0 && (
        <Card className="border-2 border-dashed">
          <CardContent className={CARD_PADDING_NO_HEADER}>
            <p className="font-medium">Without a group ({unplaced.length})</p>
            <ul className="mt-2 divide-y">{unplaced.filter(matches).map(studentLine)}</ul>
          </CardContent>
        </Card>
      )}

      {groups.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          No groups yet.{" "}
          {set.formation_mode === "self"
            ? set.is_open && set.is_visible
              ? "Students can start them now, or auto-assign everybody."
              : "Open the grouping to students in Rules & settings, or auto-assign everybody."
            : "Auto-assign everybody, or make groups and move students in."}
        </p>
      ) : (
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
          {groups.map((g) => {
            const members = byGroup.get(g.id) ?? [];
            const { issues, needs } = evaluateGroup(members, set);
            const status = issues.length ? "bad" : needs.length ? "need" : "ok";
            const shown = members.filter(matches);
            return (
              <Card key={g.id} className={cn("border-2", status === "bad" && "border-destructive/50")}>
                <CardContent className={cn(CARD_PADDING_NO_HEADER, "space-y-2")}>
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="truncate font-semibold">{g.name}</p>
                      <p className="text-xs text-muted-foreground">
                        {members.length}/{set.max_size}
                        {topicTitle(g.topic_id) && ` · ${topicTitle(g.topic_id)}`}
                      </p>
                    </div>
                    <div className="flex shrink-0 items-center gap-1">
                      <Badge
                        variant="outline"
                        className={cn(
                          "text-[10px]",
                          status === "ok" && "border-success/50 text-success",
                          status === "need" && "border-warning/50 text-warning",
                          status === "bad" && "border-destructive/50 text-destructive",
                        )}
                      >
                        {status === "ok" ? "complete" : status === "need" ? "forming" : "breaks a rule"}
                      </Badge>
                      <Button
                        size="icon"
                        variant="ghost"
                        className="h-7 w-7"
                        title={g.locked ? "Unlock: students can join and leave" : "Lock: nobody joins or leaves"}
                        aria-label={g.locked ? `Unlock ${g.name}` : `Lock ${g.name}`}
                        disabled={busy !== null}
                        onClick={() => void run(`lock-${g.id}`, () => updateGroup(g.id, { locked: !g.locked }))}
                      >
                        {g.locked ? <Lock className="h-3.5 w-3.5" /> : <LockOpen className="h-3.5 w-3.5 opacity-50" />}
                      </Button>
                      <Button
                        size="icon"
                        variant="ghost"
                        className="h-7 w-7"
                        title="Rename"
                        aria-label={`Rename ${g.name}`}
                        onClick={() => {
                          setRenaming(g);
                          setRenameTo(g.name);
                        }}
                      >
                        <Pencil className="h-3.5 w-3.5" />
                      </Button>
                      <Button
                        size="icon"
                        variant="ghost"
                        className="h-7 w-7"
                        title={members.length ? "Delete — its members go back to no group" : "Delete"}
                        aria-label={`Delete ${g.name}`}
                        disabled={busy !== null}
                        onClick={() => void run(`del-${g.id}`, () => deleteGroup(g.id), `${g.name} deleted`)}
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </Button>
                    </div>
                  </div>
                  {issues.length > 0 && (
                    <p className="text-xs text-destructive">{issues.join("; ")}</p>
                  )}
                  {needs.length > 0 && (
                    <p className="text-xs text-warning">Still needs: {needs.join(", ")}</p>
                  )}
                  {members.length === 0 ? (
                    <p className="text-xs text-muted-foreground">Empty</p>
                  ) : (
                    <ul className="divide-y">{shown.map(studentLine)}</ul>
                  )}
                </CardContent>
              </Card>
            );
          })}
        </div>
      )}

      {groups.length > 0 && (
        <div className="pt-2">
          <ConfirmDelete
            label="Clear every group"
            confirmLabel={`Delete all ${groups.length} groups`}
            warning="Every group in this grouping goes, and everybody is back to no group. Topics stay. This cannot be undone."
            onConfirm={() => void run("clear", () => clearGroups(set.id), "All groups cleared")}
            isWorking={busy === "clear"}
            size="sm"
          />
        </div>
      )}

      <Dialog open={plan !== null} onOpenChange={(o) => !o && setPlan(null)}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Auto-assign</DialogTitle>
            <DialogDescription>
              {plan && (
                <>
                  Places {plan.placements.length} student{plan.placements.length === 1 ? "" : "s"}
                  {plan.new_groups.length > 0 &&
                    `, opening ${plan.new_groups.length} new group${plan.new_groups.length === 1 ? "" : "s"}`}
                  . Groups students chose, groups you filled by hand, and locked groups keep their members.
                  Anybody auto-assign placed before may be moved again.
                </>
              )}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setPlan(null)}>
              Cancel
            </Button>
            <Button
              disabled={busy !== null}
              onClick={() => {
                const p = plan!;
                void run("assign", () => applyPlan(set.id, p), "Placed").then(() => setPlan(null));
              }}
            >
              {busy === "assign" && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              Place them
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={renaming !== null} onOpenChange={(o) => !o && setRenaming(null)}>
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle>Rename group</DialogTitle>
          </DialogHeader>
          <Input value={renameTo} maxLength={60} onChange={(e) => setRenameTo(e.target.value)} autoFocus />
          <DialogFooter>
            <Button variant="outline" onClick={() => setRenaming(null)}>
              Cancel
            </Button>
            <Button
              disabled={!renameTo.trim() || busy !== null}
              onClick={() => {
                const g = renaming!;
                void run("rename", () => updateGroup(g.id, { name: renameTo.trim() })).then(() => setRenaming(null));
              }}
            >
              Save
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <StudentProfileDialog
        student={editing}
        classId={classId}
        attributeKeys={keys}
        onClose={() => setEditing(null)}
        onSaved={onChanged}
      />
    </div>
  );
};

export default GroupBoard;
