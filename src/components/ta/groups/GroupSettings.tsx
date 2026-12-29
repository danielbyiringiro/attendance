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
import { AlertTriangle, CheckCircle2, Loader2, Plus, X } from "lucide-react";
import { useToast } from "@/hooks/use-toast";
import {
  deleteGroupSet,
  updateGroupSet,
  type Board,
  type GroupSetDraft,
} from "@/lib/api/groups";
import {
  DEFAULT_WEIGHTS,
  attributeKeys,
  feasibility,
  valuesOf,
  type GroupRule,
  type RuleKind,
} from "@/lib/groupRules";
import ConfirmDelete from "@/components/ta/ConfirmDelete";

interface GroupSettingsProps {
  board: Board;
  onSaved: () => Promise<void>;
  onDeleted: () => Promise<void>;
}

const KINDS: { value: RuleKind; label: string }[] = [
  { value: "min_value", label: "At least … with" },
  { value: "max_value", label: "At most … with" },
  { value: "max_same", label: "No more than … sharing one" },
  { value: "min_distinct", label: "At least … different" },
];

const numberOr = (v: string, fallback: number | null) => {
  const n = Number.parseInt(v, 10);
  return Number.isFinite(n) ? n : fallback;
};

/**
 * One grouping's rules and settings.
 *
 * Edited as a draft and saved together, so half a rule never reaches students
 * who are joining while somebody types.
 */
