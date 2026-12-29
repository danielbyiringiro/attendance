import { useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle, CARD_PADDING_NO_HEADER } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { ArrowLeft, Loader2, Lock, LogOut, UsersRound } from "lucide-react";
import { cn } from "@/lib/utils";
import { useToast } from "@/hooks/use-toast";
import AccessibilitySettings from "@/components/AccessibilitySettings";
import ThemeToggle from "@/components/ThemeToggle";
import {
  studentChooseTopic,
  studentCreateGroup,
  studentGroups,
  studentJoinGroup,
  studentLeaveGroup,
  studentRankTopics,
  studentSetCountry,
  studentSetGender,
  type StudentGroupSet,
  type StudentGroups as Data,
  type StudentWho,
} from "@/lib/api/groups";

// sessionStorage, as the staff side uses: on a shared lab machine the next
// person must not open the page as you once the browser has closed.
const WHO_KEY = "student_groups_who";
const SKIP_KEY = "student_groups_skip_gender";

const readJson = <T,>(key: string, fallback: T): T => {
  try {
    const raw = sessionStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
};
const writeJson = (key: string, value: unknown) => {
  try {
    if (value === null) sessionStorage.removeItem(key);
    else sessionStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Not remembered; the page still works.
  }
};

const NONE = "__none__";

/**
 * A student's groups. Reached from the check-in page, which stays the main
 * thing; this is the second.
 *
 * No account: the student ID and a word of their name, checked against the
 * class list on every call. What comes back is names — of their own group,
 * and of the groups they could join — and nothing else about anybody.
 */
const StudentGroups = ({ onBack }: { onBack: () => void }) => {
  const { toast } = useToast();
  const [who, setWho] = useState<StudentWho | null>(() => readJson<StudentWho | null>(WHO_KEY, null));
  const [idInput, setIdInput] = useState(who?.studentId ?? "");
  const [nameInput, setNameInput] = useState("");
  const [data, setData] = useState<Data | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [skipped, setSkipped] = useState<string[]>(() => readJson<string[]>(SKIP_KEY, []));

  const load = useCallback(
    async (w: StudentWho, quiet = false) => {
      if (!quiet) setIsLoading(true);
      try {
        const d = await studentGroups(w);
        setData(d);
        setWho(w);
        writeJson(WHO_KEY, w);
      } catch (e) {
        if (!quiet) {
          toast({
            title: "Could not open your groups",
            description: e instanceof Error ? e.message : "Try again.",
            variant: "destructive",
          });
          setWho(null);
          writeJson(WHO_KEY, null);
        }
      } finally {
        if (!quiet) setIsLoading(false);
      }
    },
    [toast],
  );

  useEffect(() => {
    if (who) void load(who);
    // Only on arrival; later loads are explicit.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Classmates join while the page is open, so it reads again every 20s —
  // but not in a tab nobody is looking at.
  useEffect(() => {
    if (!who) return;
    const t = window.setInterval(() => {
      if (!document.hidden) void load(who, true);
    }, 20000);
    return () => window.clearInterval(t);
  }, [who, load]);

  const act = async (label: string, fn: () => Promise<void>, done?: string) => {
    if (!who) return;
    setBusy(label);
    try {
      await fn();
      await load(who, true);
      if (done) toast({ title: done });
    } catch (e) {
      toast({
        title: "That did not work",
        description: e instanceof Error ? e.message : "Try again.",
        variant: "destructive",
      });
      await load(who, true);
    } finally {
      setBusy(null);
    }
  };

  const signOut = () => {
    setWho(null);
    setData(null);
    setNameInput("");
    writeJson(WHO_KEY, null);
  };

  return (
    <div className="min-h-screen bg-gradient-to-br from-background to-secondary/30 p-4 sm:p-6 lg:p-10">
      <div className="mx-auto max-w-3xl space-y-6">
        <div className="flex items-center justify-between">
          <Button variant="ghost" onClick={onBack}>
            <ArrowLeft className="mr-2 h-4 w-4" />
            Back to Check-in
          </Button>
          <div className="flex items-center gap-1">
            <AccessibilitySettings />
            <ThemeToggle />
          </div>
        </div>

        {!data ? (
          <Card className="border-2 shadow-medium">
            <CardHeader>
              <CardTitle className="flex items-center gap-2 text-2xl">
                <UsersRound className="h-6 w-6 text-primary" />
                My groups
              </CardTitle>
              <CardDescription>
                Your student ID, and your first name or surname exactly as it is on
                the class list.
              </CardDescription>
            </CardHeader>
            <CardContent>
              <form
                className="grid gap-3 sm:grid-cols-[1fr_1fr_auto] sm:items-end"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (idInput.trim() && nameInput.trim()) {
                    void load({ studentId: idInput.trim(), name: nameInput.trim() });
                  }
                }}
              >
                <div className="space-y-1.5">
                  <Label htmlFor="sg-id">Student ID</Label>
                  <Input id="sg-id" value={idInput} onChange={(e) => setIdInput(e.target.value)}
                    autoComplete="off" className="h-11" />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="sg-name">First name or surname</Label>
                  <Input id="sg-name" value={nameInput} onChange={(e) => setNameInput(e.target.value)}
                    autoComplete="off" className="h-11" />
                </div>
                <Button type="submit" className="h-11" disabled={isLoading || !idInput.trim() || !nameInput.trim()}>
                  {isLoading && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                  Open
                </Button>
              </form>
            </CardContent>
          </Card>
        ) : (
          <>
            <div className="flex items-center justify-between gap-3">
              <div className="min-w-0">
                <h1 className="truncate text-2xl font-bold">My groups</h1>
                <p className="text-sm text-muted-foreground">
                  {data.student.name ?? data.student.student_id} · {data.student.student_id}
                </p>
              </div>
              <Button variant="outline" size="sm" onClick={signOut}>
                <LogOut className="mr-2 h-4 w-4" />
                Not you?
              </Button>
            </div>

            {data.sets.length === 0 ? (
              <Card className="border-2 border-dashed">
                <CardContent className={cn(CARD_PADDING_NO_HEADER, "text-center")}>
                  <p className="font-medium">No groups to form yet</p>
                  <p className="mt-1 text-sm text-muted-foreground">
                    When a lecturer opens a grouping for one of your classes, it appears here.
                  </p>
                </CardContent>
              </Card>
            ) : (
              data.sets.map((s) => (
                <SetCard
                  key={s.id}
                  set={s}
                  busy={busy}
                  skipped={skipped}
                  onSkip={(key) => {
                    const next = [...skipped, key];
                    setSkipped(next);
                    writeJson(SKIP_KEY, next);
                  }}
                  act={act}
                  who={who!}
                />
              ))
            )}
          </>
        )}
      </div>
    </div>
  );
};

interface SetCardProps {
  set: StudentGroupSet;
  who: StudentWho;
  busy: string | null;
  /** Questions this student chose to skip, as "<set id>:gender" or ":country". */
  skipped: string[];
  onSkip: (key: string) => void;
  act: (label: string, fn: () => Promise<void>, done?: string) => Promise<void>;
}

const SetCard = ({ set: s, who, busy, skipped, onSkip, act }: SetCardProps) => {
  const [groupName, setGroupName] = useState("");
  const [gender, setGender] = useState("");
  const [country, setCountry] = useState("");
  const [ranks, setRanks] = useState<string[]>(() => s.my_group?.choices ?? []);
  const mine = s.my_group;
  const canForm = s.formation_mode === "self" && s.is_open;
  const canLeave = canForm && s.allow_leave && mine !== null && !mine.locked;
  const size = s.min_size === s.max_size ? `Groups of ${s.max_size}` : `Groups of ${s.min_size}–${s.max_size}`;

  useEffect(() => {
    setRanks(s.my_group?.choices ?? []);
  }, [s.my_group?.choices]);

  return (
    <Card className="border-2 shadow-soft">
      <CardContent className={cn(CARD_PADDING_NO_HEADER, "space-y-4")}>
        <div>
          <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
            {s.class_code} · {s.class_name}
          </p>
          <p className="text-lg font-semibold">{s.name}</p>
          <p className="text-sm text-muted-foreground">
            {size}
            {s.formation_mode === "staff"
              ? " · your lecturer assigns them"
              : s.is_open
                ? " · forming now"
                : " · forming is closed"}
          </p>
          {s.description && <p className="mt-2 whitespace-pre-line text-sm">{s.description}</p>}
        </div>

        {/* Offered, never required: skipping is a first-class answer. */}
        {s.ask_gender && !skipped.includes(`${s.id}:gender`) && (
          <div className="space-y-2 rounded-md border bg-muted/30 p-3">
            <p className="text-sm">
              Your lecturer balances groups by gender, and the class list does not have
              yours. You can say, or skip this — nobody else sees it.
            </p>
            <div className="flex flex-wrap items-center gap-2">
              <Select value={gender} onValueChange={setGender}>
                <SelectTrigger className="h-9 w-44"><SelectValue placeholder="Choose" /></SelectTrigger>
                <SelectContent>
                  {s.gender_options.map((g) => <SelectItem key={g} value={g}>{g}</SelectItem>)}
                </SelectContent>
              </Select>
              <Button size="sm" disabled={!gender || busy !== null}
                onClick={() => void act(`g-${s.id}`, () => studentSetGender(who, s.id, gender), "Saved")}>
                Save
              </Button>
              <Button size="sm" variant="ghost" onClick={() => onSkip(`${s.id}:gender`)}>
                Prefer not to say
              </Button>
            </div>
          </div>
        )}

        {s.ask_country && !skipped.includes(`${s.id}:country`) && (
          <div className="space-y-2 rounded-md border bg-muted/30 p-3">
            <p className="text-sm">
              Your lecturer mixes countries in each group, and the class list does not
              have your country of origin. You can say, or skip this — nobody else sees it.
            </p>
            <div className="flex flex-wrap items-center gap-2">
              <Input
                className="h-9 w-56"
                list={`sg-countries-${s.id}`}
                value={country}
                placeholder="Start typing your country"
                onChange={(e) => setCountry(e.target.value)}
                aria-label="Country of origin"
              />
              <datalist id={`sg-countries-${s.id}`}>
                {s.country_options.map((c) => <option key={c} value={c} />)}
              </datalist>
              <Button
                size="sm"
                disabled={busy !== null || !s.country_options.some((c) => c.toLowerCase() === country.trim().toLowerCase())}
                onClick={() => void act(`co-${s.id}`, () => studentSetCountry(who, s.id, country.trim()), "Saved")}
              >
                Save
              </Button>
              <Button size="sm" variant="ghost" onClick={() => onSkip(`${s.id}:country`)}>
                Prefer not to say
              </Button>
            </div>
          </div>
        )}

        {mine ? (
          <div className="space-y-2 rounded-md border p-3">
            <div className="flex items-center justify-between gap-2">
              <p className="font-semibold">
                {mine.name}
                {mine.locked && <Lock className="ml-2 inline h-3.5 w-3.5 text-muted-foreground" />}
              </p>
              <Badge variant="outline">{mine.members.length}/{s.max_size}</Badge>
            </div>
            <ul className="text-sm">
              {mine.members.map((m, i) => <li key={`${m}-${i}`} className="py-0.5">{m}</li>)}
            </ul>
            {mine.topic && (
              <div className="rounded-md bg-primary/5 p-2">
                <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Your topic</p>
                <p className="font-medium">{mine.topic.title}</p>
                {mine.topic.description && (
                  <p className="whitespace-pre-line text-sm text-muted-foreground">{mine.topic.description}</p>
                )}
              </div>
            )}
            {mine.locked && <p className="text-xs text-muted-foreground">Your lecturer has locked this group.</p>}
            {canLeave && (
              <Button size="sm" variant="outline" disabled={busy !== null}
                onClick={() => {
                  if (window.confirm(`Leave ${mine.name}?`)) {
                    void act(`l-${s.id}`, () => studentLeaveGroup(who, s.id), "You left the group");
                  }
                }}>
                Leave group
              </Button>
            )}
          </div>
        ) : s.formation_mode === "staff" ? (
          <p className="text-sm text-muted-foreground">You have not been placed in a group yet. Check back later.</p>
        ) : !s.is_open ? (
          <p className="text-sm text-muted-foreground">
            You are not in a group. Forming is closed, so your lecturer will place you.
          </p>
        ) : (
          <div className="space-y-3">
            <div className="flex flex-wrap items-end gap-2">
              <div className="min-w-0 flex-1 space-y-1.5">
                <Label htmlFor={`sg-new-${s.id}`}>Start a group</Label>
                <Input id={`sg-new-${s.id}`} value={groupName} maxLength={60}
                  placeholder="Name (optional)" onChange={(e) => setGroupName(e.target.value)} />
              </div>
              <Button disabled={busy !== null}
                onClick={() => void act(`c-${s.id}`, () => studentCreateGroup(who, s.id, groupName), "Group started")}>
                Start
              </Button>
            </div>
            {s.groups.length > 0 && (
              <div className="space-y-2">
                <p className="text-sm font-medium">Or join one</p>
                {s.groups.map((g) => {
                  const full = g.size >= s.max_size;
                  return (
                    <div key={g.id} className="flex items-start justify-between gap-3 rounded-md border p-2">
                      <div className="min-w-0">
                        <p className="text-sm font-medium">
                          {g.name} <span className="text-muted-foreground">· {g.size}/{s.max_size}</span>
                        </p>
                        <p className="truncate text-xs text-muted-foreground">
                          {g.members.length ? g.members.join(", ") : "Nobody yet"}
                        </p>
                      </div>
                      <Button size="sm" variant="outline" disabled={full || g.locked || busy !== null}
                        onClick={() => void act(`j-${g.id}`, () => studentJoinGroup(who, g.id), `You joined ${g.name}`)}>
                        {g.locked ? "Locked" : full ? "Full" : "Join"}
                      </Button>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {s.topic_mode !== "none" && s.topics.length > 0 && (
          <div className="space-y-2 border-t pt-3">
            <p className="text-sm font-medium">
              Topics
              {s.topic_mode === "choose" && s.topics_open && mine && " — choose one for your group"}
              {s.topic_mode === "rank" && s.topics_open && mine && ` — rank up to ${s.rank_count} for your group`}
            </p>

            {s.topic_mode === "rank" && s.topics_open && mine && (
              <div className="space-y-2 rounded-md border p-2">
                {Array.from({ length: Math.min(s.rank_count, s.topics.length) }, (_, i) => (
                  <div key={i} className="flex items-center gap-2">
                    <span className="w-6 text-sm text-muted-foreground">{i + 1}.</span>
                    <Select
                      value={ranks[i] ?? NONE}
                      onValueChange={(v) => {
                        const next = [...ranks];
                        next[i] = v === NONE ? "" : v;
                        setRanks(next);
                      }}
                    >
                      <SelectTrigger className="h-9"><SelectValue /></SelectTrigger>
                      <SelectContent>
                        <SelectItem value={NONE}>—</SelectItem>
                        {s.topics.map((t) => (
                          <SelectItem key={t.id} value={t.id} disabled={ranks.includes(t.id) && ranks[i] !== t.id}>
                            {t.title}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                ))}
                <Button size="sm" disabled={busy !== null}
                  onClick={() => void act(`r-${s.id}`, () => studentRankTopics(who, s.id, ranks.filter(Boolean)), "Choices saved")}>
                  Save choices
                </Button>
                <p className="text-xs text-muted-foreground">
                  Anyone in your group can change these. Your lecturer shares topics out afterwards.
                </p>
              </div>
            )}

            <ul className="space-y-2">
              {s.topics.map((t) => {
                const full = t.max_groups !== null && t.taken >= t.max_groups && mine?.topic?.id !== t.id;
                const isMine = mine?.topic?.id === t.id;
                return (
                  <li key={t.id} className={cn("rounded-md border p-2", isMine && "border-primary")}>
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <p className="text-sm font-medium">{t.title}</p>
                        {t.description && (
                          <p className="whitespace-pre-line text-xs text-muted-foreground">{t.description}</p>
                        )}
                        {t.max_groups !== null && (
                          <p className="mt-0.5 text-xs text-muted-foreground">{t.taken}/{t.max_groups} groups</p>
                        )}
                      </div>
                      {s.topic_mode === "choose" && s.topics_open && mine && (
                        <Button size="sm" variant={isMine ? "default" : "outline"} disabled={busy !== null || (full && !isMine)}
                          onClick={() => void act(`t-${t.id}`, () => studentChooseTopic(who, s.id, isMine ? null : t.id),
                            isMine ? "Topic released" : `${t.title} is yours`)}>
                          {isMine ? "Release" : full ? "Taken" : "Choose"}
                        </Button>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
          </div>
        )}
      </CardContent>
    </Card>
  );
};

export default StudentGroups;
