// Local initials keep posting domains out of third-party favicon requests.
export function CompanyLogo({ employer }: { employer: string }) {
  const initials = employer.trim().split(/\s+/).slice(0, 2)
    .map((word) => Array.from(word)[0]).join("").toUpperCase();

  return (
    <div className="flex items-center gap-2">
      <span aria-hidden="true" className="grid place-items-center w-6 h-6 shrink-0 rounded bg-blue-100 text-blue-800 dark:bg-blue-900 dark:text-blue-200 text-[10px] font-semibold">
        {initials}
      </span>
      <span>{employer}</span>
    </div>
  );
}
