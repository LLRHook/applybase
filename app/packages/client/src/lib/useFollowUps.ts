import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { format } from "date-fns";
import { toast } from "sonner";
import { jobsApi } from "../api/jobs.api.ts";

function localDay() {
  return format(new Date(), "yyyy-MM-dd");
}

export function useToday() {
  const [today, setToday] = useState(localDay);
  useEffect(() => {
    const refresh = () => setToday(localDay());
    const next = new Date();
    next.setHours(24, 0, 0, 0);
    const timer = window.setTimeout(refresh, next.getTime() - Date.now() + 50);
    window.addEventListener("focus", refresh);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("focus", refresh);
    };
  }, [today]);
  return today;
}

export function useFollowUps() {
  const today = useToday();
  const client = useQueryClient();
  const query = useQuery({
    queryKey: ["jobs", "follow-ups", today],
    queryFn: () => jobsApi.followUps(today),
  });
  const change = useMutation({
    mutationFn: jobsApi.resolveFollowUp,
    onSuccess: (_, { action }) => {
      toast.success(action === "clear" ? "Follow-up cleared" : "Snoozed until tomorrow");
    },
    onError: (err) => toast.error(err.message),
    onSettled: async () => {
      await Promise.all([
        client.invalidateQueries({ queryKey: ["jobs"] }),
        client.invalidateQueries({ queryKey: ["analytics"] }),
      ]);
    },
  });
  return { today, query, change };
}
