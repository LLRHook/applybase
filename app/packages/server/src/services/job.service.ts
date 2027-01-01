import { eq, and, like, or, desc, asc, inArray, lte, sql, isNull, gt, getTableColumns } from "drizzle-orm";
import { jobs, stageEvents, tracerLinks } from "../db/schema.js";
import type { DrizzleDB } from "../db/client.js";
import type { JobStatus, JobFilters, CreateJobInput, BulkJobActionInput, BulkJobActionResult, FollowUpAction } from "@jobsearch/shared";
import { STATUS_TRANSITIONS, buildJobNormalizedKey, normalizeJobUrl } from "@jobsearch/shared";
import { AppError } from "../middleware/error-handler.js";

const summaryColumns = {
  id: jobs.id, title: jobs.title, employer: jobs.employer, jobUrl: jobs.jobUrl,
  status: jobs.status, resumeUsed: jobs.resumeUsed, foundVia: jobs.foundVia,
  appliedAt: jobs.appliedAt, updatedAt: jobs.updatedAt,
};

export const FOLLOW_UP_STATUSES = ["applied", "screening", "technical", "onsite"];

export function dueFollowUps(today: string) {
  return and(
    inArray(jobs.status, FOLLOW_UP_STATUSES),
    or(eq(jobs.followUpDone, false), isNull(jobs.followUpDone)),
    gt(jobs.followUpDate, ""),
    lte(jobs.followUpDate, today),
  );
}

function validateTransition(from: string, to: JobStatus) {
  if (from !== to && !STATUS_TRANSITIONS[from as JobStatus]?.includes(to)) {
    throw new AppError(400, `Cannot transition from '${from}' to '${to}'`, "INVALID_TRANSITION");
  }
}

export class JobService {
  constructor(private db: DrizzleDB) {}

  async create(input: CreateJobInput) {
    const now = new Date().toISOString();
    return this.db.transaction(async (tx) => {
      const [inserted] = await tx.insert(jobs).values({
        ...input,
        canonicalUrl: normalizeJobUrl(input.jobUrl),
        normalizedKey: buildJobNormalizedKey(input.employer, input.title),
        status: "applied",
        appliedAt: now,
      }).returning();
      await tx.insert(stageEvents).values({
        jobId: inserted.id, stage: "applied", outcome: "pending", actor: "user",
      });
      return inserted;
    });
  }

  async list(filters: JobFilters) {
    const conditions = [];

    if (filters.status?.length) {
      conditions.push(inArray(jobs.status, filters.status));
    }
    if (filters.foundVia?.length) {
      conditions.push(inArray(jobs.foundVia, filters.foundVia));
    }
    if (filters.resumeUsed?.length) {
      conditions.push(inArray(jobs.resumeUsed, filters.resumeUsed));
    }
    if (filters.search) {
      const term = `%${filters.search}%`;
      conditions.push(or(like(jobs.title, term), like(jobs.employer, term)));
    }

    const where = conditions.length > 0 ? and(...conditions) : undefined;

    const key = filters.sortBy ?? "createdAt";
    const sortColumn = ["title", "employer", "status", "resumeUsed", "foundVia"].includes(key)
      ? sql`${jobs[key]} collate nocase`
      : jobs[key];
    const orderFn = filters.sortDir === "asc" ? asc : desc;

    const [rows, countResult] = await Promise.all([
      this.db
        .select(filters.fields === "summary" ? summaryColumns : getTableColumns(jobs))
        .from(jobs)
        .where(where)
        .orderBy(orderFn(sortColumn), orderFn(jobs.id))
        .limit(filters.limit ?? 20)
        .offset(filters.offset ?? 0),
      this.db
        .select({ count: sql<number>`count(*)` })
        .from(jobs)
        .where(where),
    ]);

    return { jobs: rows, total: countResult[0]?.count ?? 0 };
  }

  async getById(id: number) {
    const [job] = await this.db.select().from(jobs).where(eq(jobs.id, id));
    if (!job) throw new AppError(404, "Job not found");

    const events = await this.db
      .select()
      .from(stageEvents)
      .where(eq(stageEvents.jobId, id))
      .orderBy(desc(stageEvents.createdAt));

    return { ...job, stageEvents: events };
  }

  async update(id: number, data: Record<string, unknown>) {
    return this.db.transaction(async (tx) => {
      const [job] = await tx.select({
        status: jobs.status, title: jobs.title, employer: jobs.employer,
      }).from(jobs).where(eq(jobs.id, id));
      if (!job) throw new AppError(404, "Job not found");

      const { status, ...rest } = data;
      if (status && status !== job.status) {
        validateTransition(job.status, status as JobStatus);
        await tx.insert(stageEvents).values({
          jobId: id, stage: status as string, outcome: "pending", actor: "user",
        });
      }
      if (typeof data.jobUrl === "string") rest.canonicalUrl = normalizeJobUrl(data.jobUrl);
      if (data.title !== undefined || data.employer !== undefined) {
        rest.normalizedKey = buildJobNormalizedKey(
          String(data.employer ?? job.employer), String(data.title ?? job.title),
        );
      }
      const [updated] = await tx.update(jobs).set({
        ...rest,
        ...(status ? { status: status as string } : {}),
        updatedAt: new Date().toISOString(),
      }).where(eq(jobs.id, id)).returning();
      return updated;
    });
  }

