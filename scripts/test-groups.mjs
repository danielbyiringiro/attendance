// Tests for src/lib/groupRules.ts — run with `npm run test:groups`.
//
// The refusal cases repeat sql/tests/064_groups_and_topics.assert.sql on
// purpose: the browser's check and the server's group_refusal must agree, or
// the staff screen will say a move is fine that a student's join would refuse.

import { build } from "esbuild";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
let failed = 0;
let passed = 0;
const ok = (label, cond, detail = "") => {
  if (cond) {
    passed += 1;
    console.log(`  ok   ${label}`);
  } else {
    failed += 1;
    console.log(`  FAIL ${label}${detail ? `\n       ${detail}` : ""}`);
  }
};
const eq = (label, actual, expected) =>
  ok(label, JSON.stringify(actual) === JSON.stringify(expected),
    `expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);

const out = join(mkdtempSync(join(tmpdir(), "groups-")), "groups.mjs");
await build({
  entryPoints: [join(root, "src/lib/groupRules.ts")],
  outfile: out,
  bundle: true,
  format: "esm",
  platform: "node",
  logLevel: "silent",
});
const G = await import(pathToFileURL(out).href);

const person = (id, gender, programme) => ({
  student_id: id,
  name: id,
  gender,
  attributes: programme ? { Programme: programme } : {},
});

// The same class as the SQL assert: max 3, at least one woman, at most two
// from one programme.
const set = {
  min_size: 2,
  max_size: 3,
  rules: [
    { kind: "min_value", attribute: "gender", value: "Female", count: 1 },
    { kind: "max_same", attribute: "Programme", count: 2 },
  ],
};
const g2 = person("G2", "Male", "CS");
const g3 = person("G3", "Male", "Maths");
const g4 = person("G4", "Female", "CS");
const g5 = person("G5", "Male", "CS");
const g1 = person("G1", "Female", "CS");
const g7 = person("G7", "Female", "cs ");

console.log("\nrefusal — the same answers as group_refusal");
eq("two men leave a seat for the woman", G.refusal([g2], g3, set), null);
eq("a third man leaves none", G.refusal([g2, g3], g5, set), "rules");
eq("the woman fills it", G.refusal([g2, g3], g4, set), null);
eq("a fourth is full", G.refusal([g2, g3, g4], person("G6", "Female", "Maths"), set), "full");
eq("a third from one programme is refused, whatever the spacing and case", G.refusal([g1, g5], g7, set), "rules");
eq("starting a group alone is fine", G.refusal([], g5, set), null);
eq("rejoining your own group is not counted twice", G.refusal([g2, g3, g4], g4, set), null);
eq("a rule that is not strict refuses nothing",
  G.refusal([g2, g3], g5, { ...set, rules: [{ ...set.rules[0], strict: false }] }), null);
eq("nobody with no gender recorded is blocked by a gender limit",
  G.refusal([g2], person("X", null, "Art"), { ...set, rules: [{ kind: "max_value", attribute: "gender", value: "Male", count: 1 }] }),
  null);
eq("two minimums on one attribute add up",
  G.refusal([person("A", "Female")], person("B", "Female"), {
    min_size: 1, max_size: 3, rules: [
      { kind: "min_value", attribute: "gender", value: "Female", count: 1 },
      { kind: "min_value", attribute: "gender", value: "Male", count: 2 },
    ],
  }), "rules");

// Country, as 064's "Mixed" grouping: pairs, two countries required.
const pairs = { min_size: 1, max_size: 2, rules: [{ kind: "min_distinct", attribute: "country", count: 2 }] };
const gh = (id) => ({ student_id: id, country: "Ghana" });
eq("a second Ghanaian would leave no seat for another country", G.refusal([gh("A")], gh("B"), pairs), "rules");
eq("somebody from Nigeria fits", G.refusal([gh("A")], { student_id: "C", country: "nigeria " }, pairs), null);
eq("country is read from the student, not from the class's columns",
  G.attrOf({ student_id: "X", country: "Ghana", attributes: { country: "Togo" } }, "country"), "ghana");

console.log("\nevaluateGroup");
const ev = G.evaluateGroup([g2, g5, person("Z", "Male", "CS")], set);
ok("an all-CS, all-male group of three breaks the programme limit", ev.issues.some((i) => i.includes("“cs”")), JSON.stringify(ev));
ok("and still needs a woman", ev.needs.some((n) => n.includes("Female")), JSON.stringify(ev));
eq("a balanced group is complete", G.evaluateGroup([g2, g3, g4], set), { issues: [], needs: [] });
ok("too few members is a need, not an issue", G.evaluateGroup([g4], set).needs.includes("1 more member"));

console.log("\nautoAssign");
const cls = [];
for (let i = 0; i < 20; i += 1) {
  cls.push({
    ...person(`S${i}`, i % 4 === 0 ? "Female" : "Male", ["CS", "Maths", "Bio"][i % 3]),
    group_id: null,
    auto_placed: false,
  });
}
const five = { min_size: 4, max_size: 5, rules: [
  { kind: "min_value", attribute: "gender", value: "Female", count: 1 },
  { kind: "max_same", attribute: "Programme", count: 2 },
] };
const plan = G.autoAssign(cls, [], five, { seed: 7 });
eq("twenty students make four new groups", plan.new_groups.length, 4);
eq("everybody is placed", plan.placements.length, 20);
const byGroup = new Map();
for (const p of plan.placements) byGroup.set(p.group, [...(byGroup.get(p.group) ?? []), cls.find((s) => s.student_id === p.student_id)]);
ok("no group is over the limit", [...byGroup.values()].every((m) => m.length <= 5));
ok("every group has a woman — five women, four groups, it fits",
  [...byGroup.values()].every((m) => m.some((s) => s.gender === "Female")));
ok("no group has three from one programme",
  [...byGroup.values()].every((m) => G.evaluateGroup(m, five).issues.length === 0),
  JSON.stringify([...byGroup.values()].map((m) => m.map((s) => `${s.gender[0]}${s.attributes.Programme}`))));
eq("the same seed gives the same plan", G.autoAssign(cls, [], five, { seed: 7 }), plan);

// Kept: a group somebody chose, and a locked one.
const mixed = cls.map((s, i) => {
  if (i < 3) return { ...s, group_id: "chosen", auto_placed: false };
  if (i < 5) return { ...s, group_id: "locked", auto_placed: false };
  return s;
});
const plan2 = G.autoAssign(mixed, [
  { id: "chosen", name: "Chosen", locked: false },
  { id: "locked", name: "Locked", locked: true },
], five, { seed: 3 });
ok("a student who chose their group is not moved",
  !plan2.placements.some((p) => ["S0", "S1", "S2"].includes(p.student_id)));
ok("nobody is put into a locked group", !plan2.placements.some((p) => p.group === "locked"));
ok("a locked group's members stay", !plan2.placements.some((p) => ["S3", "S4"].includes(p.student_id)));
eq("everyone else is placed", plan2.placements.length, 15);
ok("the chosen group is topped up, not ignored", plan2.placements.some((p) => p.group === "chosen"));
eq("nobody to place is an empty plan", G.autoAssign(mixed.map((s) => ({ ...s, group_id: "chosen" })),
  [{ id: "chosen", name: "C", locked: false }], five, { seed: 1 }), { new_groups: [], placements: [] });

console.log("\nassignTopics");
const groups = ["a", "b", "c", "d"].map((id) => ({ id, name: id, locked: false, topic_id: null }));
const topics = [
  { id: "t1", title: "One", max_groups: 1 },
  { id: "t2", title: "Two", max_groups: null },
  { id: "t3", title: "Three", max_groups: null },
];
const choices = [
  { group_id: "a", topic_id: "t1", rank: 1 },
  { group_id: "b", topic_id: "t1", rank: 1 },
  { group_id: "b", topic_id: "t3", rank: 2 },
  { group_id: "c", topic_id: "t2", rank: 1 },
];
const assigned = G.assignTopics(groups, topics, choices, 2, { seed: 11 });
ok("a topic with a cap of one goes to one group", Object.values(assigned).filter((t) => t === "t1").length === 1);
ok("whoever missed out on their first choice gets their second",
  assigned.a === "t1" ? assigned.b === "t3" : assigned.b === "t1" && assigned.a !== "t1");
eq("a first choice with room is honoured", assigned.c, "t2");
ok("a group that ranked nothing still gets a topic", assigned.d !== null && assigned.d !== undefined);
ok("the grouping's default cap holds", Object.values(assigned).filter((t) => t === "t2").length <= 2);
const kept = G.assignTopics([{ ...groups[0], topic_id: "t1" }, groups[1]], topics, choices, 2, { seed: 1 });
ok("a group that already has a topic keeps it", !("a" in kept) && kept.b !== "t1");
// When everything is full a group gets none, rather than doubling up.
ok("of two groups and one single-seat topic, exactly one gets it",
  Object.values(G.assignTopics(groups.slice(0, 2), [topics[0]], [], null, { seed: 2 })).filter(Boolean).length === 1);

console.log("\nfeasibility");
const few = [person("A", "Female", "CS"), ...Array.from({ length: 9 }, (_, i) => person(`M${i}`, "Male", "CS"))];
const warnings = G.feasibility(few, { min_size: 4, max_size: 5, rules: [{ kind: "min_value", attribute: "gender", value: "Female", count: 1 }] });
ok("one woman for two groups is said out loud", warnings.some((w) => w.includes("need 2") && w.includes("has 1")), JSON.stringify(warnings));
ok("students with no value on record are counted",
  G.feasibility([person("A", null)], { min_size: 1, max_size: 3, rules: [{ kind: "min_value", attribute: "gender", value: "Female", count: 1 }] })
    .some((w) => w.includes("no gender on record")));
eq("an empty class says so", G.feasibility([], five), ["Nobody is enrolled in this class yet."]);

console.log("\nattributes");
eq("gender and country first, then the roster's columns",
  G.attributeKeys([person("A", "F", "CS"), { student_id: "B", attributes: { Year: "2" } }]),
  ["gender", "country", "Programme", "Year"]);
eq("values commonest first, as written", G.valuesOf([g1, g4, g2], "gender"), ["Female", "Male"]);
eq("folding: case and spaces", G.attrOf(g7, "Programme"), "cs");

console.log(`\n${passed}/${passed + failed} passed`);
if (failed) process.exit(1);
