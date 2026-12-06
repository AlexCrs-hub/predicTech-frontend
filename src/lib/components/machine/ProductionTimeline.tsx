import { formatDuration } from "@/lib/api/downtimeRecordsApi";
import {
  MachineStatus,
  MachineStatusEvent,
  machineStatusColor,
  machineStatusLabel,
} from "@/lib/api/machineStatusEventsApi";

export type TimelineSegment = {
  kind: "running" | "downtime";
  start: Date;
  end: Date;
  pct: number;
};

const RUNNING_COLOR  = "#22c55e";
const DOWNTIME_COLOR = "#ef4444";

// pins closer than this (in % of the width) go to another row so they don't overlap
const PIN_MIN_GAP_PCT = 2.2;
const PIN_ROWS = 3;
const PIN_ROW_PX = 13;

const hhmm = (d: Date) => d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

type Pin = { event: MachineStatusEvent; pct: number; row: number };

function layoutPins(events: MachineStatusEvent[], start: Date, now: Date): Pin[] {
  const span = now.getTime() - start.getTime();
  if (span <= 0) return [];
  const lastInRow = Array<number>(PIN_ROWS).fill(-Infinity);
  return events
    .map((event) => ({ event, t: new Date(event.timestamp).getTime() }))
    .filter(({ t }) => t >= start.getTime())
    .sort((a, b) => a.t - b.t)
    .map(({ event, t }) => {
      const pct = Math.min(100, ((t - start.getTime()) / span) * 100);
      let row = lastInRow.findIndex((last) => pct - last >= PIN_MIN_GAP_PCT);
      // every row is crowded: reuse the one whose last pin is furthest away
      if (row === -1) row = lastInRow.indexOf(Math.min(...lastInRow));
      lastInRow[row] = pct;
      return { event, pct, row };
    });
}

function axisTicks(start: Date, now: Date): { pct: number; label: string }[] {
  const span = now.getTime() - start.getTime();
  if (span <= 0) return [];
  const hours = span / 3_600_000;
  const stepMin = hours <= 3 ? 15 : hours <= 6 ? 30 : hours <= 10 ? 120 : hours <= 18 ? 180 : 240;
  // first tick on a round multiple of the step after start
  const stepMs = stepMin * 60_000;
  const first = new Date(start);
  first.setSeconds(0, 0);
  first.setMinutes(Math.ceil(first.getMinutes() / Math.min(stepMin, 60)) * Math.min(stepMin, 60));
  if (stepMin > 60) first.setHours(Math.ceil(first.getHours() / (stepMin / 60)) * (stepMin / 60), 0);
  const ticks: { pct: number; label: string }[] = [{ pct: 0, label: hhmm(start) }];
  for (const t = new Date(first); t < now; t.setTime(t.getTime() + stepMs)) {
    const pct = ((t.getTime() - start.getTime()) / span) * 100;
    // keep clear of the start and "now" labels
    if (pct > 7 && pct < 91) ticks.push({ pct, label: hhmm(t) });
  }
  return ticks;
}

/**
 * Recent window: running/downtime bar, one-click machine statuses as pins above it,
 * and an hour axis below.
 */
