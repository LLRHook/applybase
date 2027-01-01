import { useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "react-router-dom";
import { jobsApi } from "../api/jobs.api.ts";
import { apiFetch } from "../api/client.ts";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import { CompanyLogo } from "../components/ui/CompanyLogo.tsx";
import { FOUND_VIA_SOURCES, SOURCE_LABELS, SALARY_CURRENCIES } from "@jobsearch/shared";
import { parseResumeVariants, formatResumeLabel } from "../lib/resume-variants.ts";
import { Shortlist } from "../components/Shortlist.tsx";
import { draftFields, type RoleDraft } from "../lib/shortlist.ts";

const emptyForm = {
  title: "",
  employer: "",
  jobUrl: "",
  location: "",
  remote: false,
  resumeUsed: "",
  foundVia: "",
  salaryMin: "",
  salaryMax: "",
  salaryCurrency: "USD",
  companyNotes: "",
};

const SOURCE_OPTIONS = [
  { value: "", label: "Where did you find this?" },
  ...FOUND_VIA_SOURCES.map((s) => ({ value: s, label: SOURCE_LABELS[s] })),
];

export function AddApplication() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [url, setUrl] = useState("");

  const { data: settings } = useQuery({
    queryKey: ["settings"],
    queryFn: () => apiFetch<Record<string, string>>("/settings"),
  });
  const resumeVariants = parseResumeVariants(settings);
  const RESUME_OPTIONS = [
    { value: "", label: "Select resume..." },
    ...resumeVariants.map((v) => ({ value: v, label: formatResumeLabel(v) })),
  ];
  const [form, setForm] = useState(emptyForm);
  const [draft, setDraft] = useState<RoleDraft | null>(null);
  const [applied, setApplied] = useState(false);
  const titleInput = useRef<HTMLInputElement>(null);

  const scrapeMutation = useMutation({
    mutationFn: (u: string) => jobsApi.scrapeUrl(u),
    onSuccess: (data) => {
      setForm((prev) => ({
        ...prev,
        jobUrl: url,
        title: data.title || prev.title,
        employer: data.employer || prev.employer,
        location: data.location || prev.location,
      }));
      toast.success("Auto-filled from URL");
    },
    onError: () => {
      toast.error("Failed to scrape URL. Fill in the details manually.");
    },
  });

  const createMutation = useMutation({
    mutationFn: (data: any) => jobsApi.create(data),
    onSuccess: (job) => {
      toast.success("Application added successfully");
      queryClient.invalidateQueries({ queryKey: ["jobs"] });
      queryClient.invalidateQueries({ queryKey: ["analytics"] });
      navigate(`/applications/${job.id}`);
    },
    onError: () => {
      toast.error("Failed to add application");
    },
  });

  const handleScrape = () => {
    if (!url) return;
    scrapeMutation.mutate(url);
  };

  const duplicateCheck = useMutation({ mutationFn: jobsApi.checkDuplicate });
  const checked = duplicateCheck.variables;
  const samePosting = checked && checked.jobUrl === form.jobUrl &&
    checked.employer === form.employer && checked.title === form.title;
  const duplicate = samePosting && duplicateCheck.data;
  const checkFailed = samePosting && duplicateCheck.isError;
  const busy = createMutation.isPending || duplicateCheck.isPending;

  function chooseRole(role: RoleDraft | null) {
    if (busy || scrapeMutation.isPending) return;
    const initial = draft ? { ...emptyForm, ...draftFields(draft) } : emptyForm;
    const edited = (Object.keys(initial) as Array<keyof typeof initial>).some((key) => initial[key] !== form[key]);
    if ((edited || url || applied) && !window.confirm("Replace your unsaved form?")) return;
    duplicateCheck.reset();
    scrapeMutation.reset();
    setApplied(false);
    setUrl("");
    setDraft(role);
    setForm(role ? { ...emptyForm, ...draftFields(role) } : emptyForm);
    titleInput.current?.focus();
  }

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy || scrapeMutation.isPending || (draft && !applied)) return;
    if (!duplicate && !checkFailed) {
      const { jobUrl, title, employer } = form;
      try {
        if (await duplicateCheck.mutateAsync({ jobUrl, title, employer })) return;
      } catch {
        // Let the user decide whether to continue without a check.
        return;
      }
    }
    createMutation.mutate({
      ...form,
      jobUrl: form.jobUrl || url,
      resumeUsed: form.resumeUsed || undefined,
      foundVia: form.foundVia || undefined,
      salaryMin: form.salaryMin ? Number(form.salaryMin) : undefined,
      salaryMax: form.salaryMax ? Number(form.salaryMax) : undefined,
      salaryCurrency: form.salaryCurrency || undefined,
      remote: form.remote || undefined,
    });
  };

  const inputClass =
    "w-full border border-gray-300 dark:border-gray-600 rounded px-3 py-2 text-sm focus:border-blue-500 focus:ring-1 focus:ring-blue-500 outline-none bg-white dark:bg-gray-800 dark:text-gray-100";
  const labelClass = "block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1";

  return (
    <div className="max-w-2xl">
      <h2 className="text-xl font-bold mb-6">Add Application</h2>

      <Shortlist busy={busy || scrapeMutation.isPending} select={chooseRole} />

      {draft ? (
        <div className="mb-5 rounded-lg border border-blue-300 bg-blue-50 p-4 text-sm text-blue-950 [overflow-wrap:anywhere]">
          <p className="font-semibold">Draft from Jobber · {draft.title} at {draft.employer}</p>
          <p>{draft.postedPay} · Check the currency and pay period before entering a salary.</p>
          <p className="mt-2">{draft.interviewTime}</p>
          <p>{draft.question}</p>
          <button type="button" disabled={busy} onClick={() => chooseRole(null)} className="mt-2 min-h-11 underline">
            Clear draft
          </button>
        </div>
      ) : (
        <>
          <div className="bg-white dark:bg-gray-800 rounded-lg border border-gray-200 dark:border-gray-700 p-4 mb-6">
            <label htmlFor="entry-url" className={labelClass}>Paste Job URL</label>
            <div className="flex gap-2">
              <input
                type="url"
                id="entry-url"
              value={url}
                onChange={(e) => setUrl(e.target.value)}
                placeholder="https://company.com/careers/senior-engineer"
                className={inputClass}
              />
              <button
                onClick={handleScrape}
                disabled={!url || busy || scrapeMutation.isPending}
                className="px-4 py-2 bg-gray-800 dark:bg-gray-600 text-white rounded text-sm font-medium hover:bg-gray-900 dark:hover:bg-gray-500 disabled:opacity-50 flex-shrink-0"
              >
                {scrapeMutation.isPending ? <Loader2 size={16} className="animate-spin" /> : "Scrape"}
              </button>
            </div>
            {scrapeMutation.isSuccess && (
              <p className="text-xs text-green-600 dark:text-green-400 mt-1">Auto-filled from URL</p>
            )}
          </div>

          {/* Company logo preview after scrape */}
          {scrapeMutation.isSuccess && form.employer && (
            <div className="bg-white dark:bg-gray-800 rounded-lg border border-gray-200 dark:border-gray-700 p-4 mb-6 flex items-center gap-3">
              <CompanyLogo employer={form.employer} />
              {form.title && <span className="text-sm text-gray-500 dark:text-gray-400">- {form.title}</span>}
            </div>
          )}

        </>
      )}

      {/* Application Form */}
      <form onSubmit={handleSubmit} className="bg-white dark:bg-gray-800 rounded-lg border border-gray-200 dark:border-gray-700 p-4">
        <fieldset disabled={busy} className="space-y-4 min-w-0">
        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <label htmlFor="entry-title" className={labelClass}>Job Title *</label>
            <input
              required
              id="entry-title"
              ref={titleInput}
              value={form.title}
              onChange={(e) => {
                setApplied(false);
                setForm({ ...form, title: e.target.value });
              }}
              className={inputClass}
              placeholder="Senior Backend Engineer"
            />
          </div>
          <div>
            <label htmlFor="entry-employer" className={labelClass}>Company *</label>
            <input
              required
              id="entry-employer"
              value={form.employer}
              onChange={(e) => {
                setApplied(false);
                setForm({ ...form, employer: e.target.value });
              }}
              className={inputClass}
              placeholder="Stripe"
            />
          </div>
        </div>

        <div>
          <label htmlFor="entry-jobUrl" className={labelClass}>Job URL *</label>
          <input
            required
            type="url"
            id="entry-jobUrl"
            value={form.jobUrl}
            onChange={(e) => {
              setApplied(false);
              setForm({ ...form, jobUrl: e.target.value });
            }}
            className={inputClass}
            placeholder="https://..."
          />
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <label htmlFor="entry-location" className={labelClass}>Location</label>
            <input
              id="entry-location"
              value={form.location}
              onChange={(e) => setForm({ ...form, location: e.target.value })}
              className={inputClass}
              placeholder="Remote, NYC, San Francisco..."
            />
          </div>
          <div className="flex items-end pb-2">
            <label className="flex items-center gap-2 text-sm dark:text-gray-300">
              <input
                type="checkbox"
                checked={form.remote}
                onChange={(e) => setForm({ ...form, remote: e.target.checked })}
                className="w-4 h-4"
              />
              Remote
            </label>
          </div>
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <label htmlFor="entry-resumeUsed" className={labelClass}>Resume Used</label>
            <select
              id="entry-resumeUsed"
              value={form.resumeUsed}
              onChange={(e) => setForm({ ...form, resumeUsed: e.target.value })}
              className={inputClass}
            >
              {RESUME_OPTIONS.map((o) => (
                <option key={o.value} value={o.value}>{o.label}</option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor="entry-foundVia" className={labelClass}>Found Via</label>
            <select
              id="entry-foundVia"
              value={form.foundVia}
              onChange={(e) => setForm({ ...form, foundVia: e.target.value })}
              className={inputClass}
            >
              {SOURCE_OPTIONS.map((o) => (
                <option key={o.value} value={o.value}>{o.label}</option>
              ))}
            </select>
          </div>
        </div>

        <div className="grid gap-4 sm:grid-cols-3">
          <div>
            <label htmlFor="entry-salaryMin" className={labelClass}>Salary Min</label>
            <input
              type="number"
              id="entry-salaryMin"
              value={form.salaryMin}
              onChange={(e) => setForm({ ...form, salaryMin: e.target.value })}
              className={inputClass}
              placeholder="150000"
            />
          </div>
          <div>
            <label htmlFor="entry-salaryMax" className={labelClass}>Salary Max</label>
            <input
              type="number"
              id="entry-salaryMax"
              value={form.salaryMax}
              onChange={(e) => setForm({ ...form, salaryMax: e.target.value })}
              className={inputClass}
              placeholder="200000"
            />
          </div>
          <div>
            <label htmlFor="entry-salaryCurrency" className={labelClass}>Currency</label>
            <select
              id="entry-salaryCurrency"
              value={form.salaryCurrency}
              onChange={(e) => setForm({ ...form, salaryCurrency: e.target.value })}
              className={inputClass}
            >
              {SALARY_CURRENCIES.map((c) => (
                <option key={c} value={c}>{c}</option>
              ))}
            </select>
          </div>
        </div>

        <div>
          <label htmlFor="entry-companyNotes" className={labelClass}>Notes</label>
          <textarea
            id="entry-companyNotes"
            value={form.companyNotes}
            onChange={(e) => setForm({ ...form, companyNotes: e.target.value })}
            className={inputClass}
            rows={3}
            placeholder="Initial impressions, why this role interests you..."
          />
        </div>

        {draft && (
          <label className="flex items-start gap-3 text-sm">
            <input
              type="checkbox"
              required
              className="mt-1"
              checked={applied}
              onChange={(event) => setApplied(event.target.checked)}
            />
            <span>I already applied for this role. This button only updates my tracker.</span>
          </label>
        )}

        {(duplicate || checkFailed) && (
          <div role="alert" className="rounded border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950">
            {duplicate ? (
              <>
                <p>{duplicate.matchType === "url"
                  ? "You already saved this posting."
                  : "You saved a role with the same title and company."}</p>
                <Link className="underline" to={`/applications/${duplicate.id}`}>
                  View {duplicate.title} at {duplicate.employer} ({duplicate.status})
                </Link>
              </>
            ) : "Couldn’t check for duplicates. You can still save this application."}
          </div>
        )}
        <button
          type="submit"
          disabled={busy || scrapeMutation.isPending || Boolean(draft && !applied)}
          className="w-full px-4 py-2 bg-blue-600 text-white rounded-lg font-medium hover:bg-blue-700 disabled:opacity-50"
        >
          {createMutation.isPending ? "Adding..." : duplicateCheck.isPending ? "Checking..." :
            duplicate || checkFailed ? "Add anyway" : draft ? "Record application" : "Add Application"}
        </button>
        </fieldset>
      </form>
    </div>
  );
}
