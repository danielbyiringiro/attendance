/**
 * Group rules: checking a group, placing everybody else, sharing out topics.
 *
 * Pure functions, no network, so they are tested on their own
 * (scripts/test-groups.mjs). The server has its own copy of one of them —
 * `refusal` is group_refusal in migration 064, which is what actually refuses a
 * student's join — and the tests pin the two to the same answers.
 *
 * Everything the prototype hard-coded is a setting here: which attributes
 * matter, what counts, how strict, and how much each rule weighs when
 * auto-assign has to trade one against another.
 */

export type RuleKind = "max_same" | "min_distinct" | "min_value" | "max_value";

export interface GroupRule {
  kind: RuleKind;
  /** "gender", "country", or the name of an attribute column from the roster. */
  attribute: string;
  /** For min_value and max_value: which value is counted. */
  value?: string;
  count: number;
  /** Refuse a student's own join when broken. Default true. */
  strict?: boolean;
  /** How much auto-assign cares, relative to other rules. Default per kind. */
  weight?: number;
}

export interface GroupSetSettings {
  min_size: number;
  max_size: number;
  rules: GroupRule[];
}

/** What the rules know about one student. */
export interface Profile {
  student_id: string;
  name?: string | null;
  gender?: string | null;
  country?: string | null;
  attributes?: Record<string, string> | null;
}

/** The two attributes that live on the student rather than in a class's columns. */
const ownValue = (p: Profile, attribute: string) =>
  attribute === "gender" ? p.gender : attribute === "country" ? p.country : p.attributes?.[attribute];

export const DEFAULT_WEIGHTS: Record<RuleKind, number> = {
  max_same: 10,
  min_distinct: 6,
  min_value: 8,
  max_value: 8,
};

/** Folded for comparison, as group_attr does: trimmed, lower case, blank is null. */
export const attrOf = (p: Profile, attribute: string): string | null => {
  const v = (ownValue(p, attribute) ?? "").trim().toLowerCase();
  return v === "" ? null : v;
};

const fold = (v: string | undefined | null) => {
  const s = (v ?? "").trim().toLowerCase();
  return s === "" ? null : s;
};

const countOf = (members: Profile[], attribute: string, value: string) =>
  members.filter((m) => attrOf(m, attribute) === value).length;

const distinctOf = (members: Profile[], attribute: string) =>
  new Set(members.map((m) => attrOf(m, attribute)).filter((v) => v !== null)).size;

/** Seats the minimums still need: per attribute, the largest of its shortfalls. */
const seatsNeeded = (members: Profile[], rules: GroupRule[]) => {
  const need = new Map<string, number>();
  for (const r of rules) {
    if (r.kind === "min_value") {
      const v = fold(r.value);
      if (v === null) continue;
      const key = `v:${r.attribute}`;
      need.set(key, (need.get(key) ?? 0) + Math.max(0, r.count - countOf(members, r.attribute, v)));
    } else if (r.kind === "min_distinct") {
      const key = `d:${r.attribute}`;
      need.set(key, Math.max(need.get(key) ?? 0, Math.max(0, r.count - distinctOf(members, r.attribute))));
    }
  }
  return Math.max(0, ...need.values());
};

/**
 * Would this student joining these members break a strict rule?
 * The same answer as group_refusal in migration 064.
 */
export const refusal = (
  members: Profile[],
  candidate: Profile,
  set: GroupSetSettings,
): "full" | "rules" | null => {
  const all = [...members.filter((m) => m.student_id !== candidate.student_id), candidate];
  if (all.length > set.max_size) return "full";
  const strict = set.rules.filter((r) => r.strict !== false);

  for (const r of strict) {
    if (r.kind === "max_same") {
      const v = attrOf(candidate, r.attribute);
      if (v !== null && countOf(all, r.attribute, v) > r.count) return "rules";
    } else if (r.kind === "max_value") {
      const v = fold(r.value);
      if (v !== null && attrOf(candidate, r.attribute) === v && countOf(all, r.attribute, v) > r.count) {
        return "rules";
      }
    }
  }
  return seatsNeeded(all, strict) > set.max_size - all.length ? "rules" : null;
};

