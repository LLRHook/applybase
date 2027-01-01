import { after, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { createClient } from "@libsql/client";
import { configureSqlitePragmas, createDbFromClient } from "../src/db/client.js";
import { readMigrationFiles } from "drizzle-orm/migrator";
import { bulkJobsSchema, jobFiltersSchema, normalizeJobUrl, buildJobNormalizedKey } from "@jobsearch/shared";
import { runMigrations } from "../src/db/migrate.js";
import * as schema from "../src/db/schema.js";
import type { Request, Response } from "express";
import { jobsRoutes } from "../src/routes/jobs.routes.js";
import { JobService } from "../src/services/job.service.js";
import { AnalyticsService } from "../src/services/analytics.service.js";

// libSQL opens a new connection after a transaction. Hold the shared memory
// database open for the suite without reading application config or files.
const url = "file::memory:?cache=shared";
const anchor = createClient({ url });
const client = createClient({ url });
const db = createDbFromClient(client);
const service = new JobService(db);
const analytics = new AnalyticsService(db);
const posting = {
  title: "Platform Engineer", employer: "Example Studio",
  jobUrl: "https://www.example.test/jobs/?gh_jid=42&utm_medium=email#apply",
};

before(async () => {
  await configureSqlitePragmas(client, true);
  // Reconstruct the last released schema, including its migration cursor.
  const migrationsFolder = fileURLToPath(new URL("../drizzle", import.meta.url));
  const legacy = readMigrationFiles({ migrationsFolder }).slice(0, 4);
  await client.migrate(legacy.flatMap((migration) => migration.sql));
  await client.execute("CREATE TABLE __drizzle_migrations (id INTEGER PRIMARY KEY, hash text NOT NULL, created_at numeric)");
  await client.execute({
    sql: "INSERT INTO __drizzle_migrations (hash, created_at) VALUES (?, ?)",
    args: [legacy[3].hash, legacy[3].folderMillis],
  });
  await client.execute(`WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<251)
    INSERT INTO jobs (title, employer, job_url)
    SELECT 'Role ' || i, 'Studio', 'https://example.test/' || i || '?utm_medium=email' FROM n`);
  assert.deepEqual(await runMigrations(client), { backfilled: 251 });
  assert.equal((await service.checkDuplicate({ jobUrl: "https://example.test/251" }))?.title, "Role 251");
  assert.equal((await service.checkDuplicate({ employer: "studio", title: " ROLE 1 " }))?.id, 1);
  assert.deepEqual(await runMigrations(client), { backfilled: 0 });
});

beforeEach(async () => {
  await client.executeMultiple("DELETE FROM tracer_links; DELETE FROM stage_events; DELETE FROM jobs;");
});
after(() => { client.close(); anchor.close(); });

test("URL keys ignore tracking but retain paths, job IDs and hash routes", () => {
  assert.equal(normalizeJobUrl(posting.jobUrl), "https://example.test/jobs?gh_jid=42");
  assert.equal(normalizeJobUrl("https://EXAMPLE.test:443/jobs/?z=1&gh_src=x&a=2"), "https://example.test/jobs?a=2&z=1");
  for (const param of ["gh_jid", "jk", "jobId", "id"]) {
    assert.notEqual(normalizeJobUrl("https://example.test/?" + param + "=1"),
      normalizeJobUrl("https://example.test/?" + param + "=2"));
  }
  assert.notEqual(normalizeJobUrl("https://example.test/#/jobs/1"), normalizeJobUrl("https://example.test/#/jobs/2"));
  assert.notEqual(buildJobNormalizedKey("a::b", "c"), buildJobNormalizedKey("a", "b::c"));
});

test("URL matches take priority, name matches are advisory and partial edits refresh both keys", async () => {
  const first = await service.create(posting);
  const second = await service.create({ ...posting, jobUrl: "https://example.test/other" });
  const byUrl = await service.checkDuplicate({ ...posting, jobUrl: "https://example.test/jobs?gh_jid=42" });
  assert.equal(byUrl?.id, first.id);
  assert.equal(byUrl?.matchType, "url");
  assert.equal(byUrl?.jobUrl, posting.jobUrl);
  const byName = await service.checkDuplicate({ title: " PLATFORM   engineer ", employer: "example STUDIO" });
  assert.equal(byName?.id, second.id);
  assert.equal(byName?.matchType, "title_employer");
  await service.update(first.id, { employer: "Another", jobUrl: "https://example.test/new" });
  await service.update(first.id, { title: "QA" });
  assert.equal(await service.checkDuplicate({ jobUrl: posting.jobUrl }), null);
  assert.equal(await service.checkDuplicate({ employer: "another", title: posting.title }), null);
  assert.equal((await service.checkDuplicate({ employer: "another", title: "qa" }))?.id, first.id);
  assert.equal((await service.checkDuplicate({ jobUrl: "https://example.test/new/" }))?.id, first.id);
});

test("sort across page boundaries with stable ties, combined filters and opt-in summaries", async () => {
  const ids = [];
  for (const title of ["Zulu", "alpha", "ALPHA", "Bravo"]) {
    const row = await service.create({ ...posting, title, companyNotes: "detail", foundVia: "other" });
    ids.push(row.id);
  }
  await service.create({ ...posting, title: "Absent" });
  const filters = jobFiltersSchema.parse({ sortBy: "title", sortDir: "asc", fields: "summary",
    status: "applied,technical", foundVia: "other", search: "studio", limit: "2" });
  const first = await service.list(filters);
  const second = await service.list({ ...filters, offset: 2 });
  assert.equal(first.total, 4);
  assert.deepEqual([...first.jobs, ...second.jobs].map((row) => row.id), [ids[1], ids[2], ids[3], ids[0]]);
  assert.ok(!("companyNotes" in first.jobs[0]));
  assert.ok("companyNotes" in (await service.list({})).jobs[0]);
  assert.equal((await service.list({ ...filters, sortDir: "desc" })).jobs[0].title, "Zulu");
  assert.equal(jobFiltersSchema.safeParse({ sortBy: "unknown" }).success, false);
});

test("bulk actions validate size and status, deduplicate IDs and record only real transitions", async () => {
  for (const ids of [[], [0], [1.5], Array(501).fill(1)]) {
    assert.equal(bulkJobsSchema.safeParse({ action: "archive", ids }).success, false);
  }
  assert.equal(bulkJobsSchema.safeParse({ action: "set_status", ids: [1] }).success, false);
  const a = await service.create(posting);
  const b = await service.create(posting);
  const ids = [a.id, a.id, b.id];
  await service.update(a.id, { status: "archived" });
  assert.equal((await service.bulkAction({ action: "archive", ids })).affected, 1);
  assert.equal((await service.bulkAction({ action: "archive", ids })).affected, 0);
  assert.equal((await service.getById(a.id)).stageEvents.length, 2);
  assert.equal((await service.getById(b.id)).stageEvents.length, 2);
  assert.equal((await service.bulkAction({ action: "set_status", status: "technical", ids })).affected, 2);
  assert.equal((await service.bulkAction({ action: "delete", ids })).affected, 2);
  assert.equal((await service.list({})).total, 0);
  assert.equal((await db.select().from(schema.stageEvents)).length, 0);
});

test("missing IDs, linked rows and failed writes leave the whole selection intact", async () => {
  const a = await service.create(posting);
  const b = await service.create(posting);
  const ids = [a.id, b.id];
  await assert.rejects(service.bulkAction({ action: "delete", ids: [a.id, b.id + 100] }), /not found/);
  await db.insert(schema.tracerLinks).values({ token: "fixture", jobId: b.id, originalUrl: posting.jobUrl });
  await assert.rejects(service.bulkAction({ action: "delete", ids }), /linked trackers/);
  await client.execute("CREATE TRIGGER fail_update BEFORE UPDATE ON jobs BEGIN SELECT RAISE(ABORT, 'fixture'); END");
  try {
    await assert.rejects(service.bulkAction({ action: "archive", ids }), /update/i);
  } finally {
    await client.execute("DROP TRIGGER fail_update");
  }
  for (const id of ids) {
    const job = await service.getById(id);
    assert.equal(job.status, "applied");
    assert.equal(job.stageEvents.length, 1);
  }
});

test("dashboard and due list agree for null flags, empty dates, completed, future and inactive jobs", async () => {
  assert.equal((await analytics.getDashboard()).totalApplied, 0);
  assert.deepEqual(await analytics.getVelocity(), []);
  for (const [status, date, done] of [
    ["technical", "2001-01-02", false], ["applied", "2001-01-01", null],
    ["screening", "2001-01-01", true], ["onsite", "2999-01-01", false],
    ["offer", "2001-01-01", false], ["applied", "", false], ["applied", null, null],
  ] as const) {
    await db.insert(schema.jobs).values({ ...posting, status, followUpDate: date, followUpDone: done });
  }
  assert.deepEqual((await service.getFollowUps()).map((j) => j.followUpDate), ["2001-01-01", "2001-01-02"]);
  const metrics = await analytics.getDashboard();
  assert.equal(metrics.followUpsDue, 2);
  assert.equal(metrics.activeInterviews, 2);
  assert.equal(metrics.offers, 1);
  assert.equal(metrics.avgResponseTimeMs, 0);
});

test("analytics count distinct stages, earliest responses and bounded activity", async () => {
  const createdAt = "2020-01-01T00:00:00.000Z";
  const [a, b] = await db.insert(schema.jobs).values([
    { ...posting, createdAt, status: "technical", foundVia: "other" },
    { ...posting, createdAt, status: "rejected", foundVia: "other" },
  ]).returning();
  await db.insert(schema.stageEvents).values([
    { jobId: a.id, stage: "technical", createdAt: "2020-01-05T00:00:00Z" },
    { jobId: a.id, stage: "screening", createdAt: "2020-01-03T00:00:00Z" },
    { jobId: a.id, stage: "screening", createdAt: "2020-01-04T00:00:00Z" },
    { jobId: b.id, stage: "rejected", createdAt: "2019-01-01T00:00:00Z" },
  ]);
  assert.equal((await analytics.getDashboard()).avgResponseTimeMs, 86400000);
  assert.deepEqual(await analytics.getFunnel(), { applied: 2, screening: 1, technical: 1, onsite: 0, offer: 0, accepted: 0 });
  assert.deepEqual(await analytics.getSourceStats(), [{ source: "other", applied: 2, responseCount: 1, responseRate: 50 }]);
  assert.deepEqual(await analytics.getResumeEffectiveness(), [{ resume: "unspecified", applied: 2, responses: 1, responseRate: 50 }]);
  assert.deepEqual(await analytics.getHeatmap(), [{ date: "2020-01-01", count: 2 }]);
  const activity = await analytics.getRecentActivity(1);
  assert.equal(activity.length, 1);
  assert.equal(activity[0].detail, "Status → technical");
});

test("jobs router validates and applies a batch in-process without opening a socket", async () => {
  const router = jobsRoutes(db);
  const request = (method: string, url: string, body: unknown, query = {}) =>
    new Promise<{ status: number; data: any; meta?: { total: number } }>((resolve, reject) => {
      let status = 200;
      const res = {
        status(code: number) { status = code; return this; },
        json(payload: any) { resolve({ status, ...payload }); },
      } as Response;
      router({ method, url, body, query, headers: {} } as Request, res, (err) => reject(err ?? new Error("Unmatched route")));
    });
  assert.equal((await request("POST", "/bulk", { action: "delete", ids: [] })).status, 400);
  const { data: job } = await request("POST", "/", posting);
  const match = await request("POST", "/check-duplicate", { jobUrl: "https://example.test/jobs?gh_jid=42" });
  assert.equal(match.data.id, job.id);
  assert.equal(match.data.matchType, "url");
  const archived = await request("POST", "/bulk", { action: "archive", ids: [job.id] });
  assert.equal(archived.data.affected, 1);
  const result = await request("GET", "/", {}, { status: "archived", fields: "summary", sortBy: "title" });
  assert.equal(result.meta?.total, 1);
  assert.equal(result.data[0].id, job.id);
  assert.equal(result.data[0].companyNotes, undefined);
});

test("exact URLs win over newer canonical variants and the 500-row batch limit works", async () => {
  const first = await service.create(posting);
  await service.create({ ...posting, jobUrl: "https://example.test/jobs?gh_jid=42" });
  assert.equal((await service.checkDuplicate(posting))?.id, first.id);
  await client.execute(`WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<498)
    INSERT INTO jobs (title, employer, job_url)
    SELECT 'Batch ' || i, 'Studio', 'https://example.test/batch/' || i FROM n`);
  const ids = (await service.list({ limit: 500, fields: "summary" })).jobs.map((j) => j.id);
  assert.equal(ids.length, 500);
  assert.equal((await service.bulkAction({ action: "archive", ids })).affected, 500);
  const [{ n }] = (await client.execute("SELECT count(*) AS n FROM stage_events WHERE stage='archived'")).rows;
  assert.equal(n, 500);
});

test("inbox follows the supplied calendar day and refuses stale actions", async () => {
  const today = "2028-02-28";
  const ids: number[] = [];
  for (let n = 0; n < 15; n++) {
    const job = await service.create({ ...posting, title: "Job " + n });
    await service.update(job.id, { followUpDate: n < 6 ? "2027-12-31" : n < 14 ? today : "2028-02-29" });
    ids.push(job.id);
  }
  const rows = await service.getFollowUps(today, true);
  assert.deepEqual(rows.map((r) => r.id), ids.slice(0, 14));
  assert.ok(!("companyNotes" in rows[0]));
  assert.equal((await analytics.getDashboard(today)).followUpsDue, 14);
  const snooze = { action: "snooze", today, expectedDate: "2027-12-31" } as const;
  await service.resolveFollowUp(ids[0], snooze);
  await assert.rejects(service.resolveFollowUp(ids[0], { ...snooze, action: "clear" }), /changed/);
  assert.equal((await service.getById(ids[0])).followUpDate, "2028-02-29");
  await service.resolveFollowUp(ids[13], { action: "clear", today, expectedDate: today });
  assert.equal((await service.getById(ids[13])).followUpDone, true);
  assert.equal((await service.getFollowUps(today)).length, 12);
  assert.equal((await analytics.getDashboard(today)).followUpsDue, 12);
  assert.equal((await service.getFollowUps("2028-02-29")).length, 14);
  await service.update(ids[1], { status: "archived" });
  await assert.rejects(service.resolveFollowUp(ids[1], snooze), /changed/);
  assert.equal((await service.getById(ids[0])).stageEvents.length, 1);
});
