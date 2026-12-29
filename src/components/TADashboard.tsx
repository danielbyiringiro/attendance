import { useCallback, useEffect, useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Card, CardContent, CardHeader, CardTitle, CARD_PADDING_NO_HEADER } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import SessionWindowBadge, {
  SessionWindowNote,
} from "@/components/ta/SessionWindowBadge";
import LiveIndicator from "@/components/ta/LiveIndicator";
import { useNow } from "@/lib/useNow";
import { sessionWindow } from "@/lib/sessionWindow";
import { useLiveClass } from "@/lib/useLiveClass";
import { useSoundPreference } from "@/lib/useSoundPreference";
import { playCheckInBeep } from "@/lib/checkInSound";
import SoundToggle from "@/components/SoundToggle";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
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
import { Calendar } from "@/components/ui/calendar";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { Checkbox } from "@/components/ui/checkbox";
import { supabase } from "@/lib/supabase";
import {
  Settings,
  Users,
  UserCheck,
  UserX,
  Timer,
  RefreshCw,
  Presentation,
  Shield,
  History,
  CheckCircle2,
  XCircle,
  Calendar as CalendarIcon,
  Search,
  ClipboardCheck,
  UserPlus,
  FileUp,
  UserMinus,
  CalendarDays,
  CalendarCheck,
  Flag,
  Copy,
  ChevronDown,
  ChevronRight,
  Download,
  Loader2,
} from "lucide-react";
import { useToast } from "@/hooks/use-toast";
import { format } from "date-fns";
import { cn } from "@/lib/utils";
import AttendanceExportDialog from "@/components/AttendanceExportDialog";
import AbsenceHistoryDialog from "@/components/ta/AbsenceHistoryDialog";
import AddCheckInTime from "@/components/ta/AddCheckInTime";
import Classes from "@/components/ta/sections/Classes";
import ClassHome from "@/components/ta/sections/ClassHome";
import Groups from "@/components/ta/sections/Groups";
import ClassArea from "@/components/ta/sections/ClassArea";
import type { ClassTab, TATab } from "@/lib/taNavigation";
import Admin from "@/components/ta/sections/Admin";
import Help from "@/components/ta/sections/Help";
import { CircleHelp } from "lucide-react";
import SessionActions from "@/components/ta/SessionActions";
import SessionRosterDialog from "@/components/ta/SessionRosterDialog";
import SessionRollCall from "@/components/ta/SessionRollCall";
import PresentDialog from "@/components/ta/PresentDialog";
import ThemeToggle from "@/components/ThemeToggle";
import AccessibilitySettings from "@/components/AccessibilitySettings";
import StudentRoster, {
  type StudentStanding,
} from "@/components/ta/StudentRoster";
import StudentDetailDialog from "@/components/ta/StudentDetailDialog";
import StudentPickerList from "@/components/ta/StudentPickerList";
import AnalyticsOverview from "@/components/ta/AnalyticsOverview";
import RosterUpload from "@/components/ta/RosterUpload";
import WeeklyAbsenceThreshold from "@/components/ta/WeeklyAbsenceThreshold";
import { useActiveClass } from "@/lib/classContext";
import {
  DEFAULT_WEEKLY_ABSENCE_THRESHOLD,
  reportableAbsences,
  thresholdPhrase,
} from "@/lib/weeklyAbsence";
import {
  dropEnrolment,
  listEnrolments,
  upsertEnrolments,
} from "@/lib/api/enrolment";
import {
  attendanceLog,
  excuseRange,
  isAbsentState,
  isPresentState,
  setAttendanceState,
  studentTotals,
  type AttendanceLog,
} from "@/lib/api/attendance";
import { listTodaySessions, syncSessions } from "@/lib/api/sessions";
import type { SessionRow } from "@/lib/api/types";
import {
  addDays,
  fromDateStr,
  mondayOf,
  toDateStr,
  todayStr,
  weekKeyOf,
} from "@/lib/dates";
import { requirementOf } from "@/lib/attendanceRule";
import ConfirmDelete from "@/components/ta/ConfirmDelete";
import AnnouncementNudge from "@/components/ta/AnnouncementNudge";
import PausedBanner from "@/components/ta/PausedBanner";
import PausedInterrupt from "@/components/ta/PausedInterrupt";
import { useServiceState } from "@/lib/useServiceState";

interface Student {
  id: string;
  cohort: string;
  timestamp: Date;
  name?: string;
}

interface RosterStudent {
  student_id: string;
  cohort: "A" | "B" | "C" | string;
  name?: string;
}

interface TADashboardProps {
  activeSection?: TATab;
  /** Which tab of the Class page, when activeSection is "class". */
  classTab: ClassTab;
  /** Go to another section, and optionally a tab of the Class page. */
  onNavigate: (tab: TATab, classTab?: ClassTab) => void;
  /** 049: Help has been opened, so the sidebar's unread dot can clear. */
  onHelpRead?: () => void;
  /** 055: only an admin can resume a paused app, so only they are told how. */
  isAdmin?: boolean;
  /** 059: the feedback form says whose name is going with the report. */
  yourName?: string | null;
  onLogout: () => void;
}

interface WeeklyAbsence {
  student_id: string;
  cohort: string;
  name?: string;
  absentDays: string[]; // YYYY-MM-DD dates they were absent
  frequency: number;
}

interface WeekReport {
  weekNumber: number;
  startStr: string; // Monday (YYYY-MM-DD)
  rangeLabel: string; // e.g. "Jan 27 – Jan 29"
  absences: WeeklyAbsence[]; // sorted by frequency desc
}

interface FlaggedRecord {
  id: string;
  student_id: string;
  session_date: string;
  status: string;
  created_at: string;
  /** Added by migration 016. A flag belongs to one class. */
  class_id: string | null;
  session_id: string | null;
}

/**
 * Above this many cohorts, the cohort filter goes back to a dropdown.
 *
 * Eight fits on one line at the width the card gets on a laptop and still wraps
 * to two rows on a phone without pushing the card title around. A class with
 * more sections than that is rare enough that the menu is the better trade.
 */
const COHORT_PICKER_MAX = 8;