export default function ProductionTimeline({
  segments,
  events,
  start,
  now,
}: {
  segments: TimelineSegment[];
  events: MachineStatusEvent[];
  start: Date;
  now: Date;
}) {
  const pins = layoutPins(events, start, now);
  const ticks = axisTicks(start, now);
  const usedRows = pins.length ? Math.max(...pins.map((p) => p.row)) + 1 : 1;
  const laneHeight = usedRows * PIN_ROW_PX + 6;

  const runningMs  = segments.filter((s) => s.kind === "running").reduce((a, s) => a + (s.end.getTime() - s.start.getTime()), 0);
  const downtimeMs = segments.filter((s) => s.kind === "downtime").reduce((a, s) => a + (s.end.getTime() - s.start.getTime()), 0);
  const statuses = [...new Set(pins.map((p) => p.event.status))] as MachineStatus[];

  return (
    <div>
      {/* pins lane + bar share one positioning box so stems line up */}
      <div className="relative" style={{ paddingTop: laneHeight }}>
        {pins.map(({ event, pct, row }) => {
          const color = machineStatusColor(event.status);
          const top = laneHeight - (row + 1) * PIN_ROW_PX;
          return (
            <div
              key={event._id}
              className="group absolute z-10 -translate-x-1/2 flex flex-col items-center"
              style={{ left: `${pct}%`, top, bottom: 0 }}
            >
              <span
                className="w-3 h-3 shrink-0 rounded-full ring-2 ring-white dark:ring-zinc-900 shadow-sm transition-transform group-hover:scale-125"
                style={{ backgroundColor: color }}
              />
              <span className="w-0.5 flex-1 rounded-b" style={{ backgroundColor: color }} />
              {/* tooltip */}
              <span
                className={`pointer-events-none absolute bottom-full mb-1.5 hidden group-hover:block whitespace-nowrap rounded-md bg-gray-900 dark:bg-zinc-100 px-2 py-1 text-[11px] font-medium text-white dark:text-zinc-900 shadow-lg ${
                  pct > 85 ? "right-0" : pct < 15 ? "left-0" : "left-1/2 -translate-x-1/2"
                }`}
              >
                {machineStatusLabel(event)} · {hhmm(new Date(event.timestamp))}
              </span>
            </div>
          );
        })}

        <div className="flex h-8 rounded-lg overflow-hidden bg-gray-100 dark:bg-zinc-800 ring-1 ring-inset ring-black/5 dark:ring-white/5">
          {segments.length === 0 ? (
            <div className="flex-1" />
          ) : (
            segments.map((seg, i) => (
              <div
                key={i}
                title={`${seg.kind === "running" ? "Running" : "Downtime"} ${hhmm(seg.start)}–${hhmm(seg.end)} (${formatDuration(seg.end.getTime() - seg.start.getTime())})`}
                className={seg.kind === "downtime" ? "min-w-[3px]" : ""}
                style={{
                  flexBasis: `${seg.pct}%`,
                  backgroundColor: seg.kind === "running" ? RUNNING_COLOR : DOWNTIME_COLOR,
                  opacity: seg.kind === "running" ? 0.85 : 1,
                }}
              />
            ))
          )}
        </div>
      </div>

      {/* hour axis */}
      <div className="relative h-5 mt-1 text-[10px] tabular-nums text-gray-400 dark:text-zinc-500">
        {ticks.map(({ pct, label }) => (
          <span
            key={label + pct}
            className={`absolute top-0 flex flex-col ${pct === 0 ? "items-start" : "items-center -translate-x-1/2"}`}
            style={{ left: `${pct}%` }}
          >
            <span className="w-px h-1.5 bg-gray-300 dark:bg-zinc-600" />
            {label}
          </span>
        ))}
        <span className="absolute top-0 right-0 flex flex-col items-end font-semibold text-gray-500 dark:text-zinc-400">
          <span className="w-px h-1.5 bg-gray-300 dark:bg-zinc-600" />
          now
        </span>
      </div>

      {/* legend + shift summary */}
      <div className="flex items-center justify-between mt-2 gap-3 flex-wrap">
        <div className="flex items-center gap-x-4 gap-y-1 flex-wrap">
          {[
            { label: "Running", color: RUNNING_COLOR, pin: false },
            { label: "Downtime", color: DOWNTIME_COLOR, pin: false },
            ...statuses.map((s) => ({ label: machineStatusLabel({ status: s, comment: null }), color: machineStatusColor(s), pin: true })),
          ].map(({ label, color, pin }) => (
            <span key={label} className="flex items-center gap-1.5 text-xs text-gray-500 dark:text-zinc-400">
              <span
                className={pin ? "w-2.5 h-2.5 rounded-full ring-2 ring-white dark:ring-zinc-900 shadow-sm" : "w-3 h-2 rounded-sm"}
                style={{ backgroundColor: color }}
              />
              {label}
            </span>
          ))}
        </div>
        <span className="text-xs text-gray-400 dark:text-zinc-500 shrink-0 tabular-nums">
          Running <span className="font-semibold text-gray-600 dark:text-zinc-300">{formatDuration(runningMs)}</span>
          {" · "}
          Downtime <span className="font-semibold text-gray-600 dark:text-zinc-300">{formatDuration(downtimeMs)}</span>
        </span>
      </div>
      {pins.length === 0 && (
        <p className="text-[10px] text-gray-400 dark:text-zinc-600 mt-1.5">
          Tap a status above to mark it on the timeline.
        </p>
      )}
    </div>
  );
}
