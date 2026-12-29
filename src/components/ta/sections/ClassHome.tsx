import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CARD_PADDING_NO_HEADER } from "@/components/ui/card";
import { cn } from "@/lib/utils";
import { ClipboardCheck, Loader2, Plus, Settings, UsersRound } from "lucide-react";
import { useActiveClass } from "@/lib/classContext";
import { listTodaySessions } from "@/lib/api/sessions";
import { groupSummary, type GroupSetSummary } from "@/lib/api/groups";
import ClassFormDialog from "@/components/ta/dialogs/ClassFormDialog";
import type { ClassWithCohorts, SessionRow } from "@/lib/api/types";
import type { ClassTab, TATab } from "@/lib/taNavigation";

interface ClassHomeProps {
  /** Open a section for the class just made active. */
  onOpen: (tab: TATab, classTab?: ClassTab) => void;
}

/**
 * Today, per class: null while it is being read, "error" if it could not be.
 *
 * Kept apart from the error case on purpose. "No sessions today" is a fact
 * about the class; "could not read today" is a fact about the network, and
 * showing the first when the second is true tells a TA there is no class when
 * there may be one starting.
 */
type Today = SessionRow[] | null | "error";
/** The same three states, for the class's groupings. */
type Grouping = GroupSetSummary[] | null | "error";

/** Up to two lines: how far each grouping has got. */
const groupLines = (g: Grouping): string[] => {
  if (g === null) return ["Checking…"];
  if (g === "error") return ["Could not read the groupings"];
  if (g.length === 0) return ["No groupings yet — set one up"];
  const lines = g.slice(0, 2).map((s) => {
    const state = s.all_locked ? "locked" : !s.is_visible ? "hidden" : s.is_open ? "open" : "closed";
    return `${s.name}: ${s.placed}/${s.students} placed · ${state}`;
  });
  if (g.length > 2) lines.push(`and ${g.length - 2} more`);
  return lines;
};

const timeIn = (iso: string, timeZone: string) => {
  try {
    return new Date(iso).toLocaleTimeString(undefined, {
      hour: "2-digit",
      minute: "2-digit",
      timeZone,
    });
  } catch {
    // An unrecognised zone name should cost the time zone, not the card.
    return new Date(iso).toLocaleTimeString(undefined, {
      hour: "2-digit",
      minute: "2-digit",
    });
  }
};

/** One line that answers "is anything happening in this class today?" */
const todayLine = (today: Today, c: ClassWithCohorts) => {
  if (today === null) return { text: "Checking today…", live: false };
  if (today === "error") return { text: "Could not read today's sessions", live: false };

  const running = today.filter((s) => s.status !== "cancelled");
  if (running.length === 0) return { text: "No sessions today", live: false };

  const open = running.filter((s) => s.status === "open");
  if (open.length > 0) {
    return {
      text:
        open.length === 1
          ? "Check-in is open now"
          : `Check-in is open for ${open.length} sessions`,
      live: true,
    };
  }

  const next = running
    .filter((s) => s.status === "scheduled")
    .sort((a, b) => a.starts_at.localeCompare(b.starts_at))[0];
  const count = `${running.length} session${running.length === 1 ? "" : "s"} today`;
  return next
    ? { text: `${count} · next at ${timeIn(next.starts_at, c.timezone)}`, live: false }
    : { text: `${count} · all finished`, live: false };
};

/**
 * Home: every class as a card, and inside each card what it can do.
 *
 * The sidebar used to be the way in, and every section in it is about one
 * class, chosen in a switcher above it. That put the choice of class in the
 * corner and the choice of feature in the middle, when the TA's question runs
 * the other way: which class, then what to do in it. The cards ask in that
 * order. Opening a tile makes that class the active one and goes to the
 * section, so the rest of the dashboard is exactly as it was.
 *
 * Groups opens the class's groupings (064) and says, per grouping, how many
 * students are placed — the number that matters on the way to a deadline.
 */
