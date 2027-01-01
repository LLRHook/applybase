import { useRef, useState } from "react";
import { draftFields, MAX_SHORTLIST_BYTES, parseShortlist, type RoleDraft } from "../lib/shortlist.ts";

interface Props {
  busy: boolean;
  select: (role: RoleDraft) => void;
}

export function Shortlist({ busy, select }: Props) {
  const version = useRef(0);
  const [roles, setRoles] = useState<RoleDraft[]>([]);
  const [message, setMessage] = useState("");

  async function open(file: File) {
    const id = ++version.current;
    if (file.size > MAX_SHORTLIST_BYTES) {
      setMessage("Choose a shortlist up to 32 KiB. No roles changed.");
      return;
    }
    try {
      const parsed = parseShortlist(await file.text());
      if (id !== version.current) return;
      setRoles(parsed);
      setMessage(parsed.length === 1 ? "One role opened." : parsed.length + " roles opened.");
    } catch {
      if (id === version.current) setMessage("Choose a Jobber shortlist JSON file. No roles changed.");
    }
  }

  return (
    <details className="mb-5 rounded-lg border border-gray-300 bg-white p-4 dark:border-gray-600 dark:bg-gray-800">
      <summary className="cursor-pointer text-sm font-semibold">Open a Jobber shortlist</summary>
      <p className="my-3 text-sm">
        Compare up to three roles on this device. Choose a role to fill the form after you apply.
        Opening this file never visits the listings or adds an application.
      </p>
      <label className="block text-sm font-medium">
        Shortlist JSON
        <input
          type="file"
          accept=".json,application/json"
          disabled={busy}
          className="mt-2 block max-w-full text-sm file:border-0 file:mr-2 file:rounded file:bg-blue-700 file:p-2 file:text-white"
          onChange={(event) => {
            const file = event.target.files?.[0];
            event.target.value = "";
            if (file) void open(file);
          }}
        />
      </label>
      <p className="mt-2 text-sm" role="status">{message}</p>
      {roles.map((role) => (
        <article key={role.jobUrl} className="mt-3 rounded-lg border border-gray-200 bg-gray-50 p-3 text-sm [overflow-wrap:anywhere] dark:border-gray-600 dark:bg-gray-900">
          <h3 className="font-bold">{role.title} · {role.employer}</h3>
          <p className="text-gray-700 dark:text-gray-300">{draftFields(role).location}</p>
          <p className="my-1 text-xs text-gray-600 dark:text-gray-300">{role.jobUrl}</p>
          <p className="my-2">{role.postedPay} · Pay period unspecified</p>
          <p className="font-semibold">Interview · {role.interviewTime}</p>
          <p className="mb-2">{role.question}</p>
          <button
            type="button"
            disabled={busy}
            className="min-h-11 rounded border border-blue-600 px-3 font-medium text-blue-800 dark:text-blue-200"
            aria-label={`Use this role · ${role.title} at ${role.employer}`}
            onClick={() => select(role)}
          >
            Use this role
          </button>
        </article>
      ))}
    </details>
  );
}
