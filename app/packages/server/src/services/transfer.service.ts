import { z } from "zod";
import { asc } from "drizzle-orm";
import {
  buildJobNormalizedKey, createStageEventSchema, type JobStatus, normalizeJobUrl, updateJobSchema,
} from "@jobsearch/shared";
import type { DrizzleDB } from "../db/client.js";
import { jobs, stageEvents } from "../db/schema.js";
import { FOLLOW_UP_STATUSES } from "./job.service.js";

export class TransferError extends Error {}

// Keep the original timestamp representation so a round trip doesn't change
// the ordering of legacy SQLite timestamps and new ISO timestamps.
const timestamp = z.union([
  z.string().datetime({ offset: true }).refine((value) => Number.isFinite(Date.parse(value))),
  z.string().regex(/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/)
    .refine((value) => z.string().datetime().safeParse(value.replace(" ", "T") + "Z").success),
]);

const postingUrl = z.string().url().refine((value) => {
  if (value !== value.trim() || !URL.canParse(value)) return false;
  const url = new URL(value);
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) return false;
  // Reject common signed links rather than silently changing posting identity.
  const sensitive = /token|password|secret|signature|credential|api[_-]?key|^(auth|sig|key|session|code|jwt|pwd|pass)$/i;
  const fragment = new URLSearchParams(url.hash.slice(1).split("?").pop());
  return ![...url.searchParams.keys(), ...fragment.keys()].some((key) => sensitive.test(key));
});

const eventSchema = createStageEventSchema.omit({ notes: true }).required().extend({
  outcome: createStageEventSchema.shape.outcome.unwrap().nullable(),
  createdAt: timestamp,
}).strict();

// Explicit allowlists in both directions. No IDs, notes, settings or tracking data.
const applicationSchema = updateJobSchema.pick({
  title: true, employer: true, status: true, location: true, foundVia: true, followUpDate: true,
}).required().extend({
  jobUrl: postingUrl,
  remote: z.boolean().nullable(),
  followUpDone: z.boolean().nullable(),
  appliedAt: timestamp.nullable(),
  createdAt: timestamp,
  updatedAt: timestamp,
  stageEvents: z.array(eventSchema),
}).strict().refine((row) => Boolean(row.title.trim() && row.employer.trim()), "Blank title or employer");

const backupSchema = z.object({
  format: z.literal("applybase.applications"),
  version: z.literal(1),
  applications: z.array(applicationSchema),
}).strict();

type Backup = z.infer<typeof backupSchema>;
type Application = Backup["applications"][number];

export function validateBackup(value: unknown): Backup {
  const parsed = backupSchema.safeParse(value);
  if (!parsed.success) {
    // Avoid echoing arbitrary JSON or database values to the terminal.
    const issue = parsed.error.issues[0];
    throw new TransferError(`Invalid v1 backup at ${issue.path.join(".") || "root"} (${issue.code}).`);
  }
  return parsed.data;
}

export async function exportBackup(db: DrizzleDB): Promise<Backup> {
  // A single read snapshot for both tables, independent of list and CSV limits.
  const [rows, events] = await db.batch([
    db.select({
      id: jobs.id, title: jobs.title, employer: jobs.employer, jobUrl: jobs.jobUrl,
      status: jobs.status, location: jobs.location, remote: jobs.remote, foundVia: jobs.foundVia,
      followUpDate: jobs.followUpDate, followUpDone: jobs.followUpDone,
      appliedAt: jobs.appliedAt, createdAt: jobs.createdAt, updatedAt: jobs.updatedAt,
    }).from(jobs).orderBy(asc(jobs.id)),
    db.select({
      jobId: stageEvents.jobId, stage: stageEvents.stage, outcome: stageEvents.outcome,
      actor: stageEvents.actor, createdAt: stageEvents.createdAt,
    }).from(stageEvents).orderBy(asc(stageEvents.id)),
  ]);

  const history = new Map<number, typeof events>();
  for (const event of events) {
    const group = history.get(event.jobId) ?? [];
    group.push(event);
    history.set(event.jobId, group);
  }
  const applications = rows.map(({ id, ...row }) => ({
    ...row,
    stageEvents: (history.get(id) ?? []).map(({ jobId, ...event }) => event),
  }));
  return validateBackup({ format: "applybase.applications", version: 1, applications });
}

function identity(row: Pick<Application, "jobUrl" | "title" | "employer">) {
  return {
    canonicalUrl: normalizeJobUrl(row.jobUrl),
    normalizedKey: buildJobNormalizedKey(row.employer, row.title),
  };
}

async function review(db: Pick<DrizzleDB, "select">, backup: Backup) {
  // Recompute from the stored text so even rows missing backfilled keys match.
  const existing = await db.select({
    jobUrl: jobs.jobUrl, title: jobs.title, employer: jobs.employer,
  }).from(jobs);
  const urls = new Map<string, string>();
  const names = new Map<string, string>();
  for (const row of existing) {
    const { canonicalUrl, normalizedKey } = identity(row);
    urls.set(canonicalUrl, "database");
    names.set(normalizedKey, "database");
  }

  const conflicts: { row: number; by: string; with: string }[] = [];
  const statuses: Partial<Record<JobStatus, number>> = {};
  const now = new Date();
  const date = new Date(now.getTime() - now.getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
  const reminders = { date, overdue: 0, today: 0, upcoming: 0, completed: 0, inactive: 0 };
  let events = 0;
  for (const [index, row] of backup.applications.entries()) {
    const { canonicalUrl, normalizedKey } = identity(row);
    const number = index + 1;
    const urlMatch = urls.get(canonicalUrl);
    const nameMatch = names.get(normalizedKey);
    if (urlMatch) conflicts.push({ row: number, by: "url", with: urlMatch });
    else urls.set(canonicalUrl, `row ${number}`);
    if (nameMatch) conflicts.push({ row: number, by: "title_employer", with: nameMatch });
    else names.set(normalizedKey, `row ${number}`);
    statuses[row.status] = (statuses[row.status] ?? 0) + 1;
    if (row.followUpDate) {
      if (row.followUpDone) reminders.completed++;
      else if (!FOLLOW_UP_STATUSES.includes(row.status)) reminders.inactive++;
      else if (row.followUpDate < date) reminders.overdue++;
      else if (row.followUpDate === date) reminders.today++;
      else reminders.upcoming++;
    }
    events += row.stageEvents.length;
  }
  return {
    applications: backup.applications.length, events, reminders, statuses,
    conflicts, canImport: conflicts.length === 0 && backup.applications.length > 0,
  };
}

export function previewBackup(db: DrizzleDB, value: unknown) {
  return review(db, validateBackup(value));
}

export async function importBackup(db: DrizzleDB, value: unknown) {
  const backup = validateBackup(value);
  // libSQL takes the write lock before the duplicate check. Never rely on
  // a preview made before another writer added a matching application.
  return db.transaction(async (tx) => {
    const report = await review(tx, backup);
    if (!report.canImport) {
      throw new TransferError("Empty or duplicate batch. Run preview to review conflicts.");
    }
    for (const { stageEvents: history, ...job } of backup.applications) {
      const [{ id }] = await tx.insert(jobs).values({ ...job, ...identity(job) })
        .returning({ id: jobs.id });
      for (let i = 0; i < history.length; i += 100) {
        await tx.insert(stageEvents).values(
          history.slice(i, i + 100).map((event) => ({ ...event, jobId: id })),
        );
      }
    }
    return { imported: report.applications, events: report.events };
  });
}
