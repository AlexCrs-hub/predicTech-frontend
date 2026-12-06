import { downloadCsv } from "@/lib/utils/exportCsv";
import {
  MachineStatusEvent,
  machineStatusColor,
  machineStatusLabel,
} from "@/lib/api/machineStatusEventsApi";

type Period = { label: string; hours: number };

function formatTimestamp(iso: string) {
  return new Date(iso).toLocaleString([], {
    day: "2-digit",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

/**
 * Logged machine statuses, newest first. About five rows are visible; the rest of
 * the selected period scrolls.
 */
export default function MachineStatusTable({
  machineName,
  events,
  periods,
  period,
  onPeriodChange,
  loading,
  error,
}: {
  machineName: string;
  events: MachineStatusEvent[];
  periods: readonly Period[];
  period: Period;
  onPeriodChange: (p: Period) => void;
  loading: boolean;
  error: boolean;
}) {
  const handleExport = () => {
    const pad = (n: number) => String(n).padStart(2, "0");
    const stamp = (d: Date) =>
      `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
    const rows: (string | number)[][] = [
      ["Status type", "Timestamp"],
      ...[...events]
        .sort((a, b) => new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime())
        .map((e) => [machineStatusLabel(e), stamp(new Date(e.timestamp))]),
    ];
    const today = stamp(new Date()).slice(0, 10);
    downloadCsv(`${machineName.replace(/\s+/g, "_")}_status_log_${period.label.replace(/\s+/g, "")}_${today}.csv`, rows);
  };

  return (
    <div>
      <div className="flex items-center justify-between mb-3 gap-3">
        <p className="text-[11px] font-semibold uppercase tracking-widest text-gray-400 dark:text-zinc-500">
          Machine Status Log
        </p>
        <div className="flex items-center gap-2 shrink-0">
        <button
          type="button"
          onClick={handleExport}
          disabled={events.length === 0}
          title={`Export the statuses from the last ${period.label} as CSV`}
          className="text-[10px] font-medium px-2.5 py-0.5 rounded-md border border-gray-200 dark:border-zinc-700 text-gray-600 dark:text-zinc-300 hover:bg-gray-50 dark:hover:bg-zinc-800 disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
        >
          ↓ Export CSV
        </button>
        <div className="flex rounded-md border border-gray-200 dark:border-zinc-700 overflow-hidden shrink-0">
          {periods.map((p) => (
            <button
              key={p.label}
              onClick={() => onPeriodChange(p)}
              className={`px-2.5 py-0.5 text-[10px] transition-colors ${
                period.label === p.label
                  ? "bg-gray-900 dark:bg-zinc-100 text-white dark:text-zinc-900 font-semibold"
                  : "bg-white dark:bg-zinc-900 text-gray-500 dark:text-zinc-400 hover:bg-gray-50 dark:hover:bg-zinc-800"
              }`}
            >
              {p.label}
            </button>
          ))}
        </div>
        </div>
      </div>

      {/* header (32px) + five rows (36px each) visible, then scroll */}
      <div className="max-h-[212px] overflow-y-auto rounded-lg border border-gray-100 dark:border-zinc-800">
        <table className="w-full text-sm">
          <thead className="sticky top-0 bg-gray-50 dark:bg-zinc-800 z-10">
            <tr className="h-8 text-left text-[11px] uppercase tracking-wide text-gray-500 dark:text-zinc-400">
              <th className="px-3 font-semibold">Status type</th>
              <th className="px-3 font-semibold text-right">Timestamp</th>
            </tr>
          </thead>
          <tbody>
            {events.length === 0 ? (
              <tr className="h-9">
                <td colSpan={2} className="px-3 text-xs text-gray-400 dark:text-zinc-500">
                  {loading
                    ? "Loading…"
                    : error
                    ? "Could not load machine statuses."
                    : `No statuses logged in the last ${period.label}.`}
                </td>
              </tr>
            ) : (
              events.map((e) => (
                <tr key={e._id} className="h-9 border-t border-gray-100 dark:border-zinc-800">
                  <td className="px-3">
                    <span className="flex items-center gap-2 min-w-0">
                      <span
                        className="w-2.5 h-2.5 rounded-full shrink-0"
                        style={{ backgroundColor: machineStatusColor(e.status) }}
                      />
                      <span className="truncate text-gray-800 dark:text-zinc-200" title={machineStatusLabel(e)}>
                        {machineStatusLabel(e)}
                      </span>
                      {e.status === "other" && (
                        <span className="text-[10px] text-gray-400 dark:text-zinc-500 shrink-0">(other)</span>
                      )}
                    </span>
                  </td>
                  <td className="px-3 text-right tabular-nums text-gray-600 dark:text-zinc-400 whitespace-nowrap">
                    {formatTimestamp(e.timestamp)}
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
      {events.length > 0 && (
        <p className="text-[10px] text-gray-400 dark:text-zinc-600 mt-1.5">
          {events.length} status{events.length !== 1 ? "es" : ""} in the last {period.label}
        </p>
      )}
    </div>
  );
}