const TADashboard = ({
  activeSection = "attendance",
  classTab,
  onNavigate,
  onHelpRead,
  isAdmin = false,
  yourName = null,
  onLogout,
}: TADashboardProps) => {
  const [selectedCohort, setSelectedCohort] = useState("all");
  /*
   * Searching today's two lists.
   *
   * The roster has had a search for a while, and the list a TA actually stands
   * in front of — who is here, who is not — did not. In a class of forty,
   * answering "is Ama in?" meant reading the whole column.
   *
   * One box over both tabs on purpose: the question is about a person, and
   * which list they are in is the answer, not part of the question.
   */
  const [todayQuery, setTodayQuery] = useState("");
  /*
   * Which day Analytics is showing, so the list under it can answer for that
   * day rather than for the whole term — which is what the Students tab
   * answers, and made the two screens duplicates.
   */
  const [analyticsDay, setAnalyticsDay] = useState<string | null>(todayStr());
  const { toast } = useToast();

  // The roster is the active class's enrolments, not every student in the
  // database. It used to arrive as a prop from Index.tsx, which selected the
  // whole `students` table — so every screen below showed the same people
  // regardless of which class was picked in the sidebar.
  const { activeClass, activeClassId, cohorts, refresh } = useActiveClass();
  const [roster, setRoster] = useState<RosterStudent[]>([]);
  const [isRosterLoading, setIsRosterLoading] = useState(false);

  // Today's sessions and who is marked present at them.
  //
  // This arrived as a prop from Index.tsx, read out of present_students for
  // "today" across every class at once. It is now the attendance recorded
  // against this class's sessions today — which is the same thing the roster,
  // the analytics and the exporter count.
  const [todaySessions, setTodaySessions] = useState<SessionRow[]>([]);
  // Which session's roster is open — "who is missing" is the question a TA has
  // mid-class, and the count alone does not answer it.
  const [rosterFor, setRosterFor] = useState<SessionRow | null>(null);
  const [rollCallFor, setRollCallFor] = useState<SessionRow | null>(null);
  /*
   * Which session is up on screen, by id rather than by row.
   *
   * todaySessions is kept live by realtime and the poll, so looking the row
   * up on every render means the presenter dialog changes when auto-open
   * mints a PIN or the window closes. Holding a copied row would freeze it at
   * the moment the button was pressed.
   */
  const [presentId, setPresentId] = useState<string | null>(null);
  const presenting = todaySessions.find((s) => s.id === presentId) ?? null;
  const [presentStudents, setPresentStudents] = useState<Student[]>([]);
  /*
   * When today's data was last read, and whether a read is in flight.
   *
   * Shown rather than kept internal: a screen that updates itself is
   * indistinguishable from one that has quietly stopped, and the TA has no
   * other way to tell. An age that ticks up is the evidence.
   */
  const [lastLoadedAt, setLastLoadedAt] = useState<Date | null>(null);
  const [isTodayLoading, setIsTodayLoading] = useState(false);
  /*
   * Whether this database can open and close sessions by itself.
   *
   * False until migration 031 is applied. The distinction has to reach the
   * screen: with the sweep, "not opened yet" is a matter of seconds and the TA
   * should wait; without it, nothing is ever going to happen and they need to
   * press the button. Telling them the first while the second is true is how
   * somebody stands in front of a class waiting for a PIN.
   */
  const [canSweep, setCanSweep] = useState(true);

  const loadToday = useCallback(async () => {
    if (!activeClassId) {
      setTodaySessions([]);
      setPresentStudents([]);
      return;
    }
    setIsTodayLoading(true);
    try {
      // Open what is due and close what has expired, then read. Doing it in
      // this order means the list the TA sees is the state after the sweep
      // rather than one refresh behind it.
      const sweep = await syncSessions();
      setCanSweep(sweep.available);

      const sessions = await listTodaySessions(activeClassId);
      setTodaySessions(sessions);

      const today = todayStr();
      const log = await attendanceLog(activeClassId, { from: today, to: today });
      setPresentStudents(
        log.marks
          .filter((m) => isPresentState(m.state))
          .map((m) => ({
            id: m.student_id,
            cohort: m.cohort_label,
            timestamp: m.marked_at ? new Date(m.marked_at) : new Date(),
          })),
      );
      setLastLoadedAt(new Date());
    } catch (e) {
      console.error("Could not load today's sessions:", e);
      setTodaySessions([]);
      setPresentStudents([]);
    } finally {
      setIsTodayLoading(false);
    }
  }, [activeClassId]);

  useEffect(() => {
    void loadToday();
  }, [loadToday]);

  const loadRoster = useCallback(async () => {
    if (!activeClassId) {
      setRoster([]);
      return;
    }
    setIsRosterLoading(true);
    try {
      const rows = await listEnrolments(activeClassId);
      setRoster(
        rows.map((r) => ({
          student_id: r.student_id,
          cohort: r.cohort_label,
          name: r.name ?? undefined,
        })),
      );
    } catch (e) {
      console.error("Failed to load the roster:", e);
      toast({
        title: "Could not load the roster",
        description: e instanceof Error ? e.message : "Unexpected error.",
        variant: "destructive",
      });
      setRoster([]);
    } finally {
      setIsRosterLoading(false);
    }
  }, [activeClassId, toast]);

  useEffect(() => {
    void loadRoster();
  }, [loadRoster]);

  /*
   * Always on, once a second.
   *
   * Not conditional: see the note on somethingIsCounting below. A countdown is
   * displayed to the second, and this is also the heartbeat that lets the page
   * notice a class has come into range, so switching it off is what broke
   * auto-open the first time.
   */
  const now = useNow(true, 1000);

  /*
   * Is anything live, or close enough to be worth polling hard for?
   *
   * Read off `now` rather than a fresh Date, so it is recomputed on every tick.
   * The first version of this gated BOTH the clock and the poll on this value,
   * which could not work: with both switched off nothing re-rendered, so
   * nothing re-evaluated the condition, so it never became true. A dashboard
   * opened an hour before class sat inert until somebody touched it, and the
   * sweep that opens sessions never ran. The thing meant to wake it up was the
   * thing it had turned off.
   */
  const somethingIsCounting = todaySessions.some((sn) => {
    const w = sessionWindow(sn, now);
    return w.phase !== "done" && w.phase !== "not_opened"
      ? true
      : w.msUntilChange !== null && w.msUntilChange < 60 * 60 * 1000;
  });

  /*
   * Check-ins arrive while the TA watches, so the screen has to move by itself.
   *
   * Realtime carries the check-ins. The poll is the backstop, and it is also
   * what runs the open/close sweep, so it can never be off entirely — a session
   * that is due to open cannot open itself on a screen that has stopped asking.
   * Two minutes when nothing is happening, twenty seconds when it is.
   */
  //
  // And heard: a beep for each student who checks in, muted from the button
  // beside Refresh on the attendance tab and remembered on this computer.
  const [checkInSound, setCheckInSound] = useSoundPreference(
    "attendance.sound.dashboard",
  );
  useLiveClass(activeClassId, loadToday, {
    active: true,
    pollMs: somethingIsCounting ? 20_000 : 120_000,
    onCheckIn: () => {
      if (checkInSound) playCheckInBeep();
    },
  });

  const cohortIdByLabel = new Map(cohorts.map((c) => [c.label, c.id]));
  const [showHistoryDialog, setShowHistoryDialog] = useState(false);

  /*
   * A student opened from today's lists on the attendance tab.
   *
   * The same record dialog the Students tab opens. This tab only holds today's
   * log and the dialog shows a whole term, so the class's log is read when a
   * student is clicked, and again after a correction so the open dialog's
   * numbers follow it.
   */
  const [detailStudent, setDetailStudent] = useState<StudentStanding | null>(
    null,
  );
  const [detailLog, setDetailLog] = useState<AttendanceLog | null>(null);
  const [openingStudentId, setOpeningStudentId] = useState<string | null>(
    null,
  );

  const openStudentDetail = async (studentId: string, cohortLabel: string) => {
    // One at a time: a second click while the first is loading is ignored.
    if (!activeClassId || openingStudentId !== null) return;
    setOpeningStudentId(studentId);
    try {
      const log = await attendanceLog(activeClassId);
      // The roster's entry when there is one, for the name; otherwise what
      // the row itself knew.
      const entry = roster.find((r) => r.student_id === studentId) ?? {
        student_id: studentId,
        cohort: cohortLabel,
      };
      setDetailLog(log);
      setDetailStudent({
        ...entry,
        ...studentTotals(log, entry.student_id, cohortIdByLabel.get(entry.cohort)),
      });
    } catch (e) {
      toast({
        title: "Could not open the student",
        description: e instanceof Error ? e.message : "Unexpected error.",
        variant: "destructive",
      });
    } finally {
      setOpeningStudentId(null);
    }
  };

  /**
   * Enter or Space on a row opens it, as a click does. Only when the row itself
   * has focus: Enter on the Mark Present button inside it presses that button.
   */
  const openOnKey = (e: React.KeyboardEvent, open: () => void) => {
    if (e.target !== e.currentTarget) return;
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      open();
    }
  };

  /*
   * After a correction or an edit in the dialog.
   *
   * The lists behind are re-read either way. The dialog's own numbers are
   * updated only if it is still open on the same student: saving an edit
   * closes the dialog straight after calling this, and a log that arrives
   * afterwards must not reopen it on an ID that may just have changed.
   */
  const refreshStudentDetail = async () => {
    void loadToday();
    void loadRoster();
    if (!detailStudent || !activeClassId) return;
    const openId = detailStudent.student_id;
    try {
      const log = await attendanceLog(activeClassId);
      setDetailLog(log);
      setDetailStudent((current) =>
        current && current.student_id === openId
          ? {
              ...current,
              ...studentTotals(
                log,
                current.student_id,
                cohortIdByLabel.get(current.cohort),
              ),
            }
          : current,
      );
    } catch {
      // The dialog keeps what it showed; the lists behind were still re-read.
    }
  };
  // "day" answers "who missed this session"; "student" answers "who is missing
  // too many", which is a different question and needs the whole term.

  // Weekly absence search state
  const [showWeeklyAbsenceDialog, setShowWeeklyAbsenceDialog] = useState(false);
  const [weeklyAbsenceDate, setWeeklyAbsenceDate] = useState<Date | undefined>(
    undefined,
  );
  const [weeklyAbsences, setWeeklyAbsences] = useState<WeeklyAbsence[]>([]);
  const [isLoadingWeeklyAbsences, setIsLoadingWeeklyAbsences] = useState(false);
  const [weeklyAbsenceCohortFilter, setWeeklyAbsenceCohortFilter] =
    useState("all");

  /*
   * A threshold typed into the Weekly Absences dialog and not saved yet.
   *
   * The weeks follow it straight away, so the effect of a number is seen
   * before it is kept. Closing the dialog drops it: an unsaved number must
   * not quietly become what the report uses next time.
   */
  const [previewWeeklyThreshold, setPreviewWeeklyThreshold] = useState<
    number | null
  >(null);
  useEffect(() => {
    if (!showWeeklyAbsenceDialog) setPreviewWeeklyThreshold(null);
  }, [showWeeklyAbsenceDialog]);

  // Weekly report (week-by-week, copy-paste rows for the spreadsheet). The
  // log is kept and the weeks derived from it, so changing the date range
  // below regroups what is already loaded instead of fetching again.
  const [weeklyLog, setWeeklyLog] = useState<AttendanceLog | null>(null);
  /*
   * Names for the report, dropped students included. The dashboard's roster
   * leaves out anyone dropped from the class, but their absences from before
   * they were dropped are still in the term — and someone who stopped coming
   * tends to have the most, so they led the list as a bare ID.
   */
  const [reportNames, setReportNames] = useState<Map<string, string>>(
    new Map(),
  );
  /*
   * The dates the report covers. Both empty is the whole term, which is what
   * the report always showed; either end can be set on its own. Not saved:
   * a range is a question asked once, not a setting of the class.
   */
  const [absenceRange, setAbsenceRange] = useState({ from: "", to: "" });
  /** Typed threshold for the range total; empty follows the weekly one. */
  const [rangeThresholdInput, setRangeThresholdInput] = useState("");
  const [isBuildingReport, setIsBuildingReport] = useState(false);
  // Lecturer (instructor) + FI are configured per cohort.
  const [reportPairs, setReportPairs] = useState<
    Record<string, { instructor: string; fi: string }>
  >({
    A: { instructor: "", fi: "" },
    B: { instructor: "", fi: "" },
    C: { instructor: "", fi: "" },
  });
  const [expandedWeeks, setExpandedWeeks] = useState<Set<number>>(new Set());

  // Add/Remove student state
  const [showAddStudentDialog, setShowAddStudentDialog] = useState(false);
  const [showRosterUpload, setShowRosterUpload] = useState(false);
  // Reported up by StudentRoster, which owns the filters. null until it
  // first reports, so the heading shows the plain class size on load.
  const [visibleStudents, setVisibleStudents] = useState<number | null>(null);
  const [addStudentId, setAddStudentId] = useState("");
  const [addStudentName, setAddStudentName] = useState("");
  // A cohort label of the active class, not one of three fixed letters.
  const [addStudentCohort, setAddStudentCohort] = useState("");
  const [showRemoveStudentDialog, setShowRemoveStudentDialog] = useState(false);
  const [studentToRemove, setStudentToRemove] = useState<{
    student_id: string;
    cohort: "A" | "B" | "C";
    name?: string;
  } | null>(null);

  // Attendance CSV export (date range + cohort/student scope).
  const [showExportDialog, setShowExportDialog] = useState(false);

  const [showFlaggedDialog, setShowFlaggedDialog] = useState(false);
  const [flaggedRecords, setFlaggedRecords] = useState<FlaggedRecord[]>([]);
  const [isLoadingFlagged, setIsLoadingFlagged] = useState(false);

  // Excused absence ("absent with permission") state
  const [showExcusedDialog, setShowExcusedDialog] = useState(false);
  const [excusedStudent, setExcusedStudent] = useState<{
    student_id: string;
    cohort: "A" | "B" | "C" | string;
    name?: string;
  } | null>(null);
  const [excusedStartDate, setExcusedStartDate] = useState<Date | undefined>(
    undefined,
  );
  const [excusedEndDate, setExcusedEndDate] = useState<Date | undefined>(
    undefined,
  );
  const [excusedReason, setExcusedReason] = useState("");
  const [isSavingExcused, setIsSavingExcused] = useState(false);

  const allStudents = roster.map((r) => r.student_id);
  const rosterIds = new Set(allStudents);
  /**
   * Which cohort a student is in, from their enrolment.
   *
   * This replaces inferCohort, which guessed by looking for the letters A, B
   * or C anywhere in the student ID — so it put every ID containing an "A"
   * into cohort A and everyone else into C. It was only ever reachable when
   * the roster lookup failed, and the roster is now the class's enrolments,
   * where the cohort is a fact rather than a guess.
   */
  const cohortOf = (studentId: string): string =>
    roster.find((r) => r.student_id === studentId)?.cohort ?? "";


  // Only this class's disputes.
  //
  // This selected every flagged row in the database. RLS on `flagged` did not
  // exist until migration 016, so one class's disputes appeared in another's —
  // and because the student's NAME is looked up in the roster of the class
  // being viewed, it came back empty while their ID rendered anyway. A TA saw
  // a bare student number belonging to a class that was not theirs.
  const loadFlaggedRecords = async () => {
    if (!activeClassId) {
      setFlaggedRecords([]);
      return;
    }
    setIsLoadingFlagged(true);
    const { data, error } = await supabase
      .from("flagged")
      .select("*")
      .eq("class_id", activeClassId)
      .eq("status", "flagged")
      .order("created_at", { ascending: false });

    if (error) {
      console.error("Failed to load flagged records:", error);
      toast({
        title: "Error",
        description: "Failed to load flagged records",
        variant: "destructive",
      });
    } else {
      setFlaggedRecords(data || []);
    }
    setIsLoadingFlagged(false);
  };

  const handleResolveFlag = async (
    record: FlaggedRecord,
    resolution: "accepted" | "denied",
  ) => {
    try {
      // Accepting a flag marks the student present at the session they say they
      // attended. This used to insert a present_students row timestamped noon
      // UTC "to ensure UTC mapping matches date" — a fudge that existed because
      // the day a check-in belonged to was inferred from its timestamp. The
      // session owns its date now, so the mark attaches to the session.
      if (resolution === "accepted") {
        if (!activeClassId) throw new Error("No class selected.");
        const log = await attendanceLog(activeClassId, {
          from: record.session_date,
          to: record.session_date,
          cohortId: cohortIdByLabel.get(cohortOf(record.student_id)),
        });
        const session = log.sessions.find((sn) => sn.status !== "cancelled");
        if (!session) {
          throw new Error(
            `No session on ${record.session_date} for that student's cohort.`,
          );
        }
        await setAttendanceState(
          session.session_id,
          record.student_id,
          "present",
        );
      }

      const { error: updateError } = await supabase
        .from("flagged")
        .update({ status: resolution })
        .eq("id", record.id);

      if (updateError) throw updateError;

      toast({
        title: "Success",
        description: `Record marked as ${resolution}.`,
      });
      await loadFlaggedRecords();
    } catch (error) {
      console.error("Error resolving flag:", error);
      toast({
        title: "Error",
        description: "Failed to resolve flag.",
        variant: "destructive",
      });
    }
  };

  // Only count students who are actually on the roster, and never count the same
  // student twice. This guarantees "present" can never exceed total enrolled even
  // if the attendance table contains duplicates or records for removed students.
  const validPresentStudents = Array.from(
    new Map(
      presentStudents.filter((s) => rosterIds.has(s.id)).map((s) => [s.id, s]),
    ).values(),
  );

  /** The roster's name for an ID, when it has one. */
  const nameOf = (id: string) =>
    roster.find((r) => r.student_id === id)?.name ?? "";

  // Name or ID, either way round, ignoring case — a TA reading a name off a
  // screen and a TA reading an ID off a card are the same search.
  const matchesToday = (id: string, name?: string | null) => {
    const q = todayQuery.trim().toLowerCase();
    if (!q) return true;
    return (
      id.toLowerCase().includes(q) || (name ?? "").toLowerCase().includes(q)
    );
  };

  const filteredPresentStudents = (
    selectedCohort === "all"
      ? validPresentStudents
      : validPresentStudents.filter(
          (student) => student.cohort === selectedCohort,
        )
  ).filter((student) => matchesToday(student.id, student.name));

  const presentStudentIds = validPresentStudents.map((s) => s.id);
  const absentStudents = allStudents.filter(
    (id) => !presentStudentIds.includes(id),
  );
  const filteredAbsentStudents = (
    selectedCohort === "all"
      ? absentStudents
      : absentStudents.filter((id) => {
          const rosterEntry = roster.find((r) => r.student_id === id);
          const cohort = rosterEntry ? rosterEntry.cohort : cohortOf(id);
          return cohort === selectedCohort;
        })
  ).filter((id) =>
    matchesToday(id, roster.find((r) => r.student_id === id)?.name),
  );

  // Per-cohort report settings (lecturer + FI), for the active class.
  //
  // report_settings had `cohort` as its PRIMARY KEY, so two classes could
  // never both have a Cohort A — they shared one row and overwrote each
  // other's instructor names. cohort_report_settings, which migration 005
  // built and nothing has read until now, is keyed by cohort_id.
  useEffect(() => {
    if (!activeClassId) return;
    (async () => {
      const { data, error } = await supabase
        .from("cohort_report_settings")
        .select("cohort_id, instructor_name, fi_name, cohorts(label)")
        .eq("class_id", activeClassId);
      if (error) {
        console.error("Failed to load report settings:", error);
        return;
      }
      setReportPairs(
        Object.fromEntries(
          ((data ?? []) as unknown as Array<{
            instructor_name: string;
            fi_name: string;
            cohorts: { label: string } | null;
          }>)
            .filter((row) => row.cohorts !== null)
            .map((row) => [
              row.cohorts!.label,
              {
                instructor: row.instructor_name || "",
                fi: row.fi_name || "",
              },
            ]),
        ),
      );
    })();
  }, [activeClassId]);

  // Enrol a student in the active class.
  //
  // This used to INSERT into `students`, which is the global person registry:
  // adding someone to one class made them appear in every class, and a student
  // taking two courses collided on the primary key. It now goes through
  // upsert_enrolments, which reuses an existing student row and only creates
  // the enrolment.
  const handleAddStudent = async () => {
    if (!activeClassId) {
      toast({
        title: "No class selected",
        description: "Choose a class in the sidebar first.",
        variant: "destructive",
      });
      return;
    }
    if (!addStudentId.trim()) {
      toast({
        title: "Student ID Required",
        description: "Please enter a student ID.",
        variant: "destructive",
      });
      return;
    }
    const cohortId = cohortIdByLabel.get(addStudentCohort);
    if (!cohortId) {
      toast({
        title: "Cohort Required",
        description: "Please select a cohort for the student.",
        variant: "destructive",
      });
      return;
    }

    const existing = roster.find(
      (r) => r.student_id.toLowerCase() === addStudentId.trim().toLowerCase(),
    );
    if (existing) {
      toast({
        title: "Student Already Exists",
        description: `Student ${addStudentId.trim()} is already in this class (Cohort ${existing.cohort}).`,
        variant: "destructive",
      });
      return;
    }

    try {
      const result = await upsertEnrolments(cohortId, [
        {
          student_id: addStudentId.trim(),
          name: addStudentName.trim() || null,
        },
      ]);

      if (result.invalid.length > 0) {
        toast({
          title: "Not added",
          description: result.invalid[0].reason,
          variant: "destructive",
        });
        return;
      }

      await loadRoster();
      toast({
        title: "Student Added",
        description:
          result.reused_students > 0
            ? `${addStudentId.trim()} was already known to the system and is now enrolled in Cohort ${addStudentCohort}.`
            : `${addStudentId.trim()}${addStudentName.trim() ? ` (${addStudentName.trim()})` : ""} added to Cohort ${addStudentCohort}.`,
      });
    } catch (e) {
      console.error("Failed to add student:", e);
      toast({
        title: "Error",
        description: e instanceof Error ? e.message : "Failed to add student.",
        variant: "destructive",
      });
      return;
    }

    setAddStudentId("");
    setAddStudentName("");
    setAddStudentCohort("");
    setShowAddStudentDialog(false);
  };

  // Take a student off this class's roster.
  //
  // A drop, not a delete: the student row is global and their past attendance
  // has to survive. Deleting the `students` row, as this did before, removed
  // them from every other class too.
  const handleRemoveStudent = async () => {
    if (!activeClassId || !studentToRemove) {
      toast({
        title: "No Student Selected",
        description: "Please select a student to remove.",
        variant: "destructive",
      });
      return;
    }

    try {
      await dropEnrolment(activeClassId, studentToRemove.student_id);
    } catch (e) {
      console.error("Failed to remove student:", e);
      toast({
        title: "Error",
        description:
          e instanceof Error ? e.message : "Failed to remove student.",
        variant: "destructive",
      });
      return;
    }

    await loadRoster();
    toast({
      title: "Student Removed",
      description: `${studentToRemove.student_id}${studentToRemove.name ? ` (${studentToRemove.name})` : ""} is no longer on this class's roster. Their record of past sessions is kept.`,
    });

    setStudentToRemove(null);
    setShowRemoveStudentDialog(false);
  };

  // Excuse a student from the sessions their cohort actually has in a range.
  //
  // This used to expand the range with the Tue/Wed/Thu rule and write a row per
  // date into excused_absences, which meant excusing someone for days their
  // cohort never met, and missing any session the rule did not predict. It now
  // sets state on the sessions that exist. The database trigger logs each
  // change to attendance_corrections.
  const handleAddExcused = async () => {
    if (!activeClassId) return;
    if (!excusedStudent) {
      toast({
        title: "No Student Selected",
        description: "Please select a student first.",
        variant: "destructive",
      });
      return;
    }
    if (!excusedStartDate || !excusedEndDate) {
      toast({
        title: "Dates Required",
        description: "Please choose both a start and end date.",
        variant: "destructive",
      });
      return;
    }
    if (excusedEndDate < excusedStartDate) {
      toast({
        title: "Invalid Range",
        description: "The end date can't be before the start date.",
        variant: "destructive",
      });
      return;
    }

    setIsSavingExcused(true);
    try {
      const cohortId = cohortIdByLabel.get(
        roster.find((r) => r.student_id === excusedStudent.student_id)?.cohort ??
          "",
      );
      const count = await excuseRange(
        activeClassId,
        excusedStudent.student_id,
        {
          from: toDateStr(excusedStartDate),
          to: toDateStr(excusedEndDate),
          cohortId,
          // Typed into this dialog since it was built and thrown away every
          // time until 060 gave it somewhere to go.
          reason: excusedReason,
        },
      );

      if (count === 0) {
        toast({
          title: "No Sessions",
          description:
            "That range contains no sessions for this student's cohort.",
          variant: "destructive",
        });
        return;
      }

      toast({
        title: "Excused Absence Saved",
        description: `${excusedStudent.student_id}${excusedStudent.name ? ` (${excusedStudent.name})` : ""} excused for ${count} session${count > 1 ? "s" : ""}.`,
      });

      setShowExcusedDialog(false);
      setExcusedStudent(null);
      setExcusedStartDate(undefined);
      setExcusedEndDate(undefined);
      setExcusedReason("");
    } catch (e) {
      console.error("Failed to save excused absence:", e);
      toast({
        title: "Error",
        description:
          e instanceof Error ? e.message : "Failed to save the excused absence.",
        variant: "destructive",
      });
    } finally {
      setIsSavingExcused(false);
    }
  };

  // Absences in the week containing `date`, read rather than reconstructed.
  //
  // This used to walk Monday to Friday, ask a hardcoded Tue/Wed/Thu rule
  // whether each day was a class day, then treat any student without a
  // check-in as absent. Which days ran is now a fact about the cohort's
  // sessions, and so is who missed them.
  const loadWeeklyAbsences = async (date: Date) => {
    if (!activeClassId) return;
    setIsLoadingWeeklyAbsences(true);
    setWeeklyAbsences([]);
    try {
      const monday = mondayOf(date);
      const log = await attendanceLog(activeClassId, {
        from: toDateStr(monday),
        to: toDateStr(addDays(monday, 4)),
      });

      const byStudent = new Map<string, WeeklyAbsence>();
      log.marks.filter((m) => isAbsentState(m.state)).forEach((m) => {
        const entry = byStudent.get(m.student_id);
        if (entry) {
          entry.absentDays.push(m.session_date);
          entry.frequency += 1;
          return;
        }
        byStudent.set(m.student_id, {
          student_id: m.student_id,
          cohort: m.cohort_label,
          name: roster.find((r) => r.student_id === m.student_id)?.name,
          absentDays: [m.session_date],
          frequency: 1,
        });
      });

      setWeeklyAbsences(
        [...byStudent.values()].sort((a, b) => b.frequency - a.frequency),
      );
    } catch (error) {
      console.error("Error loading weekly absences:", error);
    } finally {
      setIsLoadingWeeklyAbsences(false);
    }
  };

  const filteredWeeklyAbsences =
    weeklyAbsenceCohortFilter === "all"
      ? weeklyAbsences
      : weeklyAbsences.filter(
          (a) => a.cohort === weeklyAbsenceCohortFilter,
        );

  // The week-by-week report, grouped off the sessions that actually ran: one
  // fetch from the semester start through today, grouped in the memo below.
  //
  // The previous version stepped through the term a day at a time applying a
  // fixed Tue/Wed/Thu rule, and treated a cancellation as cancelling that day
  // for every cohort — cancelled_sessions has a cohort column it ignored. A
  // session belongs to one cohort, so grouping its marks cannot make that
  // mistake.
  const buildWeeklyReport = async () => {
    if (!activeClassId) return;
    setIsBuildingReport(true);
    setWeeklyLog(null);
    try {
      const [log, enrolled] = await Promise.all([
        attendanceLog(activeClassId, { to: todayStr() }),
        listEnrolments(activeClassId, { includeDropped: true }),
      ]);
      setReportNames(
        new Map(
          enrolled
            .filter((e) => e.name)
            .map((e) => [e.student_id, e.name as string]),
        ),
      );
      setWeeklyLog(log);
    } catch (error) {
      console.error("Error building weekly report:", error);
    } finally {
      setIsBuildingReport(false);
    }
  };

  // "From" after "To" matches nothing. Rather than an empty report that looks
  // like nobody was absent, the range is ignored and the dialog says so.
  const absenceRangeInvalid = Boolean(
    absenceRange.from && absenceRange.to && absenceRange.from > absenceRange.to,
  );
  const absenceRangeActive =
    !absenceRangeInvalid && Boolean(absenceRange.from || absenceRange.to);

  const { weeklyReport, rangeAbsences, rangeLabel } = useMemo(() => {
    const empty = {
      weeklyReport: [] as WeekReport[],
      rangeAbsences: [] as WeeklyAbsence[],
      rangeLabel: "",
    };
    if (!weeklyLog) return empty;
    const log = weeklyLog;
    const from = absenceRangeActive ? absenceRange.from : "";
    const to = absenceRangeActive ? absenceRange.to : "";
    const inRange = (d: string) => (!from || d >= from) && (!to || d <= to);

    const tally = (marks: AttendanceLog["marks"]): Map<string, WeeklyAbsence> => {
      const byStudent = new Map<string, WeeklyAbsence>();
      marks.forEach((m) => {
        const entry = byStudent.get(m.student_id);
        if (entry) {
          entry.absentDays.push(m.session_date);
          entry.frequency += 1;
          return;
        }
        byStudent.set(m.student_id, {
          student_id: m.student_id,
          cohort: m.cohort_label,
          name:
            reportNames.get(m.student_id) ??
            roster.find((r) => r.student_id === m.student_id)?.name,
          absentDays: [m.session_date],
          frequency: 1,
        });
      });
      return byStudent;
    };
    const sorted = (m: Map<string, WeeklyAbsence> | undefined) =>
      [...(m?.values() ?? [])].sort((a, b) => b.frequency - a.frequency);
    const span = (days: string[]) => {
      const first = fromDateStr(days[0]);
      const last = fromDateStr(days[days.length - 1]);
      return days.length === 1
        ? format(first, "MMM dd")
        : `${format(first, "MMM dd")} – ${format(last, "MMM dd")}`;
    };

    const ran = log.sessions.filter((sn) => sn.status !== "cancelled");

    // Numbered across the whole term, so a week keeps its number whatever
    // range is chosen — Week 6 in the report is Week 6 on the spreadsheet.
    const weekNumbers = new Map<string, number>();
    [...new Set(ran.map((sn) => weekKeyOf(sn.session_date)))]
      .sort()
      .forEach((key, i) => weekNumbers.set(key, i + 1));

    const absentMarks = log.marks.filter(
      (m) => isAbsentState(m.state) && inRange(m.session_date),
    );
    // Which weeks ran at all, so a week with sessions but no absences still
    // appears — an empty week is a result, not a gap. A week the range cuts
    // through shows only its days inside the range.
    const weeks = new Map<string, Set<string>>();
    ran
      .filter((sn) => inRange(sn.session_date))
      .forEach((sn) => {
        const key = weekKeyOf(sn.session_date);
        const days = weeks.get(key);
        if (days) days.add(sn.session_date);
        else weeks.set(key, new Set([sn.session_date]));
      });

    const marksByWeek = new Map<string, AttendanceLog["marks"]>();
    absentMarks.forEach((m) => {
      const key = weekKeyOf(m.session_date);
      const list = marksByWeek.get(key);
      if (list) list.push(m);
      else marksByWeek.set(key, [m]);
    });

    const report: WeekReport[] = [...weeks.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([weekStart, dayStrings]) => ({
        weekNumber: weekNumbers.get(weekStart) ?? 0,
        startStr: weekStart,
        rangeLabel: span([...dayStrings].sort()),
        absences: sorted(tally(marksByWeek.get(weekStart) ?? [])),
      }));

    const rangeDays = [
      ...new Set(ran.filter((sn) => inRange(sn.session_date)).map((sn) => sn.session_date)),
    ].sort();

    return {
      weeklyReport: report,
      rangeAbsences: sorted(tally(absentMarks)),
      rangeLabel: rangeDays.length ? span(rangeDays) : "",
    };
  }, [weeklyLog, reportNames, roster, absenceRange, absenceRangeActive]);


  // Last 4 characters of the student ID = year group.
  const yearGroupOf = (studentId: string) => studentId.slice(-4);

  // How many absences in a week put a student in the report. A class setting
  // since migration 043, set in the Weekly Absences dialog; it was a fixed 2.
  // A number being previewed in the dialog wins until it is saved or dropped.
  const storedWeeklyThreshold =
    activeClass?.weekly_absence_threshold ?? DEFAULT_WEEKLY_ABSENCE_THRESHOLD;
  const weeklyThreshold = previewWeeklyThreshold ?? storedWeeklyThreshold;

  // The range total has its own threshold: "twice a week" means nothing over
  // a month. It starts at the weekly number and is never saved.
  const rangeThresholdTyped = Number(rangeThresholdInput);
  const rangeThresholdValid =
    rangeThresholdInput.trim() === "" ||
    (Number.isInteger(rangeThresholdTyped) &&
      rangeThresholdTyped >= 1 &&
      rangeThresholdTyped <= 99);
  const rangeThreshold =
    rangeThresholdInput.trim() !== "" && rangeThresholdValid
      ? rangeThresholdTyped
      : weeklyThreshold;

  // Build the tab-separated block for some absences (pastes into Excel
  // columns Student's Name → Feedback). Respects the cohort filter and the
  // threshold given.
  const buildAbsenceTSV = (absences: WeeklyAbsence[], threshold: number) => {
    const rows = reportableAbsences(
      absences,
      threshold,
      weeklyAbsenceCohortFilter,
    );
    return rows
      .map((a) => {
        const pair = reportPairs[a.cohort] || { instructor: "", fi: "" };
        // Every listed student has reached the threshold, so every row gets
        // it — including a single absence when the class reports from 1.
        const feedback = `Was absent for ${a.frequency} ${
          a.frequency === 1 ? "day" : "days"
        }`;
        return [
          a.name || a.student_id,
          yearGroupOf(a.student_id),
          a.cohort,
          pair.instructor,
          pair.fi,
          feedback,
        ].join("\t");
      })
      .join("\n");
  };

  const buildWeekTSV = (week: WeekReport) =>
    buildAbsenceTSV(week.absences, weeklyThreshold);

  /** `what` names the block in the toast: "Week 6", "The range". */
  const handleCopyRows = async (tsv: string, what: string) => {
    if (!tsv) {
      toast({
        title: "Nothing to copy",
        description: `No absences for ${what}.`,
      });
      return;
    }
    try {
      await navigator.clipboard.writeText(tsv);
      toast({
        title: "Copied",
        description: `${what} rows copied — paste into the Student's Name column.`,
      });
    } catch {
      toast({
        title: "Copy failed",
        description: "Select the text and copy it manually.",
        variant: "destructive",
      });
    }
  };

  /**
   * Mark a student present, by hand, at today's session for their cohort.
   *
   * This used to insert straight into present_students — the legacy table —
   * so pressing Mark produced a success toast and changed nothing anyone could
   * see: the roster, the analytics and the exporter all count
   * attendance_records. It writes a real record now, and the correction
   * trigger logs it when it replaces an existing state.
   */
  const handleMarkAttendanceManually = async (
    studentId: string,
    cohort: string,
  ) => {
    const cohortId = cohortIdByLabel.get(cohort);
    const session = todaySessions.find(
      (sn) => sn.cohort_id === cohortId && sn.status !== "cancelled",
    );

    if (!session) {
      toast({
        title: "No session today",
        description: `Cohort ${cohort} has no session today to mark them at. Add one under Class → Sessions.`,
        variant: "destructive",
      });
      return;
    }

    try {
      await setAttendanceState(session.id, studentId, "present");
      toast({
        title: "Marked present",
        description: `${studentId} is present at today's cohort ${cohort} session.`,
      });
      await loadToday();
    } catch (e) {
      toast({
        title: "Could not mark them present",
        description: e instanceof Error ? e.message : "Unexpected error.",
        variant: "destructive",
      });
    }
  };

  // Absences across the class, or on one day.
  //
  // Was ~190 lines that rebuilt the term day by day from four tables, guessing
  // which days were class days from a fixed weekday rule plus "somebody checked
  // in, so it must have happened". An absence is a stored row now, so this
  // filters rather than infers. searchStudent below was a copy of that same
  // loop, 140 of 180 lines identical, and had already drifted from it.
  const isAttendanceSection = activeSection === "attendance";
  const isAnalyticsSection = activeSection === "analytics";
  const isStudentsSection = activeSection === "students";
  const isClassSection = activeSection === "class";
  const isAdminSection = activeSection === "admin";
  // 049. Like Classes, Class and Admin, this is not about one class, so it must
  // not sit under the "no class selected" notice below.
  const isHelpSection = activeSection === "help";
  // The class cards. Like Help, about every class rather than the active one.
  const isHomeSection = activeSection === "home";
  // 064. One class's groupings. Scoped to the active class like Attendance,
  // so it keeps the "no class selected" notice, but not the roster loading.
  const isGroupsSection = activeSection === "groups";

  /*
   * 055. While paused, everything but Admin is greyed and inert.
   *
   * The banner alone left every screen looking usable, so a deliberate pause
   * read as a broken app — worst of all to an admin, who is the one person who
   * can undo it. Admin stays live because that is where the switch is, and the
   * database agrees: 055 leaves the staff tables and the switch writable for
   * exactly this reason.
   */
  const service = useServiceState();
  const frozen = service.paused && !isAdminSection;
  const isClassesSection = activeSection === "classes";
  // A lookup rather than a five-deep ternary: adding a section to the nested
  // version meant threading a branch into two of them and leaving a dead arm
  // behind, which is exactly what happened.
  const SECTION_COPY: Record<string, { title: string; description: string }> = {
    groups: {
      title: "Groups",
      description: "Groupings, their rules, and topics",
    },
    home: {
      title: "Your classes",
      description: "Pick a class, then what to do in it",
    },
    classes: {
      title: "All classes",
      description: "Create a class, or find an archived one",
    },
    class: {
      title: "Class",
      description: "Sessions, weekly pattern and settings",
    },
    admin: {
      title: "Admin",
      description: "Approve accounts, and repair a class nobody can reach",
    },
    help: {
      title: "Help",
      description: "How to use this, and what has changed lately",
    },
    analytics: {
      title: "Attendance Analytics",
      description: "Review attendance trends, absences, and flagged records",
    },
    students: {
      title: "Student Management",
      description: "Search the roster and manage student records",
    },
    attendance: {
      title: "TA Dashboard",
      description: "Manage live attendance and monitor student participation",
    },
  };
  const { title: sectionTitle, description: sectionDescription } =
    SECTION_COPY[activeSection] ?? SECTION_COPY.attendance;

  return (
    <div className="min-h-screen bg-gradient-to-br from-background to-secondary/30 p-4 sm:p-6 lg:p-10">
      <div className="mx-auto max-w-6xl space-y-6 lg:space-y-8">
        {/* 055. Above the header: a TA who cannot open a session needs the
            reason before they try, not after it fails. */}
        <PausedBanner service={service} isAdmin={isAdmin} />

        {!isAdminSection && (
          <PausedInterrupt
            service={service}
            isAdmin={isAdmin}
            onGoToAdmin={() => onNavigate("admin")}
          />
        )}

        {/* 061. Announcements that were posted to insist. Held back while the
            app is paused: that notice is the more urgent of the two, and two
            stacked modals is how both get clicked away unread. */}
        <AnnouncementNudge
          enabled={!service.paused}
          onRead={() => onHelpRead?.()}
        />

        {/*
          Header.

          pl-12 below md: the sidebar collapses to a sheet at that width and its
          trigger is positioned against the viewport, so without the padding the
          button sits directly on top of this row's icon.

          flex-wrap and min-w-0 because the title, the class name and three
          controls do not fit on one line on a phone. Without min-w-0 a flex
          child refuses to shrink below its content and pushes the controls off
          the screen instead of truncating.
        */}
        <div className="flex flex-wrap items-center justify-between gap-3 pl-12 md:pl-0">
          <div className="flex min-w-0 items-center space-x-3">
            <div className="shrink-0 p-2 bg-gradient-to-r from-primary to-accent rounded-lg">
              <Shield className="h-6 w-6 text-primary-foreground" />
            </div>
            <div className="min-w-0">
              <h1 className="truncate text-xl font-bold sm:text-2xl">
                {sectionTitle}
              </h1>
              <p className="text-sm text-muted-foreground sm:text-base">
                {sectionDescription}
                {activeClass && !isHomeSection && (
                  <span className="ml-2 opacity-70">· {activeClass.name}</span>
                )}
              </p>
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-1">
            <AccessibilitySettings />
            <ThemeToggle />
            <Button onClick={onLogout} variant="outline">
              Logout
            </Button>
          </div>
        </div>

        {/*
          055. Greyed and inert while paused, except Admin — which is not
          inside this wrapper — and Logout, which is in the header above it.

          pointer-events-none rather than disabling each control: there are
          dozens, they are added to constantly, and one missed would be a
          button that looks live, does nothing, and says nothing. Dialogs
          are portalled to the body, so anything already open stays usable.
        */}
        <div
          className={cn(
            /*
              The stack spacing lives here as well as on the parent, and that
              is not a duplicate.

              This wrapper is ONE child of the page's space-y stack, so the
              stack puts a gap between the header and this div and then has
              nothing further to say: space-y only spaces its own direct
              children. Everything on every screen below the header is inside
              here, so from the day this wrapper was added for the pause
              (055) the whole app rendered with no vertical rhythm at all —
              buttons flush against cards, cards flush against each other.
              Nothing looked broken enough to name, which is why it survived
              this long.
            */
            "space-y-6 lg:space-y-8",
            frozen && "pointer-events-none select-none opacity-50",
          )}
          aria-hidden={frozen || undefined}
        >

        {/* Every count below is of one class's roster, so say when there isn't
            one and when it is still arriving — an empty roster otherwise reads
            as a class where everybody is absent. */}
        {!isClassesSection && !isClassSection &&
          !isAdminSection && !isHelpSection && !isHomeSection && !activeClass && (
          <Card className="border-2 border-dashed">
            <CardContent className={cn(CARD_PADDING_NO_HEADER, "text-center")}>
              <p className="font-medium">No class selected</p>
              <p className="mt-1 text-sm text-muted-foreground">
                Choose one in the class switcher, or create one from All classes.
              </p>
              {/*
                049. This card is where a brand-new account lands, and setting
                up a first class is the one genuinely non-obvious sequence in
                the app — create it, say when it meets, generate the sessions,
                then upload a roster. Rather than explain that here, point at
                the screen that does, which is also where it stays findable in
                week six.
              */}
              <Button
                variant="outline"
                size="sm"
                className="mt-3"
                onClick={() => onNavigate("help")}
              >
                <CircleHelp className="mr-1 h-4 w-4" />
                New here? Watch how it works
              </Button>
            </CardContent>
          </Card>
        )}
        {!isClassesSection && !isClassSection &&
          !isAdminSection && !isHelpSection && !isHomeSection && !isGroupsSection && activeClass && isRosterLoading && (
          <p className="text-sm text-muted-foreground">Loading the roster…</p>
        )}

        {/* All classes and the Class page replace the body rather than sitting
            beside it: everything below is scoped to one class, and these are
            the screens that choose and shape that class. */}
        {isHomeSection && <ClassHome onOpen={onNavigate} />}
        {isGroupsSection && activeClass && <Groups />}
        {isClassesSection && (
          <Classes onOpenClass={(tab) => onNavigate("class", tab)} />
        )}
        {isClassSection && (
          <ClassArea
            tab={classTab}
            onTabChange={(tab) => onNavigate("class", tab)}
            onOpenAllClasses={() => onNavigate("classes")}
          />
        )}
        {isAdminSection && <Admin service={service} />}
        {isHelpSection && <Help onRead={onHelpRead} yourName={yourName} />}

        {/*
          What this screen can do, above what it is showing.

          These sat after the student roster, which is the whole class —
          so reaching Export Attendance meant scrolling past forty people,
          and the Students tab put its own buttons first, so the two
          screens disagreed about where actions live.
        */}
        {(isAnalyticsSection || isStudentsSection) && (
          <div className="flex gap-4 flex-wrap">
            {isAnalyticsSection && (
              <>
                <Button
                  onClick={() => setShowHistoryDialog(true)}
                  variant="outline"
                  className="flex items-center gap-2"
                >
                  <History className="h-4 w-4" />
                  View Absence History
                </Button>
                <Button
                  onClick={() => {
                    setShowWeeklyAbsenceDialog(true);
                    setWeeklyAbsenceCohortFilter("all");
                    setAbsenceRange({ from: "", to: "" });
                    setRangeThresholdInput("");
                    buildWeeklyReport();
                  }}
                  variant="outline"
                  className="flex items-center gap-2"
                >
                  <CalendarDays className="h-4 w-4" />
                  Weekly Absences
                </Button>
                <Button
                  onClick={() => {
                    setShowFlaggedDialog(true);
                    loadFlaggedRecords();
                  }}
                  variant="outline"
                  className="flex items-center gap-2"
                >
                  <Flag className="h-4 w-4" />
                  Review Flags
                </Button>
                <Button
                  onClick={() => setShowExportDialog(true)}
                  variant="outline"
                  className="flex items-center gap-2"
                >
                  <Download className="h-4 w-4" />
                  Export Attendance
                </Button>
              </>
            )}
            {isStudentsSection && (
              <>
                <Button
                  onClick={() => {
                    setShowAddStudentDialog(true);
                    setAddStudentId("");
                    setAddStudentName("");
                    setAddStudentCohort("");
                  }}
                  variant="outline"
                  className="flex items-center gap-2"
                >
                  <UserPlus className="h-4 w-4" />
                  Add Student
                </Button>
                {/*
                  Beside the single add rather than replacing it: adding one
                  student is the common case mid-term, and a file picker is a
                  poor way to do it.
                */}
                <Button
                  onClick={() => setShowRosterUpload(true)}
                  variant="outline"
                  className="flex items-center gap-2"
                >
                  <FileUp className="h-4 w-4" />
                  Upload List
                </Button>
                <Button
                  onClick={() => {
                    setShowRemoveStudentDialog(true);
                    setStudentToRemove(null);
                  }}
                  variant="outline"
                  className="flex items-center gap-2"
                >
                  <UserMinus className="h-4 w-4" />
                  Remove Student
                </Button>
                <Button
                  onClick={() => {
                    setShowExcusedDialog(true);
                    setExcusedStudent(null);
                    setExcusedStartDate(undefined);
                    setExcusedEndDate(undefined);
                    setExcusedReason("");
                  }}
                  variant="outline"
                  className="flex items-center gap-2"
                >
                  <CalendarCheck className="h-4 w-4" />
                  Excused Absence
                </Button>
              </>
            )}
          </div>
        )}

        {isAnalyticsSection && (
          <>
            {/*
              The numbers, for a day you choose or for the term.

              These were today's and only today's, and computed by taking every
              enrolled student who was not marked present and calling them
              absent — the derivation migration 004 exists to have removed. It
              cannot tell a student who missed a class from a day the class did
              not meet, which a date picker makes obvious the first time
              somebody lands on a Sunday.
            */}
            {/*
              Guarded, like the roster below it. There is a moment on load —
              and whenever somebody has no class at all — where activeClass is
              null, and the cards this replaced never read it, so nothing here
              used to need the check. strictNullChecks is off in this project,
              so the compiler had nothing to say about that.
            */}
            {activeClass && (
              <AnalyticsOverview
                classId={activeClass.id}
                cohorts={cohorts}
                roster={roster}
                termStartsOn={activeClass.term_starts_on}
                termEndsOn={activeClass.term_ends_on}
                timezone={activeClass.timezone}
                onScopeChange={setAnalyticsDay}
              />
            )}

            {/* The same students, answering for whatever the numbers above are
                showing: one day, or the term. Reachable only through a dialog
                before, which could not show you the class at all. */}
            <Card className="border-2">
              <CardHeader>
                <CardTitle className="text-base">
                  {analyticsDay
                    ? `Students on ${new Date(`${analyticsDay}T00:00:00`).toLocaleDateString(
                        undefined,
                        { weekday: "long", day: "numeric", month: "long" },
                      )}`
                    : "Students this term"}
                </CardTitle>
              </CardHeader>
              <CardContent>
                {activeClass && (
                  <StudentRoster
                    classId={activeClass.id}
                    classCode={activeClass.code}
                    cohorts={cohorts}
                    roster={roster}
                    presentIds={new Set(validPresentStudents.map((p) => p.id))}
                    requirement={requirementOf(activeClass)}
                    onRosterChanged={() => void loadRoster()}
                    dayFocus={analyticsDay}
                  />
                )}
              </CardContent>
            </Card>
          </>
        )}


        {/* Students: the whole class, filtered as you type. */}
        {isStudentsSection && activeClass && (
          <Card className="border-2 shadow-medium">
            <CardHeader>
              {/*
                Counts what the filters leave, not what the class holds. The
                cohort, search and risk filters live inside StudentRoster, so
                the number has to come back from it — otherwise this heading
                says 48 above a list of 12 and quietly contradicts itself.

                Both numbers while a filter is narrowing, because "12 students"
                on its own loses the fact that the class has 48.
              */}
              <CardTitle className="flex items-center gap-2">
                <Users className="h-5 w-5" />
                {visibleStudents !== null && visibleStudents !== roster.length
                  ? `${visibleStudents} of ${roster.length} students`
                  : `${roster.length} student${roster.length === 1 ? "" : "s"}`}
              </CardTitle>
            </CardHeader>
            <CardContent>
              <StudentRoster
                classId={activeClass.id}
                classCode={activeClass.code}
                cohorts={cohorts}
                roster={roster}
                presentIds={new Set(validPresentStudents.map((p) => p.id))}
                onMarkPresent={handleMarkAttendanceManually}
                requirement={requirementOf(activeClass)}
                canClearRoster
                onRosterChanged={() => void loadRoster()}
                onVisibleChange={setVisibleStudents}
              />
            </CardContent>
          </Card>
        )}

        {/* Controls and today's lists */}
        {isAttendanceSection && (
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
            {/* Today's sessions: the PIN each one actually issued, and the
                one button that applies. This was a single PIN box backed by
                the session_state singleton — one PIN, one timer, for the whole
                installation — with no relationship to the per-session PIN
                open_session hands out and mark_attendance resolves. */}
            {isAttendanceSection && (
              <Card className="border-2 shadow-medium">
                <CardHeader className="flex-row items-center justify-between space-y-0">
                  <CardTitle className="flex items-center gap-2">
                    <Timer className="h-5 w-5" />
                    Today
                  </CardTitle>
                  {/*
                    Both. The indicator answers "is this still live", which a
                    button cannot, and the button is what to reach for when the
                    answer is no — or when you have changed something in another
                    tab and do not want to wait out the poll. Replacing one with
                    the other lost that.
                  */}
                  <div className="flex items-center gap-1">
                    <LiveIndicator
                      lastLoadedAt={lastLoadedAt}
                      now={now}
                      isLoading={isTodayLoading}
                      onRefresh={() => void loadToday()}
                    />
                    <SoundToggle
                      enabled={checkInSound}
                      onChange={setCheckInSound}
                    />
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => void loadToday()}
                      disabled={isTodayLoading}
                      title="Refresh now"
                    >
                      <RefreshCw
                        className={`h-4 w-4 ${isTodayLoading ? "animate-spin" : ""}`}
                      />
                    </Button>
                  </div>
                </CardHeader>
                <CardContent className="space-y-3">
                  {/*
                    Said once, at the top, rather than repeated on every card.
                    Without migration 031 nothing opens or closes by itself, and
                    the symptom — sessions sitting at "not open" through the
                    whole class — looks like a bug in the app rather than a
                    migration that has not been run.
                  */}
                  {!canSweep && (
                    <p className="rounded-md border border-warning/40 bg-warning/10 p-2 text-xs text-warning">
                      Sessions are not opening or closing on their own. Run
                      migration 031 on this database to turn that on.
                    </p>
                  )}

                  {todaySessions.length === 0 ? (
                    <p className="text-sm text-muted-foreground">
                      No session today for this class. Its weekly pattern sets
                      which days it meets; Class → Sessions has every other day.
                    </p>
                  ) : (
                    todaySessions.map((sn) => {
                      const label =
                        cohorts.find((c) => c.id === sn.cohort_id)?.label ?? "?";
                      const here = validPresentStudents.filter(
                        (p) => p.cohort === label,
                      ).length;
                      const enrolled = roster.filter(
                        (r) => r.cohort === label,
                      ).length;

                      return (
                        <div
                          key={sn.id}
                          className={`space-y-2 rounded-lg p-3 transition-colors ${
                            sessionWindow(sn, now).staleOpen
                              ? "border-2 border-destructive/40 bg-destructive/5"
                              : sn.status === "open"
                                ? "border-2 border-success/40 bg-success/5 shadow-soft"
                                : "border bg-card"
                          }`}
                        >
                          <div className="flex flex-wrap items-center gap-2">
                            <Badge variant="outline">Cohort {label}</Badge>
                            {/*
                              The time the class actually starts. The card
                              named a cohort and a status and never once said
                              when — which on a day with six sessions is the
                              only thing that tells them apart.
                            */}
                            <span className="font-medium tabular-nums">
                              {new Date(sn.starts_at).toLocaleTimeString(
                                undefined,
                                { hour: "2-digit", minute: "2-digit" },
                              )}
                            </span>
                            <SessionWindowBadge
                              session={sn}
                              now={now}
                              canSweep={canSweep}
                            />
                            <button
                              type="button"
                              className="ml-auto rounded px-1.5 py-0.5 text-sm tabular-nums text-muted-foreground underline-offset-2 hover:bg-muted hover:underline"
                              title="Who is here, and who is not"
                              onClick={() => setRosterFor(sn)}
                            >
                              {here}/{enrolled} here
                            </button>
                          </div>

                          {sn.status === "open" && sn.pin && (
                            <>
                              <p className="rounded-lg bg-gradient-primary py-2 text-center font-mono text-3xl font-bold tracking-[0.3em] text-primary-foreground shadow-soft">
                                {sn.pin}
                              </p>
                              <Button
                                size="sm"
                                variant="outline"
                                className="w-full"
                                onClick={() => setPresentId(sn.id)}
                              >
                                <Presentation className="mr-1 h-4 w-4" />
                                Show on screen
                              </Button>
                              {/* 063: more time, same code. Under the
                                  screen button because that is where the
                                  lecturer is looking when the room is
                                  still queuing. */}
                              <AddCheckInTime
                                session={sn}
                                onChanged={loadToday}
                              />
                              <SessionWindowNote
                                session={sn}
                                now={now}
                                canSweep={canSweep}
                              />
                            </>
                          )}

                          {sn.status === "open" && !sn.pin && (
                            <SessionWindowNote
                              session={sn}
                              now={now}
                              canSweep={canSweep}
                            />
                          )}

                          {sn.status === "scheduled" && (
                            <SessionWindowNote
                              session={sn}
                              now={now}
                              canSweep={canSweep}
                            />
                          )}

                          {sn.status === "closed" && (
                            <p className="text-xs text-muted-foreground">
                              Closed — anyone who did not mark is recorded
                              absent. Reopening does not undo that; their state
                              changes when they check in.
                            </p>
                          )}

                          {sn.status === "cancelled" && (
                            <p className="text-xs text-muted-foreground">
                              Cancelled
                              {sn.cancellation_reason
                                ? ` — ${sn.cancellation_reason}`
                                : "."}
                            </p>
                          )}

                          {/*
                            Reading the register by hand. The PIN covers the
                            ordinary case; this covers the projector being down
                            and the flat phone. Not offered for a cancelled
                            session — there is nothing to mark.
                          */}
                          {sn.status !== "cancelled" && (
                            <Button
                              variant="outline"
                              size="sm"
                              className="w-full"
                              onClick={() => setRollCallFor(sn)}
                            >
                              <ClipboardCheck className="mr-2 h-4 w-4" />
                              Mark manually
                            </Button>
                          )}

                          <SessionActions
                            session={sn}
                            onChanged={loadToday}
                            full
                          />
                        </div>
                      );
                    })
                  )}
                </CardContent>
              </Card>
            )}

            {/* Today's present and absent */}
            <div className="lg:col-span-2">
                <Card className="border-2 shadow-medium">
                  <CardHeader>
                    <div className="flex items-center justify-between">
                      <CardTitle className="flex items-center gap-2">
                        <Users className="h-5 w-5" />
                        Student Status
                      </CardTitle>
                      {/*
                        Buttons while there are few cohorts, a dropdown once
                        there are many.

                        Switching cohort mid-class was two clicks and a menu
                        that covered the list underneath it, to choose between
                        three things. Most classes have two or three cohorts,
                        and at that size a dropdown hides the options and adds
                        a step for nothing. Past COHORT_PICKER_MAX the row
                        would wrap into something worse than the menu, so the
                        menu comes back.
                      */}
                      {cohorts.length <= COHORT_PICKER_MAX ? (
                        <div
                          className="flex flex-wrap items-center gap-1"
                          role="group"
                          aria-label="Filter by cohort"
                        >
                          <Button
                            size="sm"
                            variant={
                              selectedCohort === "all" ? "default" : "outline"
                            }
                            onClick={() => setSelectedCohort("all")}
                          >
                            All
                          </Button>
                          {cohorts.map((co) => (
                            <Button
                              key={co.id}
                              size="sm"
                              variant={
                                selectedCohort === co.label
                                  ? "default"
                                  : "outline"
                              }
                              onClick={() => setSelectedCohort(co.label)}
                              aria-pressed={selectedCohort === co.label}
                            >
                              {co.label}
                            </Button>
                          ))}
                        </div>
                      ) : (
                        <Select
                          value={selectedCohort}
                          onValueChange={setSelectedCohort}
                        >
                          <SelectTrigger className="w-32">
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value="all">All Cohorts</SelectItem>
                            {cohorts.map((co) => (
                              <SelectItem key={co.id} value={co.label}>
                                Cohort {co.label}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      )}
                    </div>
                  </CardHeader>
                  <CardContent>
                    <div className="relative mb-3">
                      <Search
                        className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground"
                        aria-hidden
                      />
                      <Input
                        id="today-search"
                        value={todayQuery}
                        placeholder="Find a student by name or ID"
                        className="pl-9"
                        onChange={(e) => setTodayQuery(e.target.value)}
                      />
                    </div>

                    <Tabs defaultValue="absent" className="w-full">
                      <TabsList className="grid w-full grid-cols-2">
                        <TabsTrigger
                          value="present"
                          className="flex items-center gap-2"
                        >
                          <UserCheck className="h-4 w-4" />
                          Present ({filteredPresentStudents.length})
                        </TabsTrigger>
                        <TabsTrigger
                          value="absent"
                          className="flex items-center gap-2"
                        >
                          <UserX className="h-4 w-4" />
                          Absent ({filteredAbsentStudents.length})
                        </TabsTrigger>
                      </TabsList>

                      <TabsContent value="present" className="mt-4">
                        <div className="space-y-2 max-h-64 overflow-y-auto">
                          {filteredPresentStudents.length === 0 ? (
                            <p className="text-center text-muted-foreground py-8">
                              No students marked present yet
                            </p>
                          ) : (
                            filteredPresentStudents.map((student) => (
                              <div
                                key={student.id}
                                // The whole row opens the student's record.
                                role="button"
                                tabIndex={0}
                                aria-label={`Open the record for ${nameOf(student.id) || student.id}`}
                                aria-busy={openingStudentId === student.id}
                                onClick={() =>
                                  void openStudentDetail(student.id, student.cohort)
                                }
                                onKeyDown={(e) =>
                                  openOnKey(e, () =>
                                    void openStudentDetail(student.id, student.cohort),
                                  )
                                }
                                className="flex cursor-pointer items-center justify-between gap-3 rounded-lg border border-success/20 bg-success/10 px-3 py-2 transition-colors hover:bg-success/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                              >
                                {/* Name first, ID under it — the same way
                                    round as the roster on Analytics. Somebody
                                    looking a student up has a name in their
                                    head; the ID is what they check once they
                                    have found the row. */}
                                <div className="flex min-w-0 flex-col">
                                  <span className="flex items-center gap-2 font-medium">
                                    <span className="truncate">
                                      {nameOf(student.id) || student.id}
                                    </span>
                                    {openingStudentId === student.id && (
                                      <Loader2 className="h-3 w-3 shrink-0 animate-spin" />
                                    )}
                                  </span>
                                  {nameOf(student.id) && (
                                    <span className="mt-1 text-sm text-muted-foreground">
                                      {student.id}
                                    </span>
                                  )}
                                </div>

                                {/* Right Side: Cohort and Timestamp stacked vertically */}
                                <div className="flex flex-col items-end space-y-1 ml-4">
                                  <Badge variant="outline" className="text-xs">
                                    Cohort {student.cohort}
                                  </Badge>
                                  <span className="text-xs text-muted-foreground whitespace-nowrap">
                                    {student.timestamp.toLocaleTimeString()}
                                  </span>
                                </div>
                              </div>
                            ))
                          )}
                        </div>
                      </TabsContent>

                      <TabsContent value="absent" className="mt-4">
                        <div className="space-y-2 max-h-64 overflow-y-auto">
                          {filteredAbsentStudents.length === 0 ? (
                            <p className="text-center text-muted-foreground py-8">
                              All students are present!
                            </p>
                          ) : (
                            filteredAbsentStudents.map((studentId) => {
                              const rosterEntry = roster.find(
                                (r) => r.student_id === studentId,
                              );
                              const cohort = rosterEntry
                                ? rosterEntry.cohort
                                : cohortOf(studentId);
                              const studentName = rosterEntry?.name;
                              return (
                                <div
                                  key={studentId}
                                  // The whole row opens the student's record;
                                  // Mark Present stops its own click reaching it.
                                  role="button"
                                  tabIndex={0}
                                  aria-label={`Open the record for ${studentName || studentId}`}
                                  aria-busy={openingStudentId === studentId}
                                  onClick={() =>
                                    void openStudentDetail(studentId, cohort)
                                  }
                                  onKeyDown={(e) =>
                                    openOnKey(e, () =>
                                      void openStudentDetail(studentId, cohort),
                                    )
                                  }
                                  className="flex cursor-pointer items-center justify-between gap-3 rounded-lg border border-destructive/20 bg-destructive/10 px-3 py-2 transition-colors hover:bg-destructive/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                                >
                                  <div className="flex min-w-0 flex-col">
                                    <span className="flex items-center gap-2">
                                      <span className="truncate font-medium">
                                        {studentName || studentId}
                                      </span>
                                      <Badge
                                        variant="outline"
                                        className="shrink-0 text-xs"
                                      >
                                        Cohort {cohort}
                                      </Badge>
                                      {openingStudentId === studentId && (
                                        <Loader2 className="h-3 w-3 shrink-0 animate-spin" />
                                      )}
                                    </span>
                                    {studentName && (
                                      <span className="mt-1 text-sm text-muted-foreground">
                                        {studentId}
                                      </span>
                                    )}
                                  </div>
                                  <Button
                                    size="sm"
                                    variant="outline"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      handleMarkAttendanceManually(
                                        studentId,
                                        cohort,
                                      );
                                    }}
                                    className="h-8 text-xs"
                                  >
                                    <CheckCircle2 className="h-3 w-3 mr-1" />
                                    Mark Present
                                  </Button>
                                </div>
                              );
                            })
                          )}
                        </div>
                      </TabsContent>
                    </Tabs>
                  </CardContent>
                </Card>
            </div>
          </div>
        )}
        </div>
      </div>

      {activeClass && (
        <PresentDialog
          session={presenting}
          className={activeClass.name}
          cohortLabel={
            cohorts.find((c) => c.id === presenting?.cohort_id)?.label ?? ""
          }
          onOpenChange={(o) => !o && setPresentId(null)}
        />
      )}

      {activeClass && (
        <StudentDetailDialog
          student={detailStudent}
          classId={activeClass.id}
          cohorts={cohorts}
          log={detailLog}
          requirement={requirementOf(activeClass)}
          onOpenChange={(open) => {
            if (!open) setDetailStudent(null);
          }}
          onChanged={() => void refreshStudentDetail()}
        />
      )}

      <SessionRollCall
        session={rollCallFor}
        cohortLabel={
          cohorts.find((c) => c.id === rollCallFor?.cohort_id)?.label ?? ""
        }
        onOpenChange={(o) => !o && setRollCallFor(null)}
        onChanged={loadToday}
      />

      <SessionRosterDialog
        session={rosterFor}
        cohortLabel={
          cohorts.find((c) => c.id === rosterFor?.cohort_id)?.label ?? ""
        }
        onOpenChange={(o) => !o && setRosterFor(null)}
        onChanged={loadToday}
      />

      <AbsenceHistoryDialog
        open={showHistoryDialog}
        onOpenChange={setShowHistoryDialog}
        classId={activeClassId}
        classCode={activeClass?.code}
        roster={roster}
      />

      {/* Flagged Records Dialog */}
      <Dialog open={showFlaggedDialog} onOpenChange={setShowFlaggedDialog}>
        <DialogContent className="max-w-3xl">
          <DialogHeader>
            <DialogTitle>Flagged Attendance Records</DialogTitle>
            <DialogDescription>
              Review attendance records flagged by students.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-4 mt-4">
            {isLoadingFlagged ? (
              <p className="text-center text-muted-foreground py-8">
                Loading flagged records...
              </p>
            ) : flaggedRecords.length === 0 ? (
              <p className="text-center text-muted-foreground py-8">
                No flagged records to review.
              </p>
            ) : (
              <div className="space-y-3">
                {flaggedRecords.map((record) => {
                  const student = roster.find(
                    (r) => r.student_id === record.student_id,
                  );
                  return (
                    <div
                      key={record.id}
                      className="flex flex-col sm:flex-row sm:items-center justify-between p-4 bg-muted/50 rounded-lg border gap-4"
                    >
                      <div>
                        <p className="font-semibold">
                          {student?.name
                            ? `${student.name} (${record.student_id})`
                            : record.student_id}
                          {!student && (
                            <span className="ml-2 text-xs font-normal text-muted-foreground">
                              — no longer on this roster
                            </span>
                          )}
                        </p>
                        <p className="text-sm text-muted-foreground">
                          Disputed Date:{" "}
                          {format(new Date(record.session_date), "MMM d, yyyy")}
                        </p>
                        <p className="text-xs text-muted-foreground mt-1">
                          Flagged on:{" "}
                          {format(
                            new Date(record.created_at),
                            "MMM d, yyyy h:mm a",
                          )}
                        </p>
                      </div>
                      <div className="flex items-center gap-2">
                        <Button
                          variant="default"
                          size="sm"
                          className="bg-green-600 hover:bg-green-700 text-white"
                          onClick={() => handleResolveFlag(record, "accepted")}
                        >
                          <CheckCircle2 className="h-4 w-4 mr-2" />
                          Approve
                        </Button>
                        <Button
                          variant="destructive"
                          size="sm"
                          onClick={() => handleResolveFlag(record, "denied")}
                        >
                          <XCircle className="h-4 w-4 mr-2" />
                          Deny
                        </Button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          <DialogFooter>
            <Button onClick={() => setShowFlaggedDialog(false)}>Close</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/*
        Roster upload. The file is read in the browser and never stored; only
        the student IDs and names are sent, through the same server function
        that produced the preview.
      */}
      <RosterUpload
        open={showRosterUpload}
        onOpenChange={setShowRosterUpload}
        cohorts={cohorts}
        classCode={activeClass?.code ?? null}
        onUploaded={() => void loadRoster()}
      />

      {/* Add Student Dialog */}
      <Dialog
        open={showAddStudentDialog}
        onOpenChange={setShowAddStudentDialog}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Add Student</DialogTitle>
            <DialogDescription>
              Add a new student to the roster. Enter their ID, optional name,
              and select their cohort.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4 py-4">
            <div className="space-y-2">
              <label className="text-sm font-medium">Student ID *</label>
              <Input
                placeholder="Enter student ID"
                value={addStudentId}
                onChange={(e) => setAddStudentId(e.target.value)}
              />
            </div>
            <div className="space-y-2">
              <label className="text-sm font-medium">Name (optional)</label>
              <Input
                placeholder="Enter student name"
                value={addStudentName}
                onChange={(e) => setAddStudentName(e.target.value)}
              />
            </div>
            <div className="space-y-2">
              <label className="text-sm font-medium">Cohort *</label>
              <Select
                value={addStudentCohort}
                onValueChange={(value) =>
                  setAddStudentCohort(value as "A" | "B" | "C")
                }
              >
                <SelectTrigger>
                  <SelectValue placeholder="Select cohort" />
                </SelectTrigger>
                <SelectContent>
                  {cohorts.map((co) => (
                    <SelectItem key={co.id} value={co.label}>
                      Cohort {co.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => setShowAddStudentDialog(false)}
            >
              Cancel
            </Button>
            <Button onClick={handleAddStudent}>Add Student</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Remove Student Dialog */}
      <Dialog
        open={showRemoveStudentDialog}
        onOpenChange={setShowRemoveStudentDialog}
      >
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>Remove Student</DialogTitle>
            <DialogDescription>
              Search for a student by name or ID and remove them from the
              roster. This action cannot be undone.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4 py-4">
            <StudentPickerList
              students={roster}
              selectedId={studentToRemove?.student_id ?? null}
              tone="destructive"
              label="Search student"
              onSelect={(student) =>
                setStudentToRemove({
                  student_id: student.student_id,
                  cohort: student.cohort as "A" | "B" | "C",
                  name: student.name ?? undefined,
                })
              }
            />

            {studentToRemove && (
              <div className="p-3 bg-destructive/10 border border-destructive/20 rounded-lg">
                <p className="text-sm text-destructive">
                  Are you sure you want to remove{" "}
                  <strong>{studentToRemove.student_id}</strong>
                  {studentToRemove.name
                    ? ` (${studentToRemove.name})`
                    : ""}{" "}
                  from the roster? This cannot be undone.
                </p>
              </div>
            )}
          </div>
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => {
                setShowRemoveStudentDialog(false);
                setStudentToRemove(null);
              }}
            >
              Cancel
            </Button>
            <ConfirmDelete
              label="Remove student"
              confirmLabel="Yes, remove them"
              warning="They come off this class's roster and stop being marked absent. Their attendance so far is kept, and they can be added back."
              icon={<UserMinus className="h-4 w-4 mr-2" />}
              disabled={!studentToRemove}
              resetKey={studentToRemove?.student_id}
              onConfirm={() => void handleRemoveStudent()}
            />
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Attendance Export Dialog */}
      <AttendanceExportDialog
        open={showExportDialog}
        onOpenChange={setShowExportDialog}
        roster={roster}
      />

      {/* Excused Absence Dialog */}
      <Dialog open={showExcusedDialog} onOpenChange={setShowExcusedDialog}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>Add Excused Absence</DialogTitle>
            <DialogDescription>
              Mark a student "absent with permission" for a range of class days.
              Excused days are not counted as absences.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4 py-4">
            <StudentPickerList
              students={roster}
              selectedId={excusedStudent?.student_id ?? null}
              label="Student"
              onSelect={(student) =>
                setExcusedStudent({
                  student_id: student.student_id,
                  cohort: student.cohort,
                  name: student.name ?? undefined,
                })
              }
            />

            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-2">
                <label className="text-sm font-medium">Start date</label>
                <Popover>
                  <PopoverTrigger asChild>
                    <Button
                      variant="outline"
                      className={cn(
                        "w-full justify-start text-left font-normal",
                        !excusedStartDate && "text-muted-foreground",
                      )}
                    >
                      <CalendarIcon className="mr-2 h-4 w-4" />
                      {excusedStartDate
                        ? format(excusedStartDate, "PP")
                        : "Pick a date"}
                    </Button>
                  </PopoverTrigger>
                  <PopoverContent className="w-auto p-0" align="start">
                    <Calendar
                      mode="single"
                      selected={excusedStartDate}
                      onSelect={(date) => {
                        setExcusedStartDate(date);
                        if (
                          date &&
                          (!excusedEndDate || excusedEndDate < date)
                        ) {
                          setExcusedEndDate(date);
                        }
                      }}
                      initialFocus
                    />
                  </PopoverContent>
                </Popover>
              </div>
              <div className="space-y-2">
                <label className="text-sm font-medium">End date</label>
                <Popover>
                  <PopoverTrigger asChild>
                    <Button
                      variant="outline"
                      className={cn(
                        "w-full justify-start text-left font-normal",
                        !excusedEndDate && "text-muted-foreground",
                      )}
                    >
                      <CalendarIcon className="mr-2 h-4 w-4" />
                      {excusedEndDate
                        ? format(excusedEndDate, "PP")
                        : "Pick a date"}
                    </Button>
                  </PopoverTrigger>
                  <PopoverContent className="w-auto p-0" align="start">
                    <Calendar
                      mode="single"
                      selected={excusedEndDate}
                      onSelect={setExcusedEndDate}
                      disabled={(date) =>
                        excusedStartDate ? date < excusedStartDate : false
                      }
                      initialFocus
                    />
                  </PopoverContent>
                </Popover>
              </div>
            </div>

            <div className="space-y-2">
              <label className="text-sm font-medium">Reason (optional)</label>
              <Input
                placeholder="e.g. medical, family emergency"
                value={excusedReason}
                onChange={(e) => setExcusedReason(e.target.value)}
              />
            </div>

            {excusedStudent && excusedStartDate && excusedEndDate && (
              <div className="p-3 bg-primary/5 border border-primary/20 rounded-lg text-sm text-muted-foreground">
                Excusing <strong>{excusedStudent.student_id}</strong>
                {excusedStudent.name
                  ? ` (${excusedStudent.name})`
                  : ""} from {format(excusedStartDate, "PP")} to{" "}
                {format(excusedEndDate, "PP")} (class days only).
              </div>
            )}
          </div>
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => setShowExcusedDialog(false)}
            >
              Cancel
            </Button>
            <Button
              onClick={handleAddExcused}
              disabled={
                isSavingExcused ||
                !excusedStudent ||
                !excusedStartDate ||
                !excusedEndDate
              }
            >
              <CalendarCheck className="h-4 w-4 mr-2" />
              {isSavingExcused ? "Saving..." : "Save Excused"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Weekly Absences Dialog */}
      <Dialog
        open={showWeeklyAbsenceDialog}
        onOpenChange={setShowWeeklyAbsenceDialog}
      >
        <DialogContent className="max-w-4xl">
          <DialogHeader>
            <DialogTitle>Weekly Absences</DialogTitle>
            <DialogDescription>
              Each week from the semester start, or only the dates you choose,
              with a total for the whole range. Copy a block and paste
              it into the spreadsheet under the Student's Name column — it fills
              Student's Name, Year Group, Cohort, Instructor, FI and Feedback
              (days absent).
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-4">
            {/* The lecturer and FI names this report pastes are set under
                Classes, next to who can manage the class. They change about
                once a term, and a settings form in the middle of a report is
                a hard place to find them when they are wrong. */}
            <div className="flex flex-wrap items-center justify-between gap-3">
              <Select
                value={weeklyAbsenceCohortFilter}
                onValueChange={setWeeklyAbsenceCohortFilter}
              >
                <SelectTrigger className="w-[160px]">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All Cohorts</SelectItem>
                  {cohorts.map((co) => (
                    <SelectItem key={co.id} value={co.label}>
                      Cohort {co.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>

              {activeClass && (
                <WeeklyAbsenceThreshold
                  classId={activeClass.id}
                  threshold={storedWeeklyThreshold}
                  onSaved={refresh}
                  onPreview={setPreviewWeeklyThreshold}
                />
              )}

              <p className="text-xs text-muted-foreground">
                Lecturer and FI are set under Class → Settings.
              </p>
            </div>

            {/* A range narrows the weeks below and adds one total for it.
                Week numbers stay the term's, so they still match the
                spreadsheet. */}
            <div className="flex flex-wrap items-end gap-3">
              <div className="space-y-1">
                <Label htmlFor="absence-range-from" className="text-xs">
                  From
                </Label>
                <Input
                  id="absence-range-from"
                  type="date"
                  value={absenceRange.from}
                  onChange={(e) =>
                    setAbsenceRange((r) => ({ ...r, from: e.target.value }))
                  }
                  className="h-9 w-[160px]"
                />
              </div>
              <div className="space-y-1">
                <Label htmlFor="absence-range-to" className="text-xs">
                  To
                </Label>
                <Input
                  id="absence-range-to"
                  type="date"
                  value={absenceRange.to}
                  onChange={(e) =>
                    setAbsenceRange((r) => ({ ...r, to: e.target.value }))
                  }
                  className="h-9 w-[160px]"
                />
              </div>
              <Button
                size="sm"
                variant="outline"
                onClick={() =>
                  setAbsenceRange({
                    from: toDateStr(addDays(mondayOf(new Date()), -21)),
                    to: todayStr(),
                  })
                }
              >
                Last 4 weeks
              </Button>
              {(absenceRange.from || absenceRange.to) && (
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => setAbsenceRange({ from: "", to: "" })}
                >
                  Whole term
                </Button>
              )}
            </div>
            {absenceRangeInvalid && (
              <p className="text-xs text-destructive">
                &ldquo;From&rdquo; is after &ldquo;To&rdquo;, so the whole term
                is shown.
              </p>
            )}

            {absenceRangeActive && !isBuildingReport && weeklyLog && (() => {
              const tsv = buildAbsenceTSV(rangeAbsences, rangeThreshold);
              const count = tsv ? tsv.split("\n").length : 0;
              return (
                <div className="space-y-2 rounded-lg border-2 border-primary/30 p-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="text-sm">
                      <span className="font-semibold">Whole range</span>
                      <span className="text-muted-foreground">
                        {" "}
                        {rangeLabel || "no sessions in these dates"} · {count}{" "}
                        absentee{count !== 1 ? "s" : ""}
                      </span>
                    </p>
                    <div className="flex flex-wrap items-center gap-2 text-sm">
                      <Label
                        htmlFor="absence-range-threshold"
                        className="whitespace-nowrap"
                      >
                        Listed from
                      </Label>
                      <Input
                        id="absence-range-threshold"
                        type="number"
                        inputMode="numeric"
                        min={1}
                        max={99}
                        step={1}
                        placeholder={String(weeklyThreshold)}
                        value={rangeThresholdInput}
                        onChange={(e) => setRangeThresholdInput(e.target.value)}
                        className="h-9 w-16"
                      />
                      <span className="whitespace-nowrap text-muted-foreground">
                        {rangeThreshold === 1 ? "absence" : "absences"} in the
                        range
                      </span>
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={count === 0}
                        onClick={() => void handleCopyRows(tsv, "The range")}
                        className="flex items-center gap-2"
                      >
                        <Copy className="h-3.5 w-3.5" />
                        Copy
                      </Button>
                    </div>
                  </div>
                  {!rangeThresholdValid && (
                    <p className="text-xs text-destructive">
                      Enter a whole number from 1 to 99.
                    </p>
                  )}
                  {count === 0 ? (
                    <p className="text-sm text-muted-foreground">
                      Nobody absent {thresholdPhrase(rangeThreshold)} in these
                      dates.
                    </p>
                  ) : (
                    <textarea
                      readOnly
                      value={tsv}
                      onFocus={(e) => e.currentTarget.select()}
                      className="w-full h-28 font-mono text-xs p-2 rounded-md border bg-background resize-y whitespace-pre"
                    />
                  )}
                </div>
              );
            })()}

            {isBuildingReport ? (
              <p className="text-center text-muted-foreground py-8">
                Building report…
              </p>
            ) : weeklyReport.length === 0 ? (
              <p className="text-center text-muted-foreground py-8">
                {absenceRangeActive
                  ? "No class weeks in these dates."
                  : "No class weeks found yet."}
              </p>
            ) : (
              <div className="space-y-3">
                {/* Most recent week first */}
                {[...weeklyReport].reverse().map((week) => {
                  const tsv = buildWeekTSV(week);
                  const count = tsv ? tsv.split("\n").length : 0;
                  const open = expandedWeeks.has(week.weekNumber);
                  return (
                    <div key={week.weekNumber} className="rounded-lg border">
                      <button
                        type="button"
                        onClick={() =>
                          setExpandedWeeks((prev) => {
                            const next = new Set(prev);
                            if (next.has(week.weekNumber)) {
                              next.delete(week.weekNumber);
                            } else {
                              next.add(week.weekNumber);
                            }
                            return next;
                          })
                        }
                        className="w-full flex items-center justify-between gap-2 p-3"
                      >
                        <div className="flex items-center gap-2 text-sm text-left">
                          {open ? (
                            <ChevronDown className="h-4 w-4 text-muted-foreground shrink-0" />
                          ) : (
                            <ChevronRight className="h-4 w-4 text-muted-foreground shrink-0" />
                          )}
                          <span className="font-semibold">
                            Week {week.weekNumber}
                          </span>
                          <span className="text-muted-foreground">
                            {week.rangeLabel}
                          </span>
                          <span className="text-muted-foreground">
                            · {count} absentee{count !== 1 ? "s" : ""}
                          </span>
                        </div>
                      </button>
                      {open && (
                        <div className="p-3 border-t space-y-2">
                          {count === 0 ? (
                            <p className="text-sm text-muted-foreground">
                              No absences ({thresholdPhrase(weeklyThreshold)})
                              this week. 🎉
                            </p>
                          ) : (
                            <>
                              <div className="flex justify-end">
                                <Button
                                  size="sm"
                                  variant="outline"
                                  onClick={() =>
                                    void handleCopyRows(
                                      tsv,
                                      `Week ${week.weekNumber}`,
                                    )
                                  }
                                  className="flex items-center gap-2"
                                >
                                  <Copy className="h-3.5 w-3.5" />
                                  Copy
                                </Button>
                              </div>
                              <textarea
                                readOnly
                                value={tsv}
                                onFocus={(e) => e.currentTarget.select()}
                                className="w-full h-28 font-mono text-xs p-2 rounded-md border bg-background resize-y whitespace-pre"
                              />
                            </>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          <DialogFooter>
            <Button onClick={() => setShowWeeklyAbsenceDialog(false)}>
              Close
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
};

export default TADashboard;