/** A rule in a sentence, for the rules list and for students. */
export const ruleLabel = (r: GroupRule): string => {
  const attr = r.attribute;
  switch (r.kind) {
    case "max_same":
      return `No more than ${r.count} with the same ${attr}`;
    case "min_distinct":
      return `At least ${r.count} different ${attr} values`;
    case "min_value":
      return `At least ${r.count} with ${attr} “${r.value ?? ""}”`;
    case "max_value":
      return `At most ${r.count} with ${attr} “${r.value ?? ""}”`;
  }
};

/**
 * What staff see on a group's card: rules it breaks, and what it still needs.
 * Every rule, strict or not — staff are the ones balancing it.
 */
export const evaluateGroup = (
  members: Profile[],
  set: GroupSetSettings,
): { issues: string[]; needs: string[] } => {
  const issues: string[] = [];
  const needs: string[] = [];
  const n = members.length;
  if (n > set.max_size) issues.push(`Over the size limit (${n}/${set.max_size})`);

  for (const r of set.rules) {
    if (r.kind === "max_same") {
      const counts = new Map<string, number>();
      for (const m of members) {
        const v = attrOf(m, r.attribute);
        if (v !== null) counts.set(v, (counts.get(v) ?? 0) + 1);
      }
      for (const [v, c] of counts) {
        if (c > r.count) issues.push(`${c} with ${r.attribute} “${v}” (max ${r.count})`);
      }
    } else if (r.kind === "max_value") {
      const v = fold(r.value);
      const c = v === null ? 0 : countOf(members, r.attribute, v);
      if (c > r.count) issues.push(`${c} with ${r.attribute} “${r.value}” (max ${r.count})`);
    } else if (r.kind === "min_value") {
      const v = fold(r.value);
      const c = v === null ? 0 : countOf(members, r.attribute, v);
      if (c < r.count) needs.push(`${r.count - c} more with ${r.attribute} “${r.value}”`);
    } else if (r.kind === "min_distinct") {
      const d = distinctOf(members, r.attribute);
      if (d < r.count) needs.push(`${r.count - d} more different ${r.attribute}`);
    }
  }
  if (n < set.min_size) {
    const k = set.min_size - n;
    needs.push(`${k} more member${k === 1 ? "" : "s"}`);
  }
  return { issues, needs };
};

/**
 * How far a group is from its rules, as a number for the search to shrink.
 * The prototype's penalty, with each rule's weight now a setting.
 */
export const penalty = (members: Profile[], set: GroupSetSettings, withSize = true): number => {
  if (members.length === 0) return 0;
  let p = 0;
  for (const r of set.rules) {
    const w = r.weight ?? DEFAULT_WEIGHTS[r.kind];
    if (r.kind === "max_same") {
      const counts = new Map<string, number>();
      for (const m of members) {
        const v = attrOf(m, r.attribute);
        if (v !== null) counts.set(v, (counts.get(v) ?? 0) + 1);
      }
      for (const c of counts.values()) p += w * Math.max(0, c - r.count);
    } else if (r.kind === "min_distinct") {
      // Not before there are two people to be different: one member cannot
      // be diverse, and penalising it makes the search avoid starting groups.
      if (members.length >= 2) p += w * Math.max(0, r.count - distinctOf(members, r.attribute));
    } else if (r.kind === "min_value") {
      const v = fold(r.value);
      if (v !== null) p += w * Math.max(0, r.count - countOf(members, r.attribute, v));
    } else if (r.kind === "max_value") {
      const v = fold(r.value);
      if (v !== null) p += w * Math.max(0, countOf(members, r.attribute, v) - r.count);
    }
  }
  if (withSize) {
    p += 12 * Math.max(0, set.min_size - members.length);
    p += 50 * Math.max(0, members.length - set.max_size);
  }
  return p;
};