  async delete(id: number) {
    await this.bulkAction({ action: "delete", ids: [id] });
  }

  async bulkAction(input: BulkJobActionInput): Promise<BulkJobActionResult> {
    const ids = [...new Set(input.ids)];
    const { action } = input;
    return this.db.transaction(async (tx) => {
      const selected = await tx.select({ id: jobs.id, status: jobs.status })
        .from(jobs).where(inArray(jobs.id, ids));
      if (selected.length !== ids.length) throw new AppError(404, "Job not found");

      if (action === "delete") {
        const [linked] = await tx.select({ id: tracerLinks.id }).from(tracerLinks)
          .where(inArray(tracerLinks.jobId, ids)).limit(1);
        if (linked) throw new AppError(409, "Archive applications with linked trackers instead.");
        await tx.delete(stageEvents).where(inArray(stageEvents.jobId, ids));
        await tx.delete(jobs).where(inArray(jobs.id, ids));
        return { action, affected: ids.length };
      }

      const status = action === "archive" ? "archived" : input.status;
      if (!status) throw new AppError(400, "Missing status");
      for (const job of selected) validateTransition(job.status, status);
      const changed = selected.filter((job) => job.status !== status).map((job) => job.id);
      if (changed.length) {
        await tx.run(sql`
          INSERT INTO stage_events (job_id, stage, outcome, actor)
          SELECT id, ${status}, 'pending', 'user' FROM jobs WHERE ${inArray(jobs.id, changed)}
        `);
        await tx.update(jobs).set({ status, updatedAt: new Date().toISOString() })
          .where(inArray(jobs.id, changed));
      }
      return { action, affected: changed.length };
    });
  }

  /**
   * Return a map of resume variant → count of jobs using it, so the
   * Settings page can warn the user before removing a variant that's
   * still referenced by existing applications. NULL/empty values are
   * excluded since they're not selectable in the dropdown anyway.
   */
  async getResumeCounts(): Promise<Record<string, number>> {
    const rows = await this.db
      .select({ resume: jobs.resumeUsed, count: sql<number>`count(*)` })
      .from(jobs)
      .groupBy(jobs.resumeUsed);
    const out: Record<string, number> = {};
    for (const r of rows) {
      if (r.resume && r.resume.length > 0) out[r.resume] = Number(r.count);
    }
    return out;
  }

  /**
   * Cascade-rename a resume variant across every job that uses it.
   * Used by Settings when the user edits a variant's label so existing
   * applications stay tagged with the new name instead of being orphaned.
   */
  async renameResumeVariant(from: string, to: string): Promise<{ updated: number }> {
    if (from === to) return { updated: 0 };
    const result = await this.db
      .update(jobs)
      .set({ resumeUsed: to, updatedAt: new Date().toISOString() })
      .where(eq(jobs.resumeUsed, from));
    return { updated: result.rowsAffected ?? 0 };
  }

  async getFollowUps(today = new Date().toISOString().slice(0, 10), summary = false) {
    const columns = {
      id: jobs.id, title: jobs.title, employer: jobs.employer, status: jobs.status,
      followUpDate: jobs.followUpDate,
    };
    return this.db.select(summary ? columns : getTableColumns(jobs))
      .from(jobs).where(dueFollowUps(today))
      .orderBy(asc(jobs.followUpDate), asc(jobs.id));
  }

  async resolveFollowUp(id: number, { expectedDate, today, action }: FollowUpAction) {
    // Use the browser's calendar day even when the server runs in another time zone.
    const tomorrow = new Date(today);
    tomorrow.setUTCDate(tomorrow.getUTCDate() + 1);
    const change = action === "clear"
      ? { followUpDone: true }
      : { followUpDate: tomorrow.toISOString().slice(0, 10), followUpDone: false };

    const result = await this.db.update(jobs)
      .set({ ...change, updatedAt: new Date().toISOString() })
      .where(and(eq(jobs.id, id), eq(jobs.followUpDate, expectedDate), dueFollowUps(today)));
    if (!result.rowsAffected) {
      throw new AppError(409, "This reminder changed. Check the refreshed inbox.");
    }
  }

  async markFollowedUp(id: number) {
    await this.db
      .update(jobs)
      .set({ followUpDone: true, updatedAt: new Date().toISOString() })
      .where(eq(jobs.id, id));
  }

  async checkDuplicate(input: { jobUrl?: string; title?: string; employer?: string }) {
    if (input.jobUrl?.trim()) {
      const [exact] = await this.db.select().from(jobs)
        .where(eq(jobs.jobUrl, input.jobUrl)).orderBy(desc(jobs.id)).limit(1);
      if (exact) return { ...exact, matchType: "url" as const };

      const [byUrl] = await this.db.select().from(jobs)
        .where(eq(jobs.canonicalUrl, normalizeJobUrl(input.jobUrl)))
        .orderBy(desc(jobs.id)).limit(1);
      if (byUrl) return { ...byUrl, matchType: "url" as const };
    }
    if (input.title?.trim() && input.employer?.trim()) {
      const [byName] = await this.db.select().from(jobs)
        .where(eq(jobs.normalizedKey, buildJobNormalizedKey(input.employer, input.title)))
        .orderBy(desc(jobs.id)).limit(1);
      if (byName) return { ...byName, matchType: "title_employer" as const };
    }
    return null;
  }
}