const ClassHome = ({ onOpen }: ClassHomeProps) => {
  const { classes, activeClassId, setActiveClassId, refresh, isLoading, error } =
    useActiveClass();
  const [today, setToday] = useState<Record<string, Today>>({});
  const [grouping, setGrouping] = useState<Record<string, Grouping>>({});
  const [formOpen, setFormOpen] = useState(false);

  // One read per class, in parallel, each landing on its own card. A class
  // whose read fails says so on its card and does not take the others with it.
  useEffect(() => {
    let live = true;
    setToday({});
    setGrouping({});
    for (const c of classes) {
      groupSummary(c.id)
        .then((rows) => {
          if (live) setGrouping((prev) => ({ ...prev, [c.id]: rows }));
        })
        .catch(() => {
          if (live) setGrouping((prev) => ({ ...prev, [c.id]: "error" }));
        });
      listTodaySessions(c.id)
        .then((rows) => {
          if (live) setToday((prev) => ({ ...prev, [c.id]: rows }));
        })
        .catch(() => {
          if (live) setToday((prev) => ({ ...prev, [c.id]: "error" }));
        });
    }
    return () => {
      live = false;
    };
  }, [classes]);

  const open = (c: ClassWithCohorts, tab: TATab, classTab?: ClassTab) => {
    setActiveClassId(c.id);
    onOpen(tab, classTab);
  };

  const renderCard = (c: ClassWithCohorts) => {
    const line = todayLine(today[c.id] ?? null, c);
    return (
      <Card key={c.id} className="flex flex-col border-2">
        <CardContent className={cn(CARD_PADDING_NO_HEADER, "flex flex-1 flex-col gap-4")}>
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-semibold">{c.code}</span>
                {c.id === activeClassId && (
                  <Badge variant="outline" className="text-xs">
                    last opened
                  </Badge>
                )}
              </div>
              <p className="truncate text-sm text-muted-foreground">{c.name}</p>
              <p className="mt-1 text-xs text-muted-foreground">
                {c.cohorts.length} cohort{c.cohorts.length === 1 ? "" : "s"}
                {c.cohorts.length > 0 && ` — ${c.cohorts.map((co) => co.label).join(", ")}`}
              </p>
            </div>
            <Button
              size="icon"
              variant="ghost"
              className="shrink-0"
              title={`${c.code} settings`}
              aria-label={`${c.code} settings`}
              onClick={() => open(c, "class", "settings")}
            >
              <Settings className="h-4 w-4" />
            </Button>
          </div>

          <div className="grid flex-1 grid-cols-1 gap-3 sm:grid-cols-2">
            <button
              type="button"
              onClick={() => open(c, "attendance")}
              className="flex flex-col items-start gap-1 rounded-lg border bg-background p-3 text-left transition-colors hover:border-primary hover:bg-accent/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <span className="flex items-center gap-2 font-medium">
                <ClipboardCheck className="h-4 w-4" />
                Attendance
              </span>
              <span
                className={cn(
                  "text-xs",
                  line.live ? "font-medium text-primary" : "text-muted-foreground",
                )}
              >
                {line.text}
              </span>
            </button>

            <button
              type="button"
              onClick={() => open(c, "groups")}
              className="flex flex-col items-start gap-1 rounded-lg border bg-background p-3 text-left transition-colors hover:border-primary hover:bg-accent/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <span className="flex items-center gap-2 font-medium">
                <UsersRound className="h-4 w-4" />
                Groups
              </span>
              {groupLines(grouping[c.id] ?? null).map((l) => (
                <span key={l} className="text-xs text-muted-foreground">
                  {l}
                </span>
              ))}
            </button>
          </div>
        </CardContent>
      </Card>
    );
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Button onClick={() => setFormOpen(true)}>
          <Plus className="mr-2 h-4 w-4" />
          New class
        </Button>
        <Button variant="ghost" onClick={() => onOpen("classes")}>
          All classes and archived
        </Button>
      </div>

      {isLoading ? (
        <div className="flex items-center gap-2 text-sm text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin" />
          Loading…
        </div>
      ) : error ? (
        <p className="text-sm text-destructive">{error}</p>
      ) : classes.length === 0 ? (
        <Card className="border-2 border-dashed">
          <CardContent className={cn(CARD_PADDING_NO_HEADER, "text-center")}>
            <p className="font-medium">No classes yet</p>
            <p className="mt-1 text-sm text-muted-foreground">
              Create one to set its cohorts, when they meet, and who is enrolled.
            </p>
            <Button variant="outline" size="sm" className="mt-3" onClick={() => onOpen("help")}>
              New here? Watch how it works
            </Button>
          </CardContent>
        </Card>
      ) : (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
          {classes.map(renderCard)}
        </div>
      )}

      {/* Same as from All classes: a new class has no meeting days yet. */}
      <ClassFormDialog
        open={formOpen}
        onOpenChange={setFormOpen}
        editing={null}
        onSaved={async (classId) => {
          await refresh();
          setActiveClassId(classId);
          onOpen("class", "sessions");
        }}
      />
    </div>
  );
};

export default ClassHome;