/** A small seeded generator, so a plan can be reproduced and tested. */
export const seededRandom = (seed: number) => {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};

export interface BoardGroup {
  id: string;
  name: string;
  locked: boolean;
  topic_id?: string | null;
}

export interface BoardStudent extends Profile {
  group_id: string | null;
  auto_placed: boolean;
}

export interface AssignPlan {
  new_groups: { key: string; name: string }[];
  placements: { student_id: string; group: string }[];
}

/**
 * Place everybody without a group.
 *
 * Keeps every group a student chose or staff made by hand, and never touches a
 * locked group. Students auto-assign placed last time may be moved again, so
 * a second run can improve on the first. Opens as few new groups as fit
 * everyone, fills them greedily, then swaps pairs while that lowers the total
 * penalty — the prototype's search, unchanged in shape.
 */
export const autoAssign = (
  students: BoardStudent[],
  groups: BoardGroup[],
  set: GroupSetSettings,
  opts: { seed?: number; iterations?: number } = {},
): AssignPlan => {
  const rand = seededRandom(opts.seed ?? Date.now());
  const iterations = opts.iterations ?? 6000;
  const mx = set.max_size;

  const members = new Map<string, BoardStudent[]>();
  for (const g of groups) members.set(g.id, []);
  const pool: BoardStudent[] = [];
  for (const s of students) {
    if (s.group_id && members.has(s.group_id)) members.get(s.group_id)!.push(s);
    else pool.push(s);
  }
  if (pool.length === 0) return { new_groups: [], placements: [] };

  const open = groups.filter((g) => !g.locked && members.get(g.id)!.length < mx).map((g) => g.id);
  let total = pool.length;
  for (const id of open) total += members.get(id)!.length;
  let newCount = Math.max(0, Math.ceil(total / mx) - open.length);
  const capacity = () => open.reduce((c, id) => c + mx - members.get(id)!.length, 0);
  while (capacity() + newCount * mx < pool.length) newCount += 1;

  const targets = [...open];
  for (let i = 0; i < newCount; i += 1) {
    members.set(`new${i}`, []);
    targets.push(`new${i}`);
  }

  const movable = new Set<string>(pool.map((s) => s.student_id));
  for (const id of open) for (const m of members.get(id)!) if (m.auto_placed) movable.add(m.student_id);
  const original = new Map(students.map((s) => [s.student_id, s.group_id]));

  // The commonest values first, so they are spread before the room runs out.
  // Fisher–Yates with the seeded generator, then a stable sort by frequency.
  const shuffled = [...pool];
  for (let i = shuffled.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rand() * (i + 1));
    [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
  }
  const spreadAttr = set.rules.find((r) => r.kind === "max_same" || r.kind === "min_distinct")?.attribute;
  if (spreadAttr) {
    const freq = new Map<string, number>();
    for (const s of shuffled) {
      const v = attrOf(s, spreadAttr) ?? "";
      freq.set(v, (freq.get(v) ?? 0) + 1);
    }
    shuffled.sort((a, b) => (freq.get(attrOf(b, spreadAttr) ?? "") ?? 0) - (freq.get(attrOf(a, spreadAttr) ?? "") ?? 0));
  }

  for (const st of shuffled) {
    let best: string | null = null;
    let bestKey: [number, number] | null = null;
    for (const t of targets) {
      const mem = members.get(t)!;
      if (mem.length >= mx) continue;
      const key: [number, number] = [
        penalty([...mem, st], set, false) - penalty(mem, set, false),
        mem.length,
      ];
      if (bestKey === null || key[0] < bestKey[0] || (key[0] === bestKey[0] && key[1] < bestKey[1])) {
        best = t;
        bestKey = key;
      }
    }
    members.get(best!)!.push(st);
  }

  const pen = (t: string) => penalty(members.get(t)!, set);
  const nt = targets.length;
  for (let it = 0; it < iterations && nt > 1; it += 1) {
    const a = targets[Math.floor(rand() * nt)];
    const b = targets[Math.floor(rand() * nt)];
    if (a === b) continue;
    const ma = members.get(a)!;
    const mb = members.get(b)!;
    const ia = ma.map((m, i) => (movable.has(m.student_id) ? i : -1)).filter((i) => i >= 0);
    if (ia.length === 0) continue;
    const xi = ia[Math.floor(rand() * ia.length)];
    const before = pen(a) + pen(b);

    if (mb.length < mx && rand() < 0.4) {
      const [x] = ma.splice(xi, 1);
      mb.push(x);
      if (pen(a) + pen(b) >= before) {
        mb.pop();
        ma.splice(xi, 0, x);
      }
    } else {
      const ib = mb.map((m, i) => (movable.has(m.student_id) ? i : -1)).filter((i) => i >= 0);
      if (ib.length === 0) continue;
      const yi = ib[Math.floor(rand() * ib.length)];
      [ma[xi], mb[yi]] = [mb[yi], ma[xi]];
      const after = pen(a) + pen(b);
      if (after > before || (after === before && rand() < 0.7)) {
        [ma[xi], mb[yi]] = [mb[yi], ma[xi]];
      }
    }
  }

  const plan: AssignPlan = { new_groups: [], placements: [] };
  for (const t of targets) {
    const mem = members.get(t)!;
    if (t.startsWith("new")) {
      if (mem.length === 0) continue;
      // Blank: the server numbers it, after whatever the class already has.
      plan.new_groups.push({ key: t, name: "" });
    }
    for (const m of mem) {
      if (!movable.has(m.student_id)) continue;
      if (original.get(m.student_id) === t) continue;
      plan.placements.push({ student_id: m.student_id, group: t });
    }
  }
  return plan;
};

