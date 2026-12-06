import { API_URLS } from "../constants/ApiUrls";
import { REASON_COLOR, REASON_LABEL } from "./downtimeRecordsApi";

/** Machine status an operator logs with one click; "other" is described in `comment` */
export type MachineStatus =
  | "loading" | "offloading" | "machine_active" | "maintenance" | "machine_idle" | "other";

/** A machine status logged at a point in time (no duration) */
export type MachineStatusEvent = {
  _id: string;
  machine: string;
  status: MachineStatus;
  comment: string | null;
  timestamp: string;
};

export const MACHINE_STATUS_OPTIONS: MachineStatus[] = [
  "loading", "offloading", "machine_active", "maintenance", "machine_idle",
];

export const machineStatusColor = (s: MachineStatus): string => REASON_COLOR[s];

export function machineStatusLabel(e: Pick<MachineStatusEvent, "status" | "comment">): string {
  if (e.status === "other") return e.comment || REASON_LABEL.other;
  return REASON_LABEL[e.status];
}

const BASE = `${API_URLS.BACKEND_URL}/machine-status-events`;

async function apiFetch(input: string, init?: RequestInit) {
  const res = await fetch(input, { credentials: "include", ...init });
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new Error(data?.message || `machine-status-events request failed: ${res.status}`);
  return data;
}

/** Status events from the last `hours`, newest first */
export async function fetchMachineStatusEvents(machineId: string, hours: number): Promise<MachineStatusEvent[]> {
  return apiFetch(`${BASE}/${machineId}?hours=${hours}`);
}

/** Logs a status for the machine at the current time */
export async function logMachineStatus(
  machineId: string,
  status: MachineStatus,
  comment?: string,
): Promise<MachineStatusEvent> {
  return apiFetch(BASE, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ machineId, status, comment: comment?.trim() || undefined }),
  });
}
