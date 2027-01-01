import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  existsSync, mkdtempSync, readFileSync, readdirSync, rmdirSync,
  statSync, unlinkSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { snapshot } from "../../../scripts/snapshot.mjs";

const cli = fileURLToPath(new URL("../../../scripts/snapshot.mjs", import.meta.url));

function sample(t) {
  const folder = mkdtempSync(join(tmpdir(), "applybase-snapshot-"));
  const source = join(folder, "source.db");
  const out = join(folder, "review copy.db");
  const live = new DatabaseSync(source);
  t.after(() => {
    live.close();
    // Fail on any abandoned staging directory.
    for (const file of readdirSync(folder)) unlinkSync(join(folder, file));
    rmdirSync(folder);
  });
  live.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA wal_autocheckpoint = 0;
    CREATE TABLE jobs(id INTEGER PRIMARY KEY, title TEXT, employer TEXT, job_url TEXT,
                      status TEXT, salary_min REAL, company_notes TEXT);
    CREATE TABLE stage_events(id INTEGER PRIMARY KEY, job_id INTEGER REFERENCES jobs(id), stage TEXT);
    CREATE TABLE other_settings(label TEXT);
    INSERT INTO jobs VALUES(1, 'Editor', 'Gallery', 'https://example.test/job', 'applied', 1234.5, 'Private sample');
    INSERT INTO stage_events VALUES(1, 1, 'applied');
    INSERT INTO other_settings VALUES('Café');
  `);
  return { source, out, live, folder };
}

test("includes the committed WAL and all tables, never a later or uncommitted edit", async t => {
  const { source, out, live } = sample(t);
  assert.ok(statSync(source + "-wal").size > 0);
  live.exec("BEGIN; UPDATE jobs SET title = 'in flight'");
  const counts = await snapshot(["create", source, out]);
  assert.deepEqual(counts, { jobs: 1, events: 1 });
  live.exec("COMMIT; UPDATE jobs SET title = 'later'");
  assert.deepEqual(await snapshot(["verify", out]), counts);
  const copy = new DatabaseSync(out, { readOnly: true });
  try {
    const row = copy.prepare("SELECT * FROM jobs").get();
    assert.equal(row.title, "Editor");
    assert.equal(row.salary_min, 1234.5);
    assert.equal(row.company_notes, "Private sample");
    assert.equal(copy.prepare("SELECT * FROM other_settings").get().label, "Café");
    assert.equal(live.prepare("SELECT title FROM jobs").get().title, "later");
    if (process.platform !== "win32") assert.equal(statSync(out).mode & 0o777, 0o600);
  } finally {
    copy.close();
  }
});

test("requires a free name, including SQLite sidecars, even for simultaneous saves", async t => {
  const { source, out } = sample(t);
  await assert.rejects(snapshot(["create", source, source]), /unused/);
  for (const suffix of ["", "-wal", "-shm", "-journal"]) {
    writeFileSync(out + suffix, "previous");
    await assert.rejects(snapshot(["create", source, out]), /unused/);
    assert.equal(readFileSync(out + suffix, "utf8"), "previous");
    unlinkSync(out + suffix);
  }
  const results = await Promise.allSettled([
    snapshot(["create", source, out]), snapshot(["create", source, out]),
  ]);
  assert.equal(results.filter(r => r.status === "fulfilled").length, 1);
  assert.deepEqual(await snapshot(["verify", out]), { jobs: 1, events: 1 });
});

test("invalid relationships fail verification without publishing an incomplete copy", async t => {
  const { source, out, live, folder } = sample(t);
  live.exec("PRAGMA foreign_keys=OFF; INSERT INTO stage_events VALUES(2, 999, 'orphan')");
  await assert.rejects(snapshot(["create", source, out]), /foreign key/);
  assert.equal(existsSync(out), false);
  assert.equal(readdirSync(folder).some(name => name.startsWith(".applybase-copy-")), false);
  await assert.rejects(snapshot(["verify", source]), /foreign key/);
});

test("missing, unrelated and non-local inputs cannot create a destination", async t => {
  const { source, out, folder } = sample(t);
  const missing = join(folder, "missing.db");
  const other = join(folder, "unrelated.db");
  const db = new DatabaseSync(other);
  db.exec("CREATE TABLE unrelated(id INTEGER)");
  db.close();
  for (const input of [missing, other, folder, "file:some.db", "https://example.test/x", "//host/share"]) {
    await assert.rejects(snapshot(["create", input, out]));
    assert.equal(existsSync(out), false);
  }
  assert.equal(existsSync(missing), false);
  await assert.rejects(snapshot(["verify"]), /npm run/);
  await assert.rejects(snapshot(["restore", out, source]), /npm run/);
  await assert.rejects(snapshot(["create", source, "file:destination.db"]), /local/);
});

test("the CLI ignores DATABASE_PATH and prints counts without fields or file paths", t => {
  const { source, out, folder } = sample(t);
  const run = (...args) => spawnSync(process.execPath, [cli, ...args], {
    env: { ...process.env, DATABASE_PATH: join(folder, "wrong.db") },
    encoding: "utf8",
    timeout: 15000,
  });
  const saved = run("create", source, out);
  assert.equal(saved.status, 0, saved.stderr);
  const verified = run("verify", out);
  assert.equal(verified.status, 0, verified.stderr);
  assert.match(saved.stdout, /1 application and 1 stage event/);
  assert.equal(saved.stdout, verified.stdout);
  assert.doesNotMatch(saved.stdout, /Private|Gallery|\.db/);
  assert.equal(run("create", source, out).status, 1);
  assert.equal(existsSync(join(folder, "wrong.db")), false);
});
