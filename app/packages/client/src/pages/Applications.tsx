import { useState, useRef, useEffect, useCallback } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useNavigate, useSearchParams } from "react-router-dom";
import { jobsApi } from "../api/jobs.api.ts";
import { cn } from "../lib/utils.ts";
import { ExternalLink, Trash2, ChevronUp, ChevronDown, ChevronLeft, ChevronRight, Briefcase, List, LayoutGrid } from "lucide-react";
import { BoardView } from "../components/board/BoardView.tsx";
import { toast } from "sonner";
import { relativeDate, shortDate } from "../lib/dates.ts";
import { StatusBadge } from "../components/ui/StatusBadge.tsx";
import { ResumeBadge } from "../components/ui/ResumeBadge.tsx";
import { CompanyLogo } from "../components/ui/CompanyLogo.tsx";
import { EmptyState } from "../components/ui/EmptyState.tsx";
import { SkeletonRow } from "../components/ui/Skeleton.tsx";
import { JOB_STATUSES } from "@jobsearch/shared";

const ALL_STATUSES = JOB_STATUSES;
const PAGE_SIZE = 50;

type SortKey = "title" | "employer" | "status" | "resumeUsed" | "foundVia" | "appliedAt";
type SortDir = "asc" | "desc";

export function Applications() {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const view = searchParams.get("view") === "board" ? "board" : "list";
  const setView = (next: "list" | "board") => {
    const params = new URLSearchParams(searchParams);
    if (next === "board") params.set("view", "board");
    else params.delete("view");
    // replace: true so toggling between views doesn't pollute the back-button
    // history with a flicker entry per click.
    setSearchParams(params, { replace: true });
  };
  const [statusFilter, setStatusFilter] = useState("");
  const [search, setSearch] = useState("");
  const [sortKey, setSortKey] = useState<SortKey>("appliedAt");
  const [sortDir, setSortDir] = useState<SortDir>("desc");
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [statusDropdownId, setStatusDropdownId] = useState<number | null>(null);
  const [page, setPage] = useState(0);
  const dropdownRef = useRef<HTMLDivElement>(null);

  const queryClient = useQueryClient();
  function refreshApplications() {
    setSelected(new Set());
    queryClient.invalidateQueries({ queryKey: ["jobs"] });
    queryClient.invalidateQueries({ queryKey: ["analytics"] });
  }

  useEffect(() => {
    setSelected(new Set());
    setStatusDropdownId(null);
  }, [statusFilter, search, sortKey, sortDir, page, view]);

  // Close status dropdown on outside click
  useEffect(() => {
    function handleClick(e: MouseEvent) {
      if (dropdownRef.current && !dropdownRef.current.contains(e.target as Node)) {
        setStatusDropdownId(null);
      }
    }
    document.addEventListener("mousedown", handleClick);
    return () => document.removeEventListener("mousedown", handleClick);
  }, []);

  const deleteMutation = useMutation({
    mutationFn: (id: number) => jobsApi.delete(id),
    onSuccess: () => {
      toast.success("Application deleted");
      refreshApplications();
    },
    onError: (err) => toast.error(err.message),
  });

  const updateMutation = useMutation({
    mutationFn: ({ id, data }: { id: number; data: any }) => jobsApi.update(id, data),
    onSuccess: () => {
      toast.success("Status updated");
      refreshApplications();
      setStatusDropdownId(null);
    },
    onError: () => {
      toast.error("Failed to update status");
    },
  });

  const bulkMutation = useMutation({
    mutationFn: jobsApi.bulk,
    onSuccess: ({ affected, action }) => {
      toast.success(`${affected} application(s) ${action === "archive" ? "archived" : "deleted"}`);
      refreshApplications();
    },
    onError: (err) => toast.error(err.message),
  });

  const handleDelete = (e: React.MouseEvent, id: number, title: string) => {
    e.stopPropagation();
    if (confirm(`Delete "${title}"?`)) deleteMutation.mutate(id);
  };

  const params: Record<string, string> = {
    limit: String(PAGE_SIZE),
    offset: String(page * PAGE_SIZE),
    fields: "summary",
    sortBy: sortKey,
    sortDir,
  };
  if (statusFilter && statusFilter !== "all") {
    params.status = statusFilter;
  } else if (!statusFilter) {
    params.status = "applied,screening,technical,onsite,offer,accepted,rejected,withdrawn";
  }
  if (search) params.search = search;

  const { data: result, isLoading, isError, refetch } = useQuery({
    queryKey: ["jobs", "list", params],
    queryFn: () => jobsApi.list(params),
    // BoardView fires its own query; pausing the list query in board mode
    // avoids a redundant fetch on every toggle. The board mutation invalidates
    // ["jobs"] so this query will refetch on its own when the user toggles back.
    enabled: view === "list",
  });
  const jobs = result?.data ?? [];
  const total = result?.total ?? 0;
  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));

  useEffect(() => {
    if (result && page >= totalPages) setPage(totalPages - 1);
  }, [result, page, totalPages]);

  const selectedIds = jobs.filter((job) => selected.has(job.id)).map((job) => job.id);

  const handleSort = (key: SortKey) => {
    setPage(0);
    if (sortKey === key) {
      setSortDir((d) => (d === "asc" ? "desc" : "asc"));
    } else {
      setSortKey(key);
      setSortDir("asc");
    }
  };

  const toggleSelect = useCallback((id: number) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const toggleAll = () => {
    if (selectedIds.length === jobs.length) {
      setSelected(new Set());
    } else {
      setSelected(new Set(jobs.map((j: any) => j.id)));
    }
  };

  function SortHeader({ label, sortKeyName }: { label: string; sortKeyName: SortKey }) {
    const active = sortKey === sortKeyName;
    return (
      <th
        className="text-left px-4 py-2 font-medium text-gray-500 dark:text-gray-400 cursor-pointer select-none hover:text-gray-700 dark:hover:text-gray-200"
        aria-sort={active ? (sortDir === "asc" ? "ascending" : "descending") : undefined}
      >
        <button className="inline-flex items-center gap-1" onClick={() => handleSort(sortKeyName)}>
          {label}
          {active && (sortDir === "asc" ? <ChevronUp size={12} /> : <ChevronDown size={12} />)}
        </button>
      </th>
    );
  }

  return (
    <div>
      <div className="flex items-center justify-between mb-4">
        <h2 className="text-xl font-bold">
          Applications{view === "list" ? ` (${total})` : ""}
        </h2>
        <div className="flex items-center gap-2">
          <div className="inline-flex rounded-lg border border-gray-300 dark:border-gray-600 overflow-hidden">
            <button
              onClick={() => setView("list")}
              aria-pressed={view === "list"}
              title="List view"
              className={cn(
                "p-2 text-sm",
                view === "list"
                  ? "bg-gray-200 dark:bg-gray-700 text-gray-900 dark:text-gray-100"
                  : "text-gray-500 hover:bg-gray-100 dark:hover:bg-gray-800",
              )}
            >
              <List size={16} />
            </button>
            <button
              onClick={() => setView("board")}
              aria-pressed={view === "board"}
              title="Board view (active pipeline only)"
              className={cn(
                "p-2 text-sm border-l border-gray-300 dark:border-gray-600",
                view === "board"
                  ? "bg-gray-200 dark:bg-gray-700 text-gray-900 dark:text-gray-100"
                  : "text-gray-500 hover:bg-gray-100 dark:hover:bg-gray-800",
              )}
            >
              <LayoutGrid size={16} />
            </button>
          </div>
          <button
            onClick={() => navigate("/add")}
            className="px-4 py-2 bg-blue-600 text-white rounded-lg text-sm font-medium hover:bg-blue-700"
          >
            + Add
          </button>
        </div>
      </div>

      {/* Filters */}
      <div className="flex gap-3 mb-4">
        {view === "list" && (
          <select
            value={statusFilter}
            onChange={(e) => { setStatusFilter(e.target.value); setPage(0); }}
            className="border border-gray-300 dark:border-gray-600 rounded px-3 py-1.5 text-sm bg-white dark:bg-gray-800 dark:text-gray-100"
          >
            <option value="">All Active</option>
            <option value="applied">Applied</option>
            <option value="screening">Screening</option>
            <option value="technical">Technical</option>
            <option value="onsite">Onsite</option>
            <option value="offer">Offer</option>
            <option value="accepted">Accepted</option>
            <option value="rejected">Rejected</option>
            <option value="withdrawn">Withdrawn</option>
            <option value="archived">Archived</option>
            <option value="all">All (incl. archived)</option>
          </select>
        )}
        <input
          type="text"
          value={search}
          onChange={(e) => { setSearch(e.target.value); setPage(0); }}
          placeholder="Search by title or company..."
          className="border border-gray-300 dark:border-gray-600 rounded px-3 py-1.5 text-sm flex-1 bg-white dark:bg-gray-800 dark:text-gray-100"
        />
      </div>

      {view === "board" ? (
        <BoardView search={search} />
      ) : isError ? (
        <EmptyState icon={Briefcase} title="Couldn’t load applications"
          description="Check the connection and try again." action="Retry" onAction={() => refetch()} />
      ) : isLoading || page >= totalPages ? (
        <div className="bg-white dark:bg-gray-800 rounded-lg border border-gray-200 dark:border-gray-700 overflow-hidden">
          {Array.from({ length: 6 }).map((_, i) => (
            <SkeletonRow key={i} />
          ))}
        </div>
      ) : jobs.length === 0 && (search || (statusFilter && statusFilter !== "all")) ? (
        <EmptyState icon={Briefcase} title="No matching applications"
          description="Try another search or show all applications, including archived roles."
          action="Clear filters" onAction={() => { setSearch(""); setStatusFilter("all"); setPage(0); }} />
      ) : jobs.length === 0 ? (
        <EmptyState
          icon={Briefcase}
          title="No applications yet"
          description='Click "Add" to log your first job application and start tracking your progress.'
          action="+ Add Application"
          onAction={() => navigate("/add")}
        />
      ) : (
        <>
          <div className="bg-white dark:bg-gray-800 rounded-lg border border-gray-200 dark:border-gray-700 overflow-hidden">
            <table className="w-full text-sm">
              <thead className="bg-gray-50 dark:bg-gray-900 border-b border-gray-200 dark:border-gray-700">
                <tr>
                  <th className="px-4 py-2 w-10">
                    <input
                      type="checkbox"
                      checked={selectedIds.length === jobs.length && jobs.length > 0}
                      aria-label="Select all applications on this page"
                      onChange={toggleAll}
                      className="w-4 h-4"
                    />
                  </th>
                  <SortHeader label="Role" sortKeyName="title" />
                  <SortHeader label="Company" sortKeyName="employer" />
                  <SortHeader label="Status" sortKeyName="status" />
                  <SortHeader label="Resume" sortKeyName="resumeUsed" />
                  <SortHeader label="Source" sortKeyName="foundVia" />
                  <SortHeader label="Applied" sortKeyName="appliedAt" />
                  <th className="w-10"></th>
                </tr>
              </thead>
              <tbody>
                {jobs.map((job: any) => (
                  <tr
                    key={job.id}
                    className={cn(
                      "border-b border-gray-100 dark:border-gray-700 hover:bg-gray-50 dark:hover:bg-gray-700 cursor-pointer",
                      selected.has(job.id) && "bg-blue-50 dark:bg-blue-900/20",
                    )}
                    onClick={() => navigate(`/applications/${job.id}`)}
                  >
                    <td className="px-4 py-3" onClick={(e) => e.stopPropagation()}>
                      <input
                        type="checkbox"
                        checked={selected.has(job.id)}
                        aria-label={`Select ${job.title} at ${job.employer}`}
                        onChange={() => toggleSelect(job.id)}
                        className="w-4 h-4"
                      />
                    </td>
                    <td className="px-4 py-3">
                      <div className="flex items-center gap-1">
                        <span className="font-medium">{job.title}</span>
                        <a
                          href={job.jobUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          onClick={(e) => e.stopPropagation()}
                          className="text-gray-400 hover:text-blue-600 dark:hover:text-blue-400"
                        >
                          <ExternalLink size={12} />
                        </a>
                      </div>
                    </td>
                    <td className="px-4 py-3 text-gray-600 dark:text-gray-300">
                      <CompanyLogo employer={job.employer} />
                    </td>
                    <td className="px-4 py-3 relative" onClick={(e) => e.stopPropagation()}>
                      <button onClick={() => setStatusDropdownId(statusDropdownId === job.id ? null : job.id)}>
                        <StatusBadge status={job.status} className="cursor-pointer hover:opacity-80" />
                      </button>
                      {statusDropdownId === job.id && (
                        <div
                          ref={dropdownRef}
                          className="absolute z-20 mt-1 bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-lg shadow-lg py-1 min-w-[140px]"
                        >
                          {ALL_STATUSES.filter((s) => s !== job.status).map((s) => (
                            <button
                              key={s}
                              onClick={() => updateMutation.mutate({ id: job.id, data: { status: s } })}
                              className="w-full text-left px-3 py-1.5 text-sm hover:bg-gray-50 dark:hover:bg-gray-700 flex items-center gap-2"
                            >
                              <StatusBadge status={s} />
                            </button>
                          ))}
                        </div>
                      )}
                    </td>
                    <td className="px-4 py-3">
                      <ResumeBadge resume={job.resumeUsed} />
                    </td>
                    <td className="px-4 py-3 text-gray-500 dark:text-gray-400 text-xs">{job.foundVia || "\u2014"}</td>
                    <td className="px-4 py-3 text-gray-500 dark:text-gray-400 text-xs">
                      {job.appliedAt ? (
                        <span title={shortDate(job.appliedAt)}>{relativeDate(job.appliedAt)}</span>
                      ) : (
                        "\u2014"
                      )}
                    </td>
                    <td className="px-4 py-3" onClick={(e) => e.stopPropagation()}>
                      <button
                        onClick={(e) => handleDelete(e, job.id, job.title)}
                        className="text-gray-300 dark:text-gray-600 hover:text-red-500 dark:hover:text-red-400"
                      >
                        <Trash2 size={14} />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {/* Pagination controls */}
          {totalPages > 1 && (
            <div className="flex items-center justify-between mt-3 text-sm text-gray-600 dark:text-gray-400">
              <div>
                Showing {page * PAGE_SIZE + 1}–{Math.min((page + 1) * PAGE_SIZE, total)} of {total}
              </div>
              <div className="flex items-center gap-2">
                <button
                  onClick={() => setPage((p) => Math.max(0, p - 1))}
                  disabled={page === 0}
                  className="p-1.5 rounded border border-gray-300 dark:border-gray-600 hover:bg-gray-100 dark:hover:bg-gray-700 disabled:opacity-40 disabled:cursor-not-allowed"
                  aria-label="Previous page"
                >
                  <ChevronLeft size={14} />
                </button>
                <span>
                  Page {page + 1} of {totalPages}
                </span>
                <button
                  onClick={() => setPage((p) => Math.min(totalPages - 1, p + 1))}
                  disabled={page >= totalPages - 1}
                  className="p-1.5 rounded border border-gray-300 dark:border-gray-600 hover:bg-gray-100 dark:hover:bg-gray-700 disabled:opacity-40 disabled:cursor-not-allowed"
                  aria-label="Next page"
                >
                  <ChevronRight size={14} />
                </button>
              </div>
            </div>
          )}

          {/* Floating bulk action bar */}
          {selectedIds.length > 0 && (
            <div className="fixed bottom-6 left-1/2 -translate-x-1/2 bg-gray-900 dark:bg-gray-700 text-white rounded-lg shadow-xl px-6 py-3 flex items-center gap-4 z-30">
              <span className="text-sm font-medium">{selectedIds.length} selected</span>
              <button
                disabled={bulkMutation.isPending}
                onClick={() => {
                  if (confirm(`Archive ${selectedIds.length} application(s)?`))
                    bulkMutation.mutate({ action: "archive", ids: selectedIds });
                }}
                className="px-3 py-1.5 bg-gray-700 dark:bg-gray-600 hover:bg-gray-600 dark:hover:bg-gray-500 rounded text-sm"
              >
                Archive
              </button>
              <button
                disabled={bulkMutation.isPending}
                onClick={() => {
                  if (confirm(`Delete ${selectedIds.length} application(s) permanently?`))
                    bulkMutation.mutate({ action: "delete", ids: selectedIds });
                }}
                className="px-3 py-1.5 bg-red-600 hover:bg-red-700 rounded text-sm"
              >
                Delete
              </button>
              <button
                onClick={() => setSelected(new Set())}
                className="px-3 py-1.5 hover:bg-gray-700 dark:hover:bg-gray-600 rounded text-sm"
              >
                Cancel
              </button>
            </div>
          )}
        </>
      )}
    </div>
  );
}
