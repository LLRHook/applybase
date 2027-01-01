export const JOB_STATUSES = [
  "applied",
  "screening",
  "technical",
  "onsite",
  "offer",
  "accepted",
  "rejected",
  "withdrawn",
  "archived",
] as const;
export type JobStatus = (typeof JOB_STATUSES)[number];

// Default resume variants used when the user hasn't customized the list.
// The actual list of available variants is stored in the settings table
// (key: resume_variants, value: JSON-encoded string[]) and is fully editable
// from the Settings page.
export const DEFAULT_RESUME_VARIANTS = [
  "backend",
  "fullstack",
  "lead",
  "ai-integration",
] as const;
// Resume variant is now an arbitrary user-defined string, no longer an enum.
export type ResumeVariant = string;

export const FOUND_VIA_SOURCES = [
  "linkedin",
  "indeed",
  "glassdoor",
  "wellfound",
  "hackernews",
  "company_site",
  "referral",
  "other",
] as const;
export type FoundViaSource = (typeof FOUND_VIA_SOURCES)[number];

export const SALARY_CURRENCIES = ["USD", "EUR", "GBP", "CAD", "AUD", "CHF"] as const;
export type SalaryCurrency = (typeof SALARY_CURRENCIES)[number];

export interface CreateJobInput {
  title: string;
  employer: string;
  jobUrl: string;
  location?: string;
  salary?: string;
  jobDescription?: string;
  remote?: boolean;
  resumeUsed?: ResumeVariant;
  foundVia?: FoundViaSource;
  salaryMin?: number;
  salaryMax?: number;
  salaryCurrency?: SalaryCurrency;
  companyNotes?: string;
}

export interface Job extends CreateJobInput {
  id: number;
  canonicalUrl?: string | null;
  status: JobStatus;
  interviewNotes?: string;
  talkingPoints?: string;
  questionsToAsk?: string;
  offerAmount?: number;
  offerEquity?: string;
  offerNotes?: string;
  negotiationNotes?: string;
  followUpDate?: string;
  followUpDone?: boolean;
  appliedAt?: string;
  createdAt: string;
  updatedAt: string;
}

export interface JobDetail extends Job {
  stageEvents: import("./stage-event.js").StageEvent[];
}

export type JobSortField =
  | "appliedAt"
  | "createdAt"
  | "updatedAt"
  | "employer"
  | "title"
  | "status"
  | "resumeUsed"
  | "foundVia";

export interface JobFilters {
  status?: JobStatus[];
  foundVia?: FoundViaSource[];
  resumeUsed?: ResumeVariant[];
  search?: string;
  fields?: "summary" | "full";
  offset?: number;
  limit?: number;
  sortBy?: JobSortField;
  sortDir?: "asc" | "desc";
}

export type BulkJobAction = "archive" | "delete" | "set_status";

export interface BulkJobActionInput {
  action: BulkJobAction;
  ids: number[];
  status?: JobStatus;
}

export interface BulkJobActionResult {
  action: BulkJobAction;
  affected: number;
}

export type DuplicateMatchType = "url" | "title_employer";

// Any status can transition to any other status (user corrects mistakes)
const ALL_STATUSES: JobStatus[] = [
  "applied", "screening", "technical", "onsite",
  "offer", "accepted", "rejected", "withdrawn", "archived",
];

export const STATUS_TRANSITIONS: Record<JobStatus, JobStatus[]> = Object.fromEntries(
  ALL_STATUSES.map((s) => [s, ALL_STATUSES.filter((t) => t !== s)]),
) as Record<JobStatus, JobStatus[]>;
