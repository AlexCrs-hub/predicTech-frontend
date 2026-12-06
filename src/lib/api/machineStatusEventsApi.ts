import { API_URLS } from "../constants/ApiUrls";

/**
 * Machine status an operator logs with one click; "maintenance" also opens a ticket,
 * "other" is described by the operator in `comment`
 */
export type ActiveMachineStatus = "loading" | "offloading" | "cutting" | "waiting_for_blocks" | "idle" | "maintenance" | "other";
/** Statuses from the first version, only shown for events that were logged with them */
type LegacyMachineStatus = "machine_active" | "machine_idle";
export type MachineStatus = ActiveMachineStatus | LegacyMachineStatus;

/** A machine status logged at a point in time (no duration) */
export type MachineStatusEvent = {
  _id: string;
  machine: string;
  status: MachineStatus;
  comment: string | null;
  timestamp: string;
};

export const MACHINE_STATUS_OPTIONS: ActiveMachineStatus[] = [
  "loading", "offloading", "cutting", "waiting_for_blocks", "idle", "maintenance", "other",
];

const STATUS_LABEL: Record<MachineStatus, string> = {
  loading: "Loading",
  offloading: "Offloading",
  cutting: "Cutting",
  waiting_for_blocks: "Waiting for blocks",
  idle: "Idle",
  maintenance: "Maintenance",
  machine_active: "Machine Active",
  machine_idle: "Machine Idle",
  other: "Other",
};

const STATUS_COLOR: Record<MachineStatus, string> = {
  loading: "#0ea5e9",
  offloading: "#8b5cf6",
  cutting: "#16a34a",
  waiting_for_blocks: "#f59e0b",
  idle: "#94a3b8",
  maintenance: "#ef4444",
  machine_active: "#16a34a",
  machine_idle: "#94a3b8",
  other: "#64748b",
};

export const machineStatusColor = (s: MachineStatus): string => STATUS_COLOR[s] ?? "#6b7280";

export function machineStatusLabel(e: Pick<MachineStatusEvent, "status" | "comment">): string {
  if (e.status === "other") return e.comment || STATUS_LABEL.other;
  return STATUS_LABEL[e.status] ?? e.status;
}

/**
 * How many times each status was logged in the given events. Every current status
 * is listed (0 included); old statuses only when they occur.
 */
export function statusCountRows(events: MachineStatusEvent[]): { status: MachineStatus; count: number }[] {
  const counted = new Map<MachineStatus, number>();
  for (const e of events) counted.set(e.status, (counted.get(e.status) ?? 0) + 1);
  const rows: { status: MachineStatus; count: number }[] = MACHINE_STATUS_OPTIONS.map((status) => ({
    status,
    count: counted.get(status) ?? 0,
  }));
  for (const [status, count] of counted) {
    if (!(MACHINE_STATUS_OPTIONS as MachineStatus[]).includes(status)) rows.push({ status, count });
  }
  return rows;
}

/**
 * Time spent in each status. Statuses are timestamps, so a status lasts until the next
 * one logged on the same machine; the latest one lasts until `nowMs`.
 * Takes the events of each machine separately and adds the machines up.
 * Every current status is listed (0 included); old statuses only when they occur.
 */
export function statusTimeTotals(
  eventsPerMachine: MachineStatusEvent[][],
  nowMs: number,
): { status: MachineStatus; ms: number; count: number }[] {
  const totals = new Map<MachineStatus, { ms: number; count: number }>();
  for (const events of eventsPerMachine) {
    const sorted = [...events].sort((a, b) => new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime());
    sorted.forEach((e, i) => {
      const start = new Date(e.timestamp).getTime();
      const end = i + 1 < sorted.length ? new Date(sorted[i + 1].timestamp).getTime() : nowMs;
      const t = totals.get(e.status) ?? { ms: 0, count: 0 };
      t.ms += Math.max(0, end - start);
      t.count += 1;
      totals.set(e.status, t);
    });
  }
  const rows = MACHINE_STATUS_OPTIONS.map((status) => ({ status: status as MachineStatus, ...(totals.get(status) ?? { ms: 0, count: 0 }) }));
  for (const [status, t] of totals) {
    if (!(MACHINE_STATUS_OPTIONS as MachineStatus[]).includes(status)) rows.push({ status, ...t });
  }
  return rows;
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
  status: ActiveMachineStatus,
  comment?: string,
): Promise<MachineStatusEvent> {
  return apiFetch(BASE, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ machineId, status, comment: comment?.trim() || undefined }),
  });
}
