import { useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CARD_PADDING_NO_HEADER } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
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
import { ClipboardPaste, Loader2, Pencil, Plus, Shuffle, Trash2 } from "lucide-react";
import { useToast } from "@/hooks/use-toast";
import {
  applyTopics,
  createTopic,
  deleteTopic,
  updateGroup,
  updateGroupSet,
  updateTopic,
  type Board,
  type TopicMode,
  type TopicRow,
} from "@/lib/api/groups";
import { assignTopics } from "@/lib/groupRules";

interface GroupTopicsProps {
  board: Board;
  onChanged: () => Promise<void>;
}

const NONE = "__none__";

const MODES: { value: TopicMode; title: string; help: string }[] = [
  { value: "none", title: "No topics", help: "This grouping does not use them." },
  { value: "choose", title: "Groups choose", help: "First come, first served, until a topic is full." },
  { value: "rank", title: "Groups rank their choices", help: "Then you run the assignment, which gives as many groups as it can their first choice." },
  { value: "staff", title: "Staff assign", help: "By hand, or shared out at random. Students see the result." },
];

/**
 * Topics: a title, a description, and how many groups may take each.
 *
 * Built fresh — the prototype's topic assignment did not survive. The four
 * ways to share them out cover first come, first served; ranked preferences;
 * and staff deciding, by hand or at random.
 */
