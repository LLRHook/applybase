import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { createClient } from "@libsql/client";
import { createDbFromClient } from "../src/db/client.js";
import { runMigrations } from "../src/db/migrate.js";
import { jobs, settings, stageEvents, tracerLinks } from "../src/db/schema.js";
import { JobService } from "../src/services/job.service.js";
import { exportBackup, importBackup, previewBackup, validateBackup } from "../src/services/transfer.service.js";

const url = "file::memory:?cache=shared";
const anchor = createClient({ url });
const client = createClient({ url });
const db = createDbFromClient(client);
const service = new JobService(db);

before(async () => { await runMigrations(client); });
beforeEach(async () => {
  await client.executeMultiple("DELETE FROM tracer_links; DELETE FROM stage_events; DELETE FROM jobs; DELETE FROM settings;");
});
after(() => { client.close(); anchor.close(); });

function application(n: number) {
  return {
    title: "Role " + n, employer: "Demo Company", jobUrl: "https://example.test/jobs?id=" + n,
    location: null, remote: false, foundVia: "other", status: "screening",
    appliedAt: "2026-03-04T15:00:00.000Z", createdAt: "2026-03-04 15:00:00",
    updatedAt: "2026-03-06T09:00:00Z", followUpDate: "2026-03-12", followUpDone: false,
    stageEvents: [
      { stage: "applied", outcome: "pending", actor: "user", createdAt: "2026-03-04 15:00:00" },
      { stage: "screening", outcome: null, actor: "user", createdAt: "2026-03-06 09:00:00" },
    ],
  };
}

const backup = {
  format: "applybase.applications", version: 1,
  applications: [application(1), { ...application(2), status: "archived", followUpDone: true }],
};

test("export is stable and excludes unrelated tables, free text, IDs and computed keys", async () => {
  const { title, employer, jobUrl } = application(1);
  const job = await service.create({ title, employer, jobUrl, location: "Remote", companyNotes: "omitted" });
  await db.insert(settings).values({ key: "fixture", value: "omitted" });
  await db.insert(tracerLinks).values({ token: "omitted", jobId: job.id, originalUrl: job.jobUrl });
  await db.update(stageEvents).set({ notes: "omitted" });
  await db.update(jobs).set({ interviewNotes: "omitted", salary: "omitted", jobDescription: "omitted" });
  const first = await exportBackup(db);
  assert.equal(JSON.stringify(first), JSON.stringify(await exportBackup(db)));
  assert.ok(!JSON.stringify(first).includes("omitted"));
  assert.deepEqual(Object.keys(first.applications[0]).sort(), Object.keys(application(1)).sort());
  assert.deepEqual(Object.keys(first.applications[0].stageEvents[0]).sort(), ["actor", "createdAt", "outcome", "stage"]);
});

test("preview is read-only, then additive import remaps IDs and preserves timeline and inbox", async () => {
  const existing = await service.create({ title: "Existing", employer: "Demo", jobUrl: "https://example.test/old" });
  const before = await service.getById(existing.id);
  const report = await previewBackup(db, backup);
  const { reminders, ...summary } = report;
  assert.equal(reminders.completed, 1);
  assert.equal(reminders.overdue + reminders.today + reminders.upcoming, 1);
  assert.deepEqual(summary, {
    applications: 2, events: 4, statuses: { screening: 1, archived: 1 },
    conflicts: [], canImport: true,
  });
  assert.equal((await service.list({})).total, 1);
  assert.deepEqual(await importBackup(db, backup), { imported: 2, events: 4 });
  assert.deepEqual(await service.getById(existing.id), before);
  const due = await service.getFollowUps("2026-03-12");
  assert.equal(due.length, 1);
  assert.equal(due[0].title, "Role 1");
  const duplicate = await service.checkDuplicate({ jobUrl: "https://www.example.test/jobs/?utm_medium=test&id=1" });
  assert.equal(duplicate?.id, due[0].id);
  const byName = await service.checkDuplicate({ title: " ROLE  2 ", employer: "demo company" });
  assert.equal(byName?.status, "archived");
  assert.deepEqual((await exportBackup(db)).applications.slice(1), backup.applications);
  await assert.rejects(importBackup(db, backup), /duplicate/);
  assert.equal((await service.list({})).total, 3);
});

test("a duplicate URL or normalized title and employer inside the file rejects every row", async () => {
  const input = { ...backup, applications: [
    application(1), { ...application(2), jobUrl: "https://www.example.test/jobs/?id=1&gh_src=demo" },
    { ...application(3), employer: " demo   COMPANY ", title: " role  2 " },
  ] };
  const preview = await previewBackup(db, input);
  assert.deepEqual(preview.conflicts, [
    { row: 2, by: "url", with: "row 1" },
    { row: 3, by: "title_employer", with: "row 2" },
  ]);
  assert.equal(preview.canImport, false);
  await assert.rejects(importBackup(db, input), /duplicate/);
  assert.equal((await service.list({})).total, 0);
});