const GroupSettings = ({ board, onSaved, onDeleted }: GroupSettingsProps) => {
  const { toast } = useToast();
  const { set, students } = board;
  const [draft, setDraft] = useState<GroupSetDraft>(() => ({
    name: set.name,
    description: set.description,
    min_size: set.min_size,
    max_size: set.max_size,
    formation_mode: set.formation_mode,
    is_visible: set.is_visible,
    is_open: set.is_open,
    allow_leave: set.allow_leave,
    ask_gender: set.ask_gender,
    gender_options: set.gender_options,
    ask_country: set.ask_country,
    group_prefix: set.group_prefix,
    rules: set.rules,
  }));
  const [genderText, setGenderText] = useState(set.gender_options.join(", "));
  const [countryText, setCountryText] = useState(set.country_options.join("\n"));
  const [isSaving, setIsSaving] = useState(false);

  const keys = useMemo(() => attributeKeys(students), [students]);
  const rules = draft.rules ?? [];
  const live = {
    min_size: draft.min_size ?? 1,
    max_size: draft.max_size ?? 1,
    rules,
  };
  const warnings = useMemo(() => feasibility(students, live), [students, live.min_size, live.max_size, rules]); // eslint-disable-line react-hooks/exhaustive-deps

  const patch = (p: GroupSetDraft) => setDraft((d) => ({ ...d, ...p }));
  const setRule = (i: number, p: Partial<GroupRule>) =>
    patch({ rules: rules.map((r, j) => (j === i ? { ...r, ...p } : r)) });

  const invalid =
    !draft.name?.trim() ? "The grouping needs a name." :
    (draft.min_size ?? 0) < 1 ? "The smallest group must have at least one member." :
    (draft.max_size ?? 0) < (draft.min_size ?? 0) ? "The largest group cannot be smaller than the smallest." :
    rules.some((r) => !r.attribute || r.count < 0 || ((r.kind === "min_value" || r.kind === "max_value") && !r.value?.trim()))
      ? "Every rule needs a column, a number and, where it asks, a value." :
    null;

  const save = async () => {
    if (invalid) return;
    setIsSaving(true);
    try {
      const options = genderText.split(",").map((s) => s.trim()).filter(Boolean);
      const countries = countryText.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
      await updateGroupSet(set.id, {
        ...draft,
        name: draft.name?.trim(),
        description: draft.description?.trim() || null,
        group_prefix: draft.group_prefix?.trim() || "Group",
        gender_options: options.length ? options : ["Female", "Male"],
        // Empty would leave nothing to choose; keep what was there instead.
        country_options: countries.length ? countries : set.country_options,
      });
      await onSaved();
      toast({ title: "Saved" });
    } catch (e) {
      toast({
        title: "Could not save",
        description: e instanceof Error ? e.message : "Unexpected error.",
        variant: "destructive",
      });
    } finally {
      setIsSaving(false);
    }
  };

  const toggle = (id: string, label: string, help: string, key: keyof GroupSetDraft, disabled = false) => (
    <div className="flex items-start justify-between gap-4 py-2">
      <div>
        <Label htmlFor={id} className="font-medium">{label}</Label>
        <p className="text-xs text-muted-foreground">{help}</p>
      </div>
      <Switch id={id} checked={Boolean(draft[key])} disabled={disabled}
        onCheckedChange={(v) => patch({ [key]: v } as GroupSetDraft)} />
    </div>
  );

  return (
    <div className="space-y-4">
      <Card className="border-2">
        <CardContent className={`${CARD_PADDING_NO_HEADER} space-y-4`}>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="gs-name">Name</Label>
              <Input id="gs-name" value={draft.name ?? ""} maxLength={80}
                onChange={(e) => patch({ name: e.target.value })} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="gs-prefix">New groups are called</Label>
              <Input id="gs-prefix" value={draft.group_prefix ?? ""} maxLength={40}
                onChange={(e) => patch({ group_prefix: e.target.value })} placeholder="Group" />
              <p className="text-xs text-muted-foreground">
                “{(draft.group_prefix || "Group").trim()} 1”, “{(draft.group_prefix || "Group").trim()} 2”…
                when nobody names them.
              </p>
            </div>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="gs-desc">What students are told</Label>
            <Textarea id="gs-desc" rows={2} value={draft.description ?? ""} maxLength={2000}
              onChange={(e) => patch({ description: e.target.value })}
              placeholder="Optional. Shown above the groups on the student page." />
          </div>
          <div className="grid grid-cols-2 gap-3 sm:w-80">
            <div className="space-y-1.5">
              <Label htmlFor="gs-min">Smallest group</Label>
              <Input id="gs-min" type="number" min={1} max={50} value={draft.min_size ?? ""}
                onChange={(e) => patch({ min_size: numberOr(e.target.value, 1) ?? 1 })} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="gs-max">Largest group</Label>
              <Input id="gs-max" type="number" min={1} max={50} value={draft.max_size ?? ""}
                onChange={(e) => patch({ max_size: numberOr(e.target.value, 1) ?? 1 })} />
            </div>
          </div>

          <div className="space-y-2">
            <Label>Who forms the groups</Label>
            <RadioGroup value={draft.formation_mode}
              onValueChange={(v) => patch({ formation_mode: v as "self" | "staff" })}>
              <label className="flex items-start gap-2 text-sm">
                <RadioGroupItem value="self" className="mt-0.5" />
                <span><b>Students form their own.</b> They start and join groups; you auto-assign whoever is left.</span>
              </label>
              <label className="flex items-start gap-2 text-sm">
                <RadioGroupItem value="staff" className="mt-0.5" />
                <span><b>Staff assign.</b> Students only see the group they are in.</span>
              </label>
            </RadioGroup>
          </div>

          <div className="divide-y">
            {toggle("gs-visible", "Students can see it", "Off while you set it up. Students see nothing of a hidden grouping.", "is_visible")}
            {toggle("gs-open", "Group forming is open",
              "Students can start, join and leave groups. Turn off at the deadline.", "is_open",
              draft.formation_mode !== "self")}
            {toggle("gs-leave", "Students can leave a group", "Off: once in, only staff can move them.", "allow_leave",
              draft.formation_mode !== "self")}
            {toggle("gs-gender", "Ask for gender when the roster had none",
              "Offered on the student page with a way to skip it. Never required, never shown to other students.",
              "ask_gender")}
            {toggle("gs-country", "Ask for country when the roster had none",
              "For country-diversity rules. Offered with a way to skip it; never shown to other students.",
              "ask_country")}
          </div>
          {draft.ask_gender && (
            <div className="space-y-1.5 sm:w-96">
              <Label htmlFor="gs-genders">Answers offered</Label>
              <Input id="gs-genders" value={genderText} onChange={(e) => setGenderText(e.target.value)} />
              <p className="text-xs text-muted-foreground">Separated by commas. Students can also skip.</p>
            </div>
          )}
          {draft.ask_country && (
            <div className="space-y-1.5 sm:w-96">
              <Label htmlFor="gs-countries">Countries offered ({countryText.split(/\r?\n/).filter((l) => l.trim()).length})</Label>
              <Textarea id="gs-countries" rows={6} value={countryText}
                onChange={(e) => setCountryText(e.target.value)} />
              <p className="text-xs text-muted-foreground">
                One per line. Starts as every country; trim it to the ones your class comes from if you like.
              </p>
            </div>
          )}
        </CardContent>
      </Card>

      <Card className="border-2">
        <CardContent className={`${CARD_PADDING_NO_HEADER} space-y-3`}>
          <div>
            <p className="font-medium">Rules for every group</p>
            <p className="text-xs text-muted-foreground">
              Over gender or any column the class list had. A strict rule refuses a
              student's own join; every rule guides auto-assign, the heavier the more.
            </p>
          </div>

          {rules.length === 0 && <p className="text-sm text-muted-foreground">No rules: only the size limits apply.</p>}

          {rules.map((r, i) => {
            const needsValue = r.kind === "min_value" || r.kind === "max_value";
            const values = valuesOf(students, r.attribute);
            return (
              <div key={i} className="flex flex-wrap items-end gap-2 rounded-md border p-2">
                <div className="space-y-1">
                  <Label className="text-xs">Rule</Label>
                  <Select value={r.kind} onValueChange={(v) => setRule(i, { kind: v as RuleKind })}>
                    <SelectTrigger className="h-9 w-52"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      {KINDS.map((k) => <SelectItem key={k.value} value={k.value}>{k.label}</SelectItem>)}
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-1">
                  <Label className="text-xs">Count</Label>
                  <Input type="number" min={0} max={50} className="h-9 w-20" value={r.count}
                    onChange={(e) => setRule(i, { count: numberOr(e.target.value, 0) ?? 0 })} />
                </div>
                <div className="space-y-1">
                  <Label className="text-xs">Column</Label>
                  <Select value={r.attribute} onValueChange={(v) => setRule(i, { attribute: v, value: "" })}>
                    <SelectTrigger className="h-9 w-40"><SelectValue placeholder="Choose" /></SelectTrigger>
                    <SelectContent>
                      {[...new Set([...keys, r.attribute].filter(Boolean))].map((k) => (
                        <SelectItem key={k} value={k}>{k}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                {needsValue && (
                  <div className="space-y-1">
                    <Label className="text-xs">Value</Label>
                    <Input className="h-9 w-36" value={r.value ?? ""} list={`gs-values-${i}`}
                      onChange={(e) => setRule(i, { value: e.target.value })} placeholder="e.g. Female" />
                    <datalist id={`gs-values-${i}`}>
                      {values.map((v) => <option key={v} value={v} />)}
                    </datalist>
                  </div>
                )}
                <div className="space-y-1">
                  <Label className="text-xs">Weight</Label>
                  <Input type="number" min={0} max={100} className="h-9 w-20"
                    value={r.weight ?? DEFAULT_WEIGHTS[r.kind]}
                    onChange={(e) => setRule(i, { weight: numberOr(e.target.value, DEFAULT_WEIGHTS[r.kind]) ?? 0 })} />
                </div>
                <label className="flex h-9 items-center gap-2 text-sm">
                  <Switch checked={r.strict !== false} onCheckedChange={(v) => setRule(i, { strict: v })} />
                  Strict
                </label>
                <Button size="icon" variant="ghost" className="ml-auto" aria-label="Remove rule"
                  onClick={() => patch({ rules: rules.filter((_, j) => j !== i) })}>
                  <X className="h-4 w-4" />
                </Button>
              </div>
            );
          })}

          <Button size="sm" variant="outline"
            onClick={() => patch({ rules: [...rules, { kind: "min_value", attribute: "gender", value: "", count: 1 }] })}>
            <Plus className="mr-1 h-4 w-4" />
            Add a rule
          </Button>
          {keys.length === 2 && (
            <p className="text-xs text-muted-foreground">
              Only gender and country are available. Upload the class list again with its
              other columns (programme, year…) ticked to group by them.
            </p>
          )}
        </CardContent>
      </Card>

      <Card className="border-2">
        <CardContent className={`${CARD_PADDING_NO_HEADER} space-y-2`}>
          <p className="font-medium">Will these rules work?</p>
          {warnings.length === 0 ? (
            <p className="flex items-center gap-2 text-sm text-success">
              <CheckCircle2 className="h-4 w-4" />
              Nothing about this class makes them impossible.
            </p>
          ) : (
            <ul className="space-y-1">
              {warnings.map((w) => (
                <li key={w} className="flex items-start gap-2 text-sm">
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-warning" />
                  {w}
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>

      <div className="flex flex-wrap items-center gap-3">
        <Button onClick={() => void save()} disabled={isSaving || invalid !== null}>
          {isSaving && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
          Save
        </Button>
        {invalid && <p className="text-sm text-destructive">{invalid}</p>}
        <div className="ml-auto">
          <ConfirmDelete
            label="Delete this grouping"
            confirmLabel={`Delete ${set.name}`}
            warning="Its groups, memberships and topics all go. Students' attendance is not touched. This cannot be undone."
            onConfirm={async () => {
              try {
                await deleteGroupSet(set.id);
                await onDeleted();
              } catch (e) {
                toast({
                  title: "Could not delete",
                  description: e instanceof Error ? e.message : "Unexpected error.",
                  variant: "destructive",
                });
              }
            }}
            size="sm"
          />
        </div>
      </div>
    </div>
  );
};

export default GroupSettings;
