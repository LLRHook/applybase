import { desc, eq, ne, and, min, sql, count, asc } from "drizzle-orm";
import { dueFollowUps } from "./job.service.js";
import type { DrizzleDB } from "../db/client.js";
import { jobs, stageEvents } from "../db/schema.js";
import type { DashboardMetrics, FunnelData, ResumeEffectiveness, SourceStats, VelocityData, ActivityItem, HeatmapDay } from "@jobsearch/shared";

function startOfWeek(): string {
  const d = new Date();
  d.setDate(d.getDate() - d.getDay());
  d.setHours(0, 0, 0, 0);
  return d.toISOString();
}

function isoWeek(dateStr: string): string {
  const d = new Date(dateStr);
  d.setDate(d.getDate() - d.getDay());
  return d.toISOString().split("T")[0];
}

export class AnalyticsService {
  constructor(private db: DrizzleDB) {}

  async getDashboard(today = new Date().toISOString().slice(0, 10)): Promise<DashboardMetrics> {
    const [stats] = await this.db.select({
      totalApplied: count(),
      appliedThisWeek: sql<number>`count(*) filter (where ${jobs.createdAt} >= ${startOfWeek()})`,
      progressed: sql<number>`count(*) filter (where ${jobs.status} != 'applied')`,
      activeInterviews: sql<number>`count(*) filter (where ${jobs.status} in ('technical', 'onsite'))`,
      offers: sql<number>`count(*) filter (where ${jobs.status} = 'offer')`,
      followUpsDue: sql<number>`count(*) filter (where ${dueFollowUps(today)})`,
    }).from(jobs);

    // Keep JS timestamp parsing for both legacy SQLite and ISO timestamps.
    const firstResponses = await this.db.select({
      createdAt: jobs.createdAt, respondedAt: min(stageEvents.createdAt),
    }).from(jobs).innerJoin(stageEvents, eq(stageEvents.jobId, jobs.id))
      .where(and(ne(jobs.status, "applied"), ne(stageEvents.stage, "applied")))
      .groupBy(jobs.id);
    const totalMs = firstResponses.reduce((sum, row) =>
      sum + Math.max(0, Date.parse(row.respondedAt!) - Date.parse(row.createdAt)), 0);
    const { progressed, ...metrics } = stats;
    return {
      ...metrics,
      responseRate: stats.totalApplied ? Math.round((progressed / stats.totalApplied) * 100) : 0,
      avgResponseTimeMs: firstResponses.length ? Math.round(totalMs / firstResponses.length) : 0,
    };
  }

  async getFunnel(): Promise<FunnelData> {
    // UNION deduplicates repeat visits and a matching current status.
    const rows = await this.db.all<{ stage: string; total: number }>(sql`
      SELECT stage, count(*) AS total FROM (
        SELECT stage, job_id FROM stage_events
        UNION SELECT status, id FROM jobs
      ) GROUP BY stage
    `);
    const counts = new Map(rows.map(({ stage, total }) => [stage, total]));
    const [{ applied }] = await this.db.select({ applied: count() }).from(jobs);
    return {
      applied,
      screening: counts.get("screening") ?? 0,
      technical: counts.get("technical") ?? 0,
      onsite: counts.get("onsite") ?? 0,
      offer: counts.get("offer") ?? 0,
      accepted: counts.get("accepted") ?? 0,
    };
  }

  private async groupApplications(column: typeof jobs.resumeUsed | typeof jobs.foundVia) {
    const label = sql<string>`coalesce(nullif(${column}, ''), 'unspecified')`;
    const rows = await this.db.select({
      label,
      applied: count(),
      responses: sql<number>`count(*) filter (where ${jobs.status} not in ('applied', 'rejected', 'withdrawn'))`,
    }).from(jobs).groupBy(label).orderBy(asc(min(jobs.id)));
    return rows.map((row) => ({
      ...row, responseRate: Math.round((row.responses / row.applied) * 100),
    }));
  }

  async getResumeEffectiveness(): Promise<ResumeEffectiveness[]> {
    const groups = await this.groupApplications(jobs.resumeUsed);
    return groups.map(({ label, ...stats }) => ({ resume: label, ...stats }));
  }

  async getSourceStats(): Promise<SourceStats[]> {
    const groups = await this.groupApplications(jobs.foundVia);
    return groups.map(({ label, responses, ...stats }) => ({ source: label, responseCount: responses, ...stats }));
  }

  async getVelocity(): Promise<VelocityData[]> {
    const allJobs = await this.db.select({ createdAt: jobs.createdAt, status: jobs.status }).from(jobs);
    if (allJobs.length === 0) return [];

    // Find the earliest application date
    const earliest = allJobs
      .map((j) => j.createdAt)
      .sort()[0];
    const firstWeek = isoWeek(earliest);
    const currentWeek = isoWeek(new Date().toISOString());

    // Generate weeks from first application to now
    const weeks = new Map<string, { applied: number; responses: number }>();
    let cursor = new Date(firstWeek);
    const end = new Date(currentWeek);
    while (cursor <= end) {
      weeks.set(cursor.toISOString().split("T")[0], { applied: 0, responses: 0 });
      cursor.setDate(cursor.getDate() + 7);
    }

    for (const job of allJobs) {
      const week = isoWeek(job.createdAt);
      if (weeks.has(week)) {
        weeks.get(week)!.applied++;
        if (job.status !== "applied") weeks.get(week)!.responses++;
      }
    }

    return Array.from(weeks.entries())
      .map(([week, data]) => ({ week, ...data }))
      .sort((a, b) => a.week.localeCompare(b.week));
  }

  async getRecentActivity(limit = 20): Promise<ActivityItem[]> {
    const events = await this.db.select({
      id: stageEvents.id, jobId: stageEvents.jobId, stage: stageEvents.stage,
      timestamp: stageEvents.createdAt, title: jobs.title, employer: jobs.employer,
    }).from(stageEvents).innerJoin(jobs, eq(jobs.id, stageEvents.jobId))
      .orderBy(desc(stageEvents.createdAt), desc(stageEvents.id)).limit(limit);

    return events.map(({ stage, ...event }) => ({
      ...event,
      type: stage === "applied" ? "applied" : "status_change",
      detail: stage === "applied" ? "Application submitted" : `Status → ${stage}`,
    }));
  }

  async getHeatmap(): Promise<HeatmapDay[]> {
    const date = sql<string>`substr(coalesce(nullif(${jobs.appliedAt}, ''), ${jobs.createdAt}), 1, 10)`;
    return this.db.select({ date, count: count() }).from(jobs).groupBy(date).orderBy(asc(date));
  }
}