const GroupTopics = ({ board, onChanged }: GroupTopicsProps) => {
  const { toast } = useToast();
  const { set, topics, groups, choices } = board;
  const [busy, setBusy] = useState<string | null>(null);
  const [editing, setEditing] = useState<Partial<TopicRow> | null>(null);
  const [pasting, setPasting] = useState(false);
  const [pasted, setPasted] = useState("");
  const [preview, setPreview] = useState<Record<string, string | null> | null>(null);
  const [cap, setCap] = useState(set.max_groups_per_topic?.toString() ?? "");
  const [rankCount, setRankCount] = useState(set.rank_count.toString());

  const takenBy = useMemo(() => {
    const m = new Map<string, string[]>();
    for (const g of groups) if (g.topic_id) m.set(g.topic_id, [...(m.get(g.topic_id) ?? []), g.name]);
    return m;
  }, [groups]);

  const run = async (label: string, fn: () => Promise<unknown>, done?: string) => {
    setBusy(label);
    try {
      await fn();
      await onChanged();
      if (done) toast({ title: done });
      return true;
    } catch (e) {
      toast({
        title: "That did not work",
        description: e instanceof Error ? e.message : "Unexpected error.",
        variant: "destructive",
      });
      return false;
    } finally {
      setBusy(null);
    }
  };

  const saveTopic = async () => {
    const t = editing!;
    const body = {
      title: (t.title ?? "").trim(),
      description: t.description?.trim() || null,
      max_groups: t.max_groups ?? null,
    };
    const ok = await run("topic", () =>
      t.id ? updateTopic(t.id, body) : createTopic(set.id, { ...body, position: topics.length + 1 }),
    );
    if (ok) setEditing(null);
  };

  /*
   * One topic per line: "Title — description", "Title | description" or a tab
   * between them, which is what a two-column spreadsheet pastes as.
   */
  const parsed = pasted
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l) => {
      const [title, ...rest] = l.split(/\t| \| | — | - /);
      return { title: title.trim().slice(0, 120), description: rest.join(" ").trim() || null };
    })
    .filter((t) => t.title);

  const importPasted = async () => {
    const ok = await run("paste", async () => {
      for (const [i, t] of parsed.entries()) {
        await createTopic(set.id, { ...t, max_groups: null, position: topics.length + i + 1 });
      }
    }, `${parsed.length} topic${parsed.length === 1 ? "" : "s"} added`);
    if (ok) {
      setPasting(false);
      setPasted("");
    }
  };

  const propose = () => {
    const capNum = set.max_groups_per_topic;
    const result = assignTopics(
      groups.map((g) => ({ id: g.id, name: g.name, locked: g.locked, topic_id: g.topic_id })),
      topics.map((t) => ({ id: t.id, title: t.title, max_groups: t.max_groups })),
      set.topic_mode === "rank" ? choices : [],
      capNum,
    );
    if (Object.keys(result).length === 0) {
      toast({ title: "Every group already has a topic" });
      return;
    }
    setPreview(result);
  };

  const title = (id: string | null) => topics.find((t) => t.id === id)?.title ?? "No topic";

  return (
    <div className="space-y-4">
      <Card className="border-2">
        <CardContent className={`${CARD_PADDING_NO_HEADER} space-y-3`}>
          <Label>How groups get a topic</Label>
          <RadioGroup
            value={set.topic_mode}
            onValueChange={(v) => void run("mode", () => updateGroupSet(set.id, { topic_mode: v as TopicMode }))}
          >
            {MODES.map((m) => (
              <label key={m.value} className="flex items-start gap-2 text-sm">
                <RadioGroupItem value={m.value} className="mt-0.5" disabled={busy !== null} />
                <span><b>{m.title}.</b> {m.help}</span>
              </label>
            ))}
          </RadioGroup>

          {set.topic_mode !== "none" && (
            <div className="flex flex-wrap items-end gap-4 border-t pt-3">
              {(set.topic_mode === "choose" || set.topic_mode === "rank") && (
                <label className="flex items-center gap-2 text-sm">
                  <Switch
                    checked={set.topics_open}
                    disabled={busy !== null}
                    onCheckedChange={(v) => void run("open", () => updateGroupSet(set.id, { topics_open: v }))}
                  />
                  Groups can {set.topic_mode === "rank" ? "rank" : "choose"} topics now
                </label>
              )}
              <div className="space-y-1">
                <Label htmlFor="gt-cap" className="text-xs">Groups per topic</Label>
                <Input id="gt-cap" type="number" min={1} className="h-9 w-24" value={cap} placeholder="No limit"
                  onChange={(e) => setCap(e.target.value)}
                  onBlur={() => {
                    const n = Number.parseInt(cap, 10);
                    const next = Number.isFinite(n) && n >= 1 ? n : null;
                    if (next !== set.max_groups_per_topic) {
                      void run("cap", () => updateGroupSet(set.id, { max_groups_per_topic: next }));
                    }
                  }} />
              </div>
              {set.topic_mode === "rank" && (
                <div className="space-y-1">
                  <Label htmlFor="gt-rank" className="text-xs">Choices to rank</Label>
                  <Input id="gt-rank" type="number" min={1} max={10} className="h-9 w-20" value={rankCount}
                    onChange={(e) => setRankCount(e.target.value)}
                    onBlur={() => {
                      const n = Math.min(10, Math.max(1, Number.parseInt(rankCount, 10) || 3));
                      setRankCount(String(n));
                      if (n !== set.rank_count) void run("rank", () => updateGroupSet(set.id, { rank_count: n }));
                    }} />
                </div>
              )}
            </div>
          )}
        </CardContent>
      </Card>

      <Card className="border-2">
        <CardContent className={`${CARD_PADDING_NO_HEADER} space-y-3`}>
          <div className="flex flex-wrap items-center gap-2">
            <p className="mr-auto font-medium">Topics ({topics.length})</p>
            <Button size="sm" variant="outline" onClick={() => setPasting(true)}>
              <ClipboardPaste className="mr-1 h-4 w-4" />
              Paste a list
            </Button>
            <Button size="sm" onClick={() => setEditing({ title: "", description: "", max_groups: null })}>
              <Plus className="mr-1 h-4 w-4" />
              Add a topic
            </Button>
          </div>
          {topics.length === 0 ? (
            <p className="text-sm text-muted-foreground">No topics yet.</p>
          ) : (
            <ul className="divide-y">
              {topics.map((t) => {
                const by = takenBy.get(t.id) ?? [];
                const limit = t.max_groups ?? set.max_groups_per_topic;
                return (
                  <li key={t.id} className="flex items-start justify-between gap-3 py-2">
                    <div className="min-w-0">
                      <p className="font-medium">{t.title}</p>
                      {t.description && (
                        <p className="whitespace-pre-line text-sm text-muted-foreground">{t.description}</p>
                      )}
                      <p className="mt-0.5 text-xs text-muted-foreground">
                        {by.length}{limit ? `/${limit}` : ""} group{by.length === 1 && !limit ? "" : "s"}
                        {by.length > 0 && ` — ${by.join(", ")}`}
                      </p>
                    </div>
                    <div className="flex shrink-0 gap-1">
                      <Button size="icon" variant="ghost" className="h-8 w-8" aria-label={`Edit ${t.title}`}
                        onClick={() => setEditing(t)}>
                        <Pencil className="h-4 w-4" />
                      </Button>
                      <Button size="icon" variant="ghost" className="h-8 w-8" aria-label={`Delete ${t.title}`}
                        title={by.length ? "Delete — the groups that have it go back to no topic" : "Delete"}
                        disabled={busy !== null}
                        onClick={() => void run(`del-${t.id}`, () => deleteTopic(t.id))}>
                        <Trash2 className="h-4 w-4" />
                      </Button>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </CardContent>
      </Card>

      {set.topic_mode !== "none" && topics.length > 0 && groups.length > 0 && (
        <Card className="border-2">
          <CardContent className={`${CARD_PADDING_NO_HEADER} space-y-3`}>
            <div className="flex flex-wrap items-center gap-2">
              <p className="mr-auto font-medium">Each group's topic</p>
              <Button size="sm" onClick={propose} disabled={busy !== null}>
                <Shuffle className="mr-1 h-4 w-4" />
                {set.topic_mode === "rank" ? "Assign from their rankings" : "Share out the rest at random"}
              </Button>
            </div>
            <ul className="divide-y">
              {groups.map((g) => {
                const ranked = choices
                  .filter((c) => c.group_id === g.id)
                  .sort((a, b) => a.rank - b.rank)
                  .map((c) => title(c.topic_id));
                return (
                  <li key={g.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                    <div className="min-w-0">
                      <p className="text-sm font-medium">{g.name}</p>
                      {set.topic_mode === "rank" && (
                        <p className="text-xs text-muted-foreground">
                          {ranked.length ? `Ranked: ${ranked.map((r, i) => `${i + 1}. ${r}`).join("  ")}` : "Has not ranked yet"}
                        </p>
                      )}
                    </div>
                    <Select
                      value={g.topic_id ?? NONE}
                      onValueChange={(v) => void run(`t-${g.id}`, () => updateGroup(g.id, { topic_id: v === NONE ? null : v }))}
                    >
                      <SelectTrigger className="h-8 w-52 text-xs"><SelectValue /></SelectTrigger>
                      <SelectContent>
                        <SelectItem value={NONE}>No topic</SelectItem>
                        {topics.map((t) => <SelectItem key={t.id} value={t.id}>{t.title}</SelectItem>)}
                      </SelectContent>
                    </Select>
                  </li>
                );
              })}
            </ul>
          </CardContent>
        </Card>
      )}

      <Dialog open={editing !== null} onOpenChange={(o) => !o && setEditing(null)}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>{editing?.id ? "Edit topic" : "Add a topic"}</DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            <div className="space-y-1.5">
              <Label htmlFor="tp-title">Title</Label>
              <Input id="tp-title" autoFocus maxLength={120} value={editing?.title ?? ""}
                onChange={(e) => setEditing({ ...editing, title: e.target.value })} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="tp-desc">Description</Label>
              <Textarea id="tp-desc" rows={5} maxLength={4000} value={editing?.description ?? ""}
                onChange={(e) => setEditing({ ...editing, description: e.target.value })} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="tp-cap">Groups that can take it</Label>
              <Input id="tp-cap" type="number" min={1} className="w-32"
                value={editing?.max_groups ?? ""}
                placeholder={set.max_groups_per_topic ? `${set.max_groups_per_topic} (default)` : "No limit"}
                onChange={(e) => {
                  const n = Number.parseInt(e.target.value, 10);
                  setEditing({ ...editing, max_groups: Number.isFinite(n) && n >= 1 ? n : null });
                }} />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setEditing(null)}>Cancel</Button>
            <Button onClick={() => void saveTopic()} disabled={!editing?.title?.trim() || busy !== null}>
              {busy === "topic" && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              Save
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={pasting} onOpenChange={setPasting}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>Paste a list of topics</DialogTitle>
            <DialogDescription>
              One per line. Put the description after a tab, “ | ” or “ — ”, or copy two
              columns straight out of a spreadsheet.
            </DialogDescription>
          </DialogHeader>
          <Textarea rows={8} value={pasted} onChange={(e) => setPasted(e.target.value)}
            placeholder={"Solar dryers — Drying crops with the sun\nWater filters | Cheap filters from local materials"} />
          {parsed.length > 0 && (
            <p className="text-sm text-muted-foreground">
              {parsed.length} topic{parsed.length === 1 ? "" : "s"}: {parsed.slice(0, 3).map((t) => t.title).join(", ")}
              {parsed.length > 3 && "…"}
            </p>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setPasting(false)}>Cancel</Button>
            <Button onClick={() => void importPasted()} disabled={parsed.length === 0 || busy !== null}>
              {busy === "paste" && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              Add {parsed.length || ""}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={preview !== null} onOpenChange={(o) => !o && setPreview(null)}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Assign topics</DialogTitle>
            <DialogDescription>
              Groups that already have a topic keep it. Check this before saving —
              the next run is shuffled differently.
            </DialogDescription>
          </DialogHeader>
          <ul className="max-h-72 divide-y overflow-y-auto text-sm">
            {preview && Object.entries(preview).map(([gid, tid]) => (
              <li key={gid} className="flex justify-between gap-3 py-1.5">
                <span>{groups.find((g) => g.id === gid)?.name}</span>
                <span className={tid ? "" : "text-muted-foreground"}>{tid ? title(tid) : "None left with room"}</span>
              </li>
            ))}
          </ul>
          <DialogFooter>
            <Button variant="outline" onClick={propose}>Shuffle again</Button>
            <Button
              disabled={busy !== null}
              onClick={() => {
                const p = preview!;
                void run("assign", () => applyTopics(set.id, p), "Topics assigned").then((ok) => ok && setPreview(null));
              }}
            >
              {busy === "assign" && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              Save
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
};

export default GroupTopics;