export interface Topic {
  id: string;
  title: string;
  max_groups: number | null;
}

export interface TopicChoice {
  group_id: string;
  topic_id: string;
  rank: number;
}

/**
 * Share topics out among groups. Returns { group id: topic id | null }.
 *
 * With rankings: first choices first, in a random order of groups so nobody
 * wins by being early; then second choices for the groups still without one;
 * and so on. Groups that ranked nothing, or whose choices all filled, take
 * whatever still has room, at random. Without rankings it is that last step
 * alone: a fair random share. Groups that already have a topic keep it unless
 * `reassignAll` is set.
 */
export const assignTopics = (
  groups: BoardGroup[],
  topics: Topic[],
  choices: TopicChoice[],
  defaultCap: number | null,
  opts: { seed?: number; reassignAll?: boolean } = {},
): Record<string, string | null> => {
  const rand = seededRandom(opts.seed ?? Date.now());
  const capOf = (t: Topic) => t.max_groups ?? defaultCap ?? Infinity;
  const used = new Map<string, number>(topics.map((t) => [t.id, 0]));
  const out: Record<string, string | null> = {};

  const keep = opts.reassignAll ? [] : groups.filter((g) => g.topic_id && used.has(g.topic_id));
  for (const g of keep) used.set(g.topic_id!, used.get(g.topic_id!)! + 1);
  let waiting = groups.filter((g) => !keep.includes(g));

  const shuffle = <T,>(xs: T[]) => {
    const a = [...xs];
    for (let i = a.length - 1; i > 0; i -= 1) {
      const j = Math.floor(rand() * (i + 1));
      [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
  };
  const room = (id: string) => {
    const t = topics.find((x) => x.id === id);
    return t !== undefined && used.get(id)! < capOf(t);
  };

  const maxRank = Math.max(0, ...choices.map((c) => c.rank));
  for (let rank = 1; rank <= maxRank; rank += 1) {
    for (const g of shuffle(waiting)) {
      const c = choices.find((x) => x.group_id === g.id && x.rank === rank);
      if (c && room(c.topic_id)) {
        out[g.id] = c.topic_id;
        used.set(c.topic_id, used.get(c.topic_id)! + 1);
      }
    }
    waiting = waiting.filter((g) => !(g.id in out));
  }

  // The rest, spread evenly: always the least-used topic that has room.
  for (const g of shuffle(waiting)) {
    const open = shuffle(topics.filter((t) => room(t.id)));
    open.sort((a, b) => used.get(a.id)! - used.get(b.id)!);
    const pick = open[0];
    out[g.id] = pick ? pick.id : null;
    if (pick) used.set(pick.id, used.get(pick.id)! + 1);
  }
  return out;
};

/**
 * "Will these rules work?" — things about the class that make a rule
 * impossible however the groups are made, said before anybody tries.
 */
export const feasibility = (students: Profile[], set: GroupSetSettings): string[] => {
  const out: string[] = [];
  const n = students.length;
  if (n === 0) return ["Nobody is enrolled in this class yet."];
  const groups = Math.ceil(n / set.max_size);
  if (n < set.min_size) out.push(`The class has ${n} students, fewer than the minimum group size of ${set.min_size}.`);
  if (groups * set.min_size > n) {
    out.push(
      `${n} students make ${groups} groups of at most ${set.max_size}, but ${groups} groups of at least ${set.min_size} need ${groups * set.min_size}. Some groups will be small.`,
    );
  }
  for (const r of set.rules) {
    const v = fold(r.value);
    if (r.kind === "min_value" && v !== null) {
      const have = countOf(students, r.attribute, v);
      if (have < groups * r.count) {
        out.push(
          `${ruleLabel(r)}: ${groups} groups need ${groups * r.count}, and the class has ${have}.`,
        );
      }
    } else if (r.kind === "max_value" && v !== null) {
      const have = countOf(students, r.attribute, v);
      if (have > groups * r.count) {
        out.push(`${ruleLabel(r)}: ${have} students, and ${groups} groups can hold ${groups * r.count}.`);
      }
    } else if (r.kind === "max_same") {
      const counts = new Map<string, number>();
      for (const s of students) {
        const x = attrOf(s, r.attribute);
        if (x !== null) counts.set(x, (counts.get(x) ?? 0) + 1);
      }
      for (const [x, c] of counts) {
        if (c > groups * r.count) {
          out.push(`${ruleLabel(r)}: ${c} have “${x}”, and ${groups} groups can hold ${groups * r.count}.`);
        }
      }
    } else if (r.kind === "min_distinct") {
      const d = distinctOf(students, r.attribute);
      if (d < r.count) out.push(`${ruleLabel(r)}: the class only has ${d}.`);
    }
    const missing = students.filter((s) => attrOf(s, r.attribute) === null).length;
    if (missing > 0) {
      out.push(`${missing} student${missing === 1 ? " has" : "s have"} no ${r.attribute} on record, so “${ruleLabel(r)}” cannot count them.`);
    }
  }
  return [...new Set(out)];
};

/** Every attribute any student in the class has: gender and country first. */
export const attributeKeys = (students: Profile[]): string[] => {
  const keys = new Set<string>();
  for (const s of students) for (const k of Object.keys(s.attributes ?? {})) keys.add(k);
  keys.delete("gender");
  keys.delete("country");
  return ["gender", "country", ...[...keys].sort((a, b) => a.localeCompare(b))];
};

/** The values one attribute takes in the class, as written, commonest first. */
export const valuesOf = (students: Profile[], attribute: string): string[] => {
  const seen = new Map<string, { label: string; n: number }>();
  for (const s of students) {
    const raw = ownValue(s, attribute);
    const k = fold(raw);
    if (k === null) continue;
    const e = seen.get(k) ?? { label: (raw ?? "").trim(), n: 0 };
    e.n += 1;
    seen.set(k, e);
  }
  return [...seen.values()].sort((a, b) => b.n - a.n).map((e) => e.label);
};
