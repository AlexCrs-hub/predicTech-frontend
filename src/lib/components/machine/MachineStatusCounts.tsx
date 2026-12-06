import {
  MachineStatusEvent,
  machineStatusColor,
  machineStatusLabel,
  statusCountRows,
} from "@/lib/api/machineStatusEventsApi";

/** Status counts for the machine page side column: label, count and a bar relative to the most frequent */
export default function MachineStatusCounts({
  events,
  periodLabel,
  loading,
}: {
  events: MachineStatusEvent[];
  periodLabel: string;
  loading?: boolean;
}) {
  const rows = statusCountRows(events);
  const max = Math.max(1, ...rows.map((r) => r.count));

  return (
    <div>
      <div className="flex flex-col gap-2.5">
        {rows.map(({ status, count }) => (
          <div key={status}>
            <div className="flex items-center justify-between text-sm">
              <span className="flex items-center gap-2 text-gray-700 dark:text-zinc-300 min-w-0">
                <span className="w-2 h-2 rounded-full shrink-0" style={{ backgroundColor: machineStatusColor(status) }} />
                <span className="truncate">{machineStatusLabel({ status, comment: null })}</span>
              </span>
              <span className="font-semibold tabular-nums text-gray-900 dark:text-zinc-100">{loading ? "…" : count}</span>
            </div>
            <div className="mt-1 h-1 rounded-full bg-gray-100 dark:bg-zinc-800 overflow-hidden">
              <div
                className="h-full rounded-full transition-[width] duration-500"
                style={{ width: `${(count / max) * 100}%`, backgroundColor: machineStatusColor(status) }}
              />
            </div>
          </div>
        ))}
      </div>
      <p className="text-xs text-gray-400 dark:text-zinc-500 text-right mt-3">
        {rows.reduce((n, r) => n + r.count, 0)} logged in {periodLabel}
      </p>
    </div>
  );
}