test("a matching row added after preview blocks import even without stored keys", async () => {
  assert.ok((await previewBackup(db, backup)).canImport);
  await db.insert(jobs).values({
    title: " role   2", employer: "DEMO COMPANY", status: "archived", jobUrl: "https://example.test/elsewhere",
  });
  await assert.rejects(importBackup(db, backup), /duplicate/);
  assert.equal((await service.list({})).total, 1);
  assert.equal((await db.select().from(stageEvents)).length, 0);
});

test("invalid metadata, dates, statuses, unsafe URLs and unknown fields fail before writing", async () => {
  assert.throws(() => validateBackup({ ...backup, version: 2 }), /version/);
  assert.throws(() => validateBackup({ ...backup, format: "other" }), /format/);
  assert.throws(() => validateBackup({ ...backup, settings: {} }), /root/);
  assert.equal((await previewBackup(db, { ...backup, applications: [] })).canImport, false);
  for (const change of [
    { id: 123 }, { companyNotes: "private" }, { title: "  " }, { status: "unknown" },
    { jobUrl: "file:///invalid" }, { jobUrl: "https://example.test/?access_token=fixture" },
    { jobUrl: "https://example.test/#token=fixture" }, { jobUrl: "https://user@example.test/" },
    { followUpDate: "2026-02-29" }, { followUpDone: 0 }, { createdAt: "2026-13-01 09:00:00" },
    { stageEvents: [{ ...application(1).stageEvents[0], actor: "invalid" }] },
    { stageEvents: [{ ...application(1).stageEvents[0], notes: "private" }] },
  ]) {
    const input = { ...backup, applications: [application(1), { ...application(2), ...change }] };
    await assert.rejects(importBackup(db, input), /Invalid v1 backup/);
  }
  assert.equal((await service.list({})).total, 0);
});

test("a late event failure rolls back applications and earlier events", async () => {
  await client.execute(`CREATE TRIGGER fail_history BEFORE INSERT ON stage_events
    WHEN (SELECT count(*) FROM jobs) = 2 BEGIN SELECT RAISE(ABORT, 'fixture'); END`);
  try {
    await assert.rejects(importBackup(db, backup), /stage_events/);
  } finally {
    await client.execute("DROP TRIGGER fail_history");
  }
  assert.equal((await service.list({})).total, 0);
  assert.equal((await db.select().from(stageEvents)).length, 0);
});

test("a JobStuff source exports without migration but cannot receive an import", (t) => {
  const folder = mkdtempSync(join(tmpdir(), "applybase-transfer-"));
  t.after(() => rmSync(folder, { recursive: true, force: true, maxRetries: 3 }));
  const source = join(folder, "source.db");
  const file = join(folder, "jobs.json");
  const legacy = new DatabaseSync(source);
  try {
    // Only the shared columns and one field deliberately excluded from transfer.
    legacy.exec(`
      CREATE TABLE jobs (
        id INTEGER PRIMARY KEY, title TEXT, employer TEXT, job_url TEXT, status TEXT,
        location TEXT, remote INTEGER, found_via TEXT, applied_at TEXT, created_at TEXT,
        updated_at TEXT, follow_up_date TEXT, follow_up_done INTEGER, company_notes TEXT
      );
      CREATE TABLE stage_events (
        id INTEGER PRIMARY KEY, job_id INTEGER, stage TEXT, outcome TEXT, actor TEXT, created_at TEXT
      );
      INSERT INTO jobs VALUES (
        38, 'Test role', 'Example', 'https://example.test/38', 'applied', NULL, 1, NULL, NULL,
        '2026-12-14 12:01:00', '2026-12-15 14:05:06', '2026-12-21', 0, 'private notes'
      );
      INSERT INTO stage_events VALUES (59, 38, 'applied', NULL, 'user', '2026-12-14 12:01:00');
    `);
  } finally {
    legacy.close();
  }
  const original = readFileSync(source);
  // Run the actual CLI in a fresh process. Native SQLite file handles must
  // be released before the Windows runner can clean up the fixture directory.
  function run(expectedExit: number, ...args: string[]) {
    const script = fileURLToPath(new URL("../src/transfer.ts", import.meta.url));
    const result = spawnSync(process.execPath, ["--import", "tsx", script, ...args], { encoding: "utf8" });
    assert.equal(result.status, expectedExit, result.stderr);
    return result;
  }
  const exported = run(0, "export", source, file);
  assert.deepEqual(JSON.parse(exported.stdout), { exported: 1, version: 1 });
  const payload = JSON.parse(readFileSync(file, "utf8"));
  const [row] = validateBackup(payload).applications;
  assert.equal(row.followUpDate, "2026-12-21");
  assert.equal(row.remote, true);
  assert.equal(row.stageEvents[0].stage, "applied");
  assert.ok(!JSON.stringify(payload).includes("private notes"));
  run(1, "preview", source, file);
  run(1, "import", source, file, "--confirm", "test");
  assert.match(run(1, "export", source, file).stderr, /already exists/);
  assert.deepEqual(readFileSync(source), original);
});
