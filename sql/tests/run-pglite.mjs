#!/usr/bin/env node
// ============================================================================
// The migration harness, without Docker.
//
//   npm run test:sql:lite              apply everything and assert
//   npm run test:sql:lite -- 064       only the assert files whose name has 064
//
// Does what run.sh does — shim, legacy fixture, every migration twice, every
// *.assert.sql — but against PGlite: real Postgres compiled to WebAssembly,
// running inside this Node process. No container, no image, no volume left on
// disk afterwards. run.sh stays, and stays the reference: it runs Postgres 15,
// the version Supabase runs, and this runs whatever PGlite bundles.
//
// What differs, and why it is safe:
//
//   * One server, not one psql session per file. run.sh gets a fresh session
//     for every assert file for free; here each assert file runs in a fresh
//     copy of the database made from a snapshot taken after the migrations,
//     so nothing an assert file leaves behind — a role, a setting, an
//     uncommitted transaction — reaches the next one.
//   * No pgcrypto. The shim asks for it only for gen_random_uuid(), which has
//     been built in since Postgres 13, so that one line is skipped.
//   * No pg_cron, exactly as in run.sh: 031 already guards for it.
//   * Temporary tables are granted to every role, as stock Postgres does and
//     PGlite does not.
//
// Nothing here touches any Supabase project.
// ============================================================================

import { readFileSync, readdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const MIGRATIONS_DIR = join(HERE, "..", "migrations");

// Overridable so it can be tried from outside the project before installing.
const { PGlite } = await import(
  process.env.PGLITE_PATH ? pathToFileURL(process.env.PGLITE_PATH).href : "@electric-sql/pglite"
);

const filter = process.argv[2] ?? "";
const red = (s) => console.log(`\x1b[31m${s}\x1b[0m`);
const green = (s) => console.log(`\x1b[32m${s}\x1b[0m`);
const dim = (s) => console.log(`\x1b[2m${s}\x1b[0m`);

const read = (p) => readFileSync(p, "utf8");
const sqlFiles = (dir, suffix) =>
  readdirSync(dir)
    .filter((f) => f.endsWith(suffix))
    .sort()
    .map((f) => join(dir, f));

const shim = read(join(HERE, "00_shim.sql")).replace(
  /^CREATE EXTENSION IF NOT EXISTS pgcrypto;$/m,
  "-- pgcrypto skipped: gen_random_uuid() is built in",
);

// The default database, in the first copy and every copy made from it. Asking
// for another name here and not in the copies leaves the copies connected to a
// database that has none of the schema.
const db = new PGlite();

const apply = async (database, label, sql) => {
  try {
    await database.exec(sql);
  } catch (e) {
    red(`failed in ${label}: ${e.message}`);
    if (e.where) dim(e.where);
    throw e;
  }
};

try {
  // Stock Postgres lets every role make temporary tables; PGlite's database
  // does not. Assert files that SET ROLE authenticated and then create one
  // would otherwise fail on a permission no real server withholds.
  await db.exec(`DO $g$ BEGIN
    EXECUTE format('GRANT TEMPORARY ON DATABASE %I TO PUBLIC', current_database());
  END $g$;`);

  dim("applying shim ...");
  await apply(db, "00_shim.sql", shim);
  dim("applying legacy fixture ...");
  await apply(db, "00_legacy_fixture.sql", read(join(HERE, "00_legacy_fixture.sql")));

  const migrations = sqlFiles(MIGRATIONS_DIR, ".sql");
  for (const m of migrations) {
    dim(`applying ${m.split(/[\\/]/).pop()} ...`);
    await apply(db, m, read(m));
  }

  // Every migration must be safe to run twice: they are pasted into the
  // Supabase SQL Editor by hand, and one will be re-run.
  dim("re-applying all migrations (idempotency) ...");
  for (const m of migrations) {
    try {
      await db.exec(read(m));
    } catch (e) {
      red(`NOT IDEMPOTENT: ${m.split(/[\\/]/).pop()} failed on second application`);
      red(e.message);
      process.exit(1);
    }
  }

  const snapshot = await db.dumpDataDir();

  const asserts = sqlFiles(HERE, ".assert.sql").filter((a) => a.includes(filter));
  let failed = 0;
  for (const a of asserts) {
    const name = a.split(/[\\/]/).pop();
    const fresh = new PGlite({ loadDataDir: snapshot });
    try {
      await fresh.exec(read(a));
      green(`  ok   ${name}`);
    } catch (e) {
      red(`  FAIL ${name}`);
      console.log(`       ${e.message}`);
      failed += 1;
    } finally {
      await fresh.close();
    }
  }

  const one = async (q) => (await db.query(q)).rows[0];
  const students = await one("SELECT count(*)::int AS n FROM public.students");
  const checkins = await one("SELECT count(*)::int AS n FROM legacy.present_students");
  console.log();
  console.log(`fixture:      ${students.n} students, ${checkins.n} check-ins`);
  console.log(`migrations:   ${migrations.length} applied twice`);
  console.log(`asserts:      ${asserts.length - failed}/${asserts.length} passed`);

  if (failed) {
    red("FAILED");
    process.exit(1);
  }
  green("PASSED");
} finally {
  await db.close();
}
