export const MAX_SHORTLIST_BYTES = 32 * 1024;

export type RoleDraft = {
  jobUrl: string;
  title: string;
  employer: string;
  workMode: "REMOTE" | "HYBRID" | "ON_SITE";
  location: string;
  postedPay: string;
  interviewTime: string;
  question: string;
};

const invalid = "Choose a Jobber shortlist with one to three roles.";
const keys = ["jobUrl", "title", "employer", "workMode", "location", "postedPay", "interviewTime", "question"];

function record(value: unknown, expected: string[]): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value) &&
    Object.keys(value).length === expected.length &&
    expected.every((key) => Object.prototype.hasOwnProperty.call(value, key));
}

function field(value: unknown, max: number, allowEmpty = false) {
  if (typeof value !== "string" || (!value && !allowEmpty) || value.length > max ||
      value !== value.trim() || /[\u0000-\u001f\u007f]/u.test(value)) throw new Error(invalid);
  return value;
}

function parseRole(value: unknown): RoleDraft {
  if (!record(value, keys)) throw new Error(invalid);
  const jobUrl = field(value.jobUrl, 2000);
  let url: URL;
  try { url = new URL(jobUrl); } catch { throw new Error(invalid); }
  if (!["https:", "http:"].includes(url.protocol) || jobUrl !== url.origin + url.pathname ||
      !/^\/jobs\/[a-zA-Z0-9_-]{1,128}$/.test(url.pathname)) throw new Error(invalid);
  const { workMode } = value;
  if (workMode !== "REMOTE" && workMode !== "HYBRID" && workMode !== "ON_SITE") throw new Error(invalid);

  return {
    jobUrl, workMode, title: field(value.title, 300), employer: field(value.employer, 300),
    location: field(value.location, 500, true), postedPay: field(value.postedPay, 160),
    interviewTime: field(value.interviewTime, 160), question: field(value.question, 300),
  };
}

// Files are private drafts. Never open their URLs, run the scraper, or send
// them to the API. Only a reviewed form can create a tracker entry.
export function parseShortlist(text: string): RoleDraft[] {
  if (new TextEncoder().encode(text).length > MAX_SHORTLIST_BYTES) throw new Error(invalid);
  let doc: unknown;
  try { doc = JSON.parse(text); } catch { throw new Error(invalid); }
  if (!record(doc, ["format", "version", "roles"]) ||
      doc.format !== "jobber.shortlist" || doc.version !== 1 ||
      !Array.isArray(doc.roles) || doc.roles.length < 1 || doc.roles.length > 3) throw new Error(invalid);
  const roles = doc.roles.map(parseRole);
  if (new Set(roles.map((role) => role.jobUrl)).size !== roles.length) throw new Error(invalid);
  return roles;
}

export function draftFields(role: RoleDraft) {
  const label = { REMOTE: "Remote", HYBRID: "Hybrid", ON_SITE: "On site" }[role.workMode];
  return {
    title: role.title, employer: role.employer, jobUrl: role.jobUrl, foundVia: "other",
    remote: role.workMode === "REMOTE",
    location: [label, role.location].filter(Boolean).join(" · "),
  };
}
