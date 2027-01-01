import { Link } from "react-router-dom";
import { Check, CheckCircle, Clock, CalendarClock } from "lucide-react";
import { format, parseISO, isValid } from "date-fns";
import { useFollowUps } from "../lib/useFollowUps.ts";
import { StatusBadge } from "../components/ui/StatusBadge.tsx";

export function FollowUps() {
  const { today, query, change } = useFollowUps();
  const reminders = query.data ?? [];
  const groups = [
    { label: "Overdue", rows: reminders.filter((r) => r.followUpDate < today) },
    { label: "Today", rows: reminders.filter((r) => r.followUpDate === today) },
  ];

  return (
    <div className="max-w-4xl mx-auto">
      <header className="mb-6">
        <h2 className="text-xl font-bold">Follow-ups</h2>
        <p className="text-sm text-gray-500 dark:text-gray-400 mt-1" role="status">
          {query.isPending ? "Loading reminders…" : query.isError ? "Reminders unavailable" :
            `${reminders.length} due · ${format(parseISO(today), "EEEE, MMMM d")}`}
        </p>
      </header>
      {query.isError ? (
        <div role="alert">Couldn’t load your follow-ups. <button className="underline" onClick={() => query.refetch()}>Retry</button></div>
      ) : query.isSuccess && reminders.length === 0 ? (
        <div className="text-center rounded-xl bg-white dark:bg-gray-800 border dark:border-gray-700 py-12">
          <CheckCircle size={32} className="mx-auto mb-3 text-emerald-600" />
          <h3 className="font-semibold">All caught up</h3>
          <p className="mt-1 text-sm text-gray-500 dark:text-gray-400">Set a follow-up date on an application to see it here when it’s due.</p>
          <Link className="inline-block mt-4 text-blue-600 dark:text-blue-400 hover:underline" to="/applications">View applications</Link>
        </div>
      ) : groups.map(({ label, rows }) => rows.length > 0 && (
        <section key={label} aria-label={label} className="mb-6">
          <h3 className="flex items-center gap-2 mb-2 font-semibold">
            {label === "Today" ? <CalendarClock size={17} className="text-blue-500" /> : <Clock size={17} className="text-amber-600" />}
            {label} ({rows.length})
          </h3>
          <ul className="divide-y dark:divide-gray-700 rounded-xl bg-white dark:bg-gray-800 border dark:border-gray-700">
            {rows.map(({ id, title, employer, status, followUpDate }) => {
              const date = parseISO(followUpDate);
              const resolve = (action: "clear" | "snooze") =>
                change.mutate({ id, expectedDate: followUpDate, today, action });
              return (
                <li key={id} className="flex flex-wrap items-center gap-3 p-4">
                  <div className="flex-1 min-w-0 basis-60 break-words">
                    <Link className="font-medium hover:underline text-blue-700 dark:text-blue-400" to={`/applications/${id}`}>
                      {title} at {employer}
                    </Link>
                    <div className="mt-1 flex items-center gap-2 text-sm text-gray-500 dark:text-gray-400">
                      <StatusBadge status={status} />
                      <time dateTime={followUpDate}>{isValid(date) ? format(date, "MMM d, yyyy") : followUpDate}</time>
                    </div>
                  </div>
                  <div className="flex flex-wrap gap-2 text-sm" role="group" aria-label={`${title} at ${employer}`}>
                    <button disabled={change.isPending} onClick={() => resolve("snooze")}
                      className="border dark:border-gray-600 rounded-lg px-3 py-2 hover:bg-gray-50 dark:hover:bg-gray-700 disabled:opacity-50">
                      Snooze until tomorrow
                    </button>
                    <button disabled={change.isPending} onClick={() => resolve("clear")}
                      className="inline-flex items-center gap-1 rounded-lg px-3 py-2 text-white bg-blue-600 hover:bg-blue-700 disabled:opacity-50">
                      <Check size={15} /> Clear
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
        </section>
      ))}
    </div>
  );
}
