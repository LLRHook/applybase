import { apiFetch } from "./client.ts";

export const analyticsApi = {
  dashboard: (today: string) => apiFetch<any>(`/analytics/dashboard?today=${today}`),
  funnel: () => apiFetch<any>("/analytics/funnel"),
  sources: () => apiFetch<any[]>("/analytics/sources"),
  resume: () => apiFetch<any[]>("/analytics/resume"),
  velocity: () => apiFetch<any[]>("/analytics/velocity"),
  activity: () => apiFetch<any[]>("/analytics/activity"),
  heatmap: () => apiFetch<any[]>("/analytics/heatmap"),
};
