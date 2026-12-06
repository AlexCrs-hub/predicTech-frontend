import { useCallback, useEffect, useMemo, useState } from "react";
import { Link, useLocation } from "react-router-dom";
import { useWebSocket } from "@/context/WebSocketContext";
import { fetchMachineById } from "@/lib/api/machineApi";
import { fetchCutting, fetchCycles } from "@/lib/api/metricsApi";
import { fetchPowerTimeseries } from "@/lib/api/readingWindowApi";
import {
  MACHINE_STATUS_OPTIONS,
  MachineStatusEvent,
  fetchMachineStatusEvents,
  machineStatusColor,
  machineStatusLabel,
  statusCountRows,
} from "@/lib/api/machineStatusEventsApi";
import ProductionTimeline from "@/lib/components/machine/ProductionTimeline";
import { Machine } from "@/lib/components/machineList/types";
import { useMachineStatusLogger } from "@/lib/hooks/useMachineStatusLogger";

const ENERGY_RATE = 0.15; // €/kWh — same rate as the machine page and overview
const TIMELINE_WINDOW_HOURS = 2;
const SPARK_WINDOW_MS = 10 * 60_000;
const POLL_MS = 60_000;
const LOG_ROWS = 5;

type LivePoint = { t: number; v: number };

const startOfToday = () => {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  return d;
};

const hhmm = (d: Date) => d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
const hhmmss = (d: Date) => d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });

/** Latest live current (A) for a machine from the raw telemetry payload, if a current sensor exists */
function readCurrentAmps(readingsJson: string, machineId: string): number | null {
  try {
    const payload = JSON.parse(readingsJson || "{}");
    for (const r of payload.readings ?? []) {
      if (r.machineId !== machineId) continue;
      const name = String(r.normalizedName || r.sensorName || "").toLowerCase();
      const unit = String(r.unit || "").toLowerCase();
      if (r.role === "current" || unit === "a" || name.includes("current") || name.includes("amp")) {
        const v = Number(r.value);
        if (Number.isFinite(v)) return v;
      }
    }
  } catch {
    /* malformed payload */
  }
  return null;
}

function Sparkline({ points }: { points: LivePoint[] }) {
  const now = Date.now();
  const visible = points.filter((p) => p.t >= now - SPARK_WINDOW_MS);
  if (visible.length < 2) {
    return <div className="flex-1 flex items-center justify-center text-sm text-gray-500 dark:text-[#8a93a6]">Waiting for live data…</div>;
  }
  const max = Math.max(...visible.map((p) => p.v), 0.1) * 1.1;
  const x = (t: number) => ((t - (now - SPARK_WINDOW_MS)) / SPARK_WINDOW_MS) * 200;
  const y = (v: number) => 40 - (v / max) * 38;
  const line = visible.map((p, i) => `${i ? "L" : "M"}${x(p.t).toFixed(1)},${y(p.v).toFixed(1)}`).join(" ");
  const area = `${line} L${x(visible[visible.length - 1].t).toFixed(1)},40 L${x(visible[0].t).toFixed(1)},40Z`;
  return (
    <svg className="flex-1 w-full min-h-0" viewBox="0 0 200 40" preserveAspectRatio="none">
      <defs>
        <linearGradient id="bs-spark" x1="0" x2="0" y1="0" y2="1">
          <stop offset="0" stopColor="#3b82f6" stopOpacity=".35" />
          <stop offset="1" stopColor="#3b82f6" stopOpacity="0" />
        </linearGradient>
      </defs>
      <path d={area} fill="url(#bs-spark)" />
      <path d={line} fill="none" stroke="#3b82f6" strokeWidth="2.5" vectorEffect="non-scaling-stroke" strokeLinejoin="round" />
    </svg>
  );
}

function Panel({ children, className = "" }: { children: React.ReactNode; className?: string }) {
  return (
    <div className={`rounded-2xl border border-gray-200 bg-white shadow-sm dark:shadow-none dark:border-[#1f2837] dark:bg-[#131a26] p-5 min-h-0 ${className}`}>
      {children}
    </div>
  );
}

function PanelLabel({ children }: { children: React.ReactNode }) {
  return <p className="text-xs font-semibold uppercase tracking-[0.14em] text-gray-500 dark:text-[#8a93a6]">{children}</p>;
}

/** Full-screen view of one machine for a shop-floor screen: live load, cycles, cost and one-click statuses */
export default function MachineBigScreenPage() {
  const { search } = useLocation();
  const machineId = new URLSearchParams(search).get("machineId") || "";
  const { machineStates, liveKw, readings } = useWebSocket();

  const [machine, setMachine] = useState<Machine | null>(null);
  const [error, setError] = useState("");
  const [now, setNow] = useState(() => new Date());
  const [cycles, setCycles] = useState<number | null>(null);
  const [cycleTimeS, setCycleTimeS] = useState<number | null>(null);
  const [energyKwh, setEnergyKwh] = useState<number | null>(null);
  const [events, setEvents] = useState<MachineStatusEvent[]>([]);
  // the row just added by a tap is highlighted briefly in the log
  const [flashId, setFlashId] = useState<string | null>(null);
  const [history, setHistory] = useState<LivePoint[]>([]);

  // ── live values
  const livePower = liveKw[machineId] || 0;
  const liveAmps = useMemo(() => readCurrentAmps(readings, machineId), [readings, machineId]);

  const ws = machineStates[machineId];
  // until the first machine-state event arrives, infer the state from live power
  const isOnline = ws ? ws.health !== "disconnected" : livePower > 0;
  const isRunning = isOnline && (ws ? ws.state === "on" : livePower > (machine?.downtimeThreshold ?? 0));
  const isIdle = isOnline && !isRunning;
  const stateLabel = isRunning ? "RUNNING" : isIdle ? "IDLE" : "OFFLINE";
  const stateStyle = isRunning
    ? { pill: "bg-green-50 text-green-700 border-green-200 dark:bg-[#0f2e1d] dark:text-[#4ade80] dark:border-[#1d5c38]", dot: "#22c55e" }
    : isIdle
    ? { pill: "bg-amber-50 text-amber-700 border-amber-200 dark:bg-[#2e2510] dark:text-[#fbbf24] dark:border-[#5c4a1d]", dot: "#f59e0b" }
    : { pill: "bg-gray-100 text-gray-500 border-gray-200 dark:bg-[#1f2430] dark:text-[#8a93a6] dark:border-[#2a3446]", dot: "#64748b" };

  // ── clock
  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(id);
  }, []);

  useEffect(() => {
    if (!machineId) return;
    fetchMachineById(machineId).then((res) => {
      if (res.error) setError(res.error);
      else setMachine(res.machine || null);
    });
  }, [machineId]);

  // ── sparkline: seed with the last minutes from the server, then append live values
  useEffect(() => {
    if (!machineId) return;
    const to = new Date();
    const from = new Date(to.getTime() - SPARK_WINDOW_MS);
    fetchPowerTimeseries({ machineId, from: from.toISOString(), to: to.toISOString(), granularity: "minute" })
      .then((res) => setHistory(res.points.map((p) => ({ t: p.t, v: p.avgPowerKw }))))
      .catch(() => {});
  }, [machineId]);

  const liveValue = liveAmps ?? livePower;
  useEffect(() => {
    if (!liveValue) return;
    setHistory((prev) => [...prev.filter((p) => p.t >= Date.now() - SPARK_WINDOW_MS), { t: Date.now(), v: liveValue }]);
  }, [liveValue]);

  // ── cycles + energy for today
  const loadMetrics = useCallback(() => {
    if (!machineId) return;
    Promise.allSettled([
      fetchCycles(machineId, "day"),
      fetchCutting(machineId, "day"),
      fetchPowerTimeseries({ machineId, from: startOfToday().toISOString(), to: new Date().toISOString(), granularity: "hour" }),
    ]).then(([cyc, cut, ts]) => {
      const c = cyc.status === "fulfilled" ? cyc.value.cycles : null;
      setCycles(c);
      const cuttingHours = cut.status === "fulfilled" ? cut.value.cuttingHours : null;
      setCycleTimeS(c && cuttingHours != null ? +((cuttingHours * 3600) / c).toFixed(1) : null);
      if (ts.status === "fulfilled") {
        // each hourly bucket: average kW × the part of the hour that has passed
        const nowMs = Date.now();
        const kwh = ts.value.points.reduce((sum, p) => sum + p.avgPowerKw * Math.min(1, Math.max(0, (nowMs - p.t) / 3_600_000)), 0);
        setEnergyKwh(kwh);
      } else {
        setEnergyKwh(null);
      }
    });
  }, [machineId]);

  // ── today's statuses (the timeline only needs the last 2h, which today usually covers)
  const loadEvents = useCallback(() => {
    if (!machineId) return;
    const hours = Math.max(TIMELINE_WINDOW_HOURS, (Date.now() - startOfToday().getTime()) / 3_600_000);
    fetchMachineStatusEvents(machineId, hours)
      .then((list) => setEvents(Array.isArray(list) ? list : []))
      .catch(() => {});
  }, [machineId]);

  useEffect(() => {
    loadMetrics();
    loadEvents();
    const id = setInterval(() => {
      loadMetrics();
      loadEvents();
    }, POLL_MS);
    return () => clearInterval(id);
  }, [loadMetrics, loadEvents]);

  // Maintenance also creates a ticket, Other asks for a description (see useMachineStatusLogger)
  const { saving, pick, otherModal } = useMachineStatusLogger({
    machineId,
    machineName: machine?.name ?? machineId,
    livePowerKw: livePower,
    thresholdKw: machine?.downtimeThreshold ?? 0,
    onLogged: (event) => {
      setEvents((prev) => [event, ...prev.filter((e) => e._id !== event._id)]);
      setFlashId(event._id);
      setTimeout(() => setFlashId((id) => (id === event._id ? null : id)), 2500);
    },
  });

  // before the first live reading arrives, show the latest server value
  const shownValue = liveValue > 0 ? liveValue : history.length ? history[history.length - 1].v : 0;
  const todayStart = startOfToday().getTime();
  const todayEvents = events.filter((e) => new Date(e.timestamp).getTime() >= todayStart);
  const costToday = energyKwh != null ? energyKwh * ENERGY_RATE : null;
  const timelineStart = new Date(now.getTime() - TIMELINE_WINDOW_HOURS * 3_600_000);
  const muted = "text-gray-500 dark:text-[#8a93a6]";
  const strong = "text-gray-900 dark:text-[#e6e9ef] font-semibold";

  if (!machineId) {
    return (
      <div className="min-h-[calc(100vh-72px)] bg-gray-50 dark:bg-[#0b0f17] text-gray-900 dark:text-[#e6e9ef] p-8">
        No machine selected. <Link to="/app" className="underline">Choose a machine</Link>.
      </div>
    );
  }

  return (
    // light by default, follows the app's dark mode toggle.
    // Tablet portrait and below: one column (live → statuses → cycles/cost → timeline → log).
    // lg and up: two columns, panels sized to their content.
    <div className="min-h-[calc(100vh-72px)] bg-gray-50 dark:bg-[#0b0f17] text-gray-900 dark:text-[#e6e9ef] flex flex-col gap-4 lg:gap-5 p-4 md:p-6">
      {/* top bar */}
      <div className="flex items-center gap-x-4 gap-y-2 flex-wrap">
        <h1 className="text-[clamp(1.25rem,1.6vw,1.75rem)] font-bold tracking-tight">
          {machine?.name ?? <span className={`${muted} animate-pulse`}>Loading…</span>}
        </h1>
        <span className={`inline-flex items-center gap-2 px-3 py-0.5 rounded-full border text-xs font-bold tracking-[0.08em] ${stateStyle.pill}`}>
          <span className="w-2 h-2 rounded-full" style={{ backgroundColor: stateStyle.dot, boxShadow: `0 0 8px ${stateStyle.dot}` }} />
          {stateLabel}
        </span>
        <span className="flex-1" />
        <Link to={`/app/machine?machineId=${machineId}`} className={`text-xs underline hover:text-gray-900 dark:hover:text-white ${muted}`}>
          ← Exit big screen
        </Link>
        <span className={`text-sm ${muted}`}>{now.toLocaleDateString([], { weekday: "short", day: "numeric", month: "short" })}</span>
        <span className="text-[clamp(1.25rem,1.6vw,1.75rem)] font-semibold tabular-nums">{hhmm(now)}</span>
      </div>
      {error && <p className="text-red-500 dark:text-red-400 text-sm">{error}</p>}

      <div className="grid grid-cols-1 gap-4 lg:gap-5 lg:grid-cols-[1.6fr_1fr] lg:grid-rows-[auto_auto_1fr] lg:[grid-template-areas:'hero_buttons'_'kpis_log'_'timeline_log']">
        {/* live current / power */}
        <Panel className="grid grid-cols-1 sm:grid-cols-[auto_1fr] gap-4 sm:gap-8 lg:[grid-area:hero]">
          <div>
            <PanelLabel>{liveAmps != null ? "Live current" : "Live power"}</PanelLabel>
            <div className="mt-3 font-extrabold leading-none tabular-nums tracking-[-0.04em] text-[clamp(2.75rem,4.5vw,5.5rem)]">
              {shownValue > 0 ? shownValue.toFixed(1) : <span className={muted}>0.0</span>}
              <span className={`ml-1.5 text-[0.4em] font-semibold tracking-normal ${muted}`}>{liveAmps != null ? "A" : "kW"}</span>
            </div>
            <div className={`mt-3 flex flex-wrap gap-x-5 gap-y-1 text-sm ${muted}`}>
              {liveAmps != null && <span>Power <b className={strong}>{livePower > 0 ? `${livePower.toFixed(1)} kW` : "—"}</b></span>}
              {machine?.maxPowerConsumption ? <span>Max <b className={strong}>{machine.maxPowerConsumption} kW</b></span> : null}
              {livePower > 0 && <span>Cost now <b className={strong}>€{(livePower * ENERGY_RATE).toFixed(2)}/h</b></span>}
            </div>
          </div>
          <div className="flex flex-col h-32 lg:h-auto lg:min-h-[8rem]">
            <Sparkline points={history} />
            <div className={`mt-1 flex justify-between text-xs tabular-nums ${muted}`}>
              <span>−10 min</span><span>−5 min</span><span>now</span>
            </div>
          </div>
        </Panel>

        {/* status buttons */}
        <Panel className="flex flex-col lg:[grid-area:buttons]">
          <PanelLabel>Log machine status</PanelLabel>
          <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-2 gap-2.5 mt-3">
            {/* no "selected" state: a tap just logs a timestamp, which shows up in the timeline and the log */}
            {MACHINE_STATUS_OPTIONS.map((s) => (
              <button
                key={s}
                type="button"
                disabled={saving !== null}
                onClick={() => pick(s)}
                className="flex items-center justify-between gap-3 h-12 px-4 rounded-xl border border-gray-200 bg-white text-[15px] font-medium text-left transition-all select-none [-webkit-tap-highlight-color:transparent] active:scale-[0.97] active:bg-gray-100 [@media(hover:hover)]:hover:bg-gray-50 [@media(hover:hover)]:hover:border-gray-300 dark:border-[#2a3446] dark:bg-[#1a2232] dark:active:bg-[#253048] dark:[@media(hover:hover)]:hover:bg-[#202a3d] disabled:opacity-60 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
              >
                {saving === s ? "Logging…" : machineStatusLabel({ status: s, comment: null })}
                <span className="w-2.5 h-2.5 rounded-full shrink-0" style={{ backgroundColor: machineStatusColor(s) }} />
              </button>
            ))}
          </div>
        </Panel>

        {/* cycles + energy cost */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 lg:gap-5 lg:[grid-area:kpis]">
          <Panel className="flex items-end justify-between gap-4">
            <div>
              <PanelLabel>Cycles · today</PanelLabel>
              <div className="mt-2 font-extrabold leading-none tabular-nums tracking-[-0.03em] text-[clamp(2rem,2.6vw,3rem)]">
                {cycles ?? "—"}
              </div>
            </div>
            <div className={`text-right text-sm leading-relaxed ${muted}`}>
              Cycle time <b className={strong}>{cycleTimeS != null ? `${cycleTimeS} s` : "—"}</b>
            </div>
          </Panel>
          <Panel className="flex items-end justify-between gap-4">
            <div>
              <PanelLabel>Energy cost · today</PanelLabel>
              <div className="mt-2 font-extrabold leading-none tabular-nums tracking-[-0.03em] text-[clamp(2rem,2.6vw,3rem)]">
                {costToday != null ? `€${costToday.toFixed(2)}` : "—"}
              </div>
            </div>
            <div className={`text-right text-sm leading-relaxed ${muted}`}>
              <b className={strong}>{energyKwh != null ? energyKwh.toFixed(1) : "—"}</b> kWh
              <br />@ €{ENERGY_RATE}/kWh
            </div>
          </Panel>
        </div>

        {/* production timeline */}
        <Panel className="lg:[grid-area:timeline]">
          <div className="flex justify-between items-baseline mb-1 gap-3">
            <PanelLabel>Production timeline · last {TIMELINE_WINDOW_HOURS}h</PanelLabel>
            <span className={`text-sm tabular-nums ${muted}`}>{hhmm(timelineStart)} – now</span>
          </div>
          <ProductionTimeline events={events} start={timelineStart} now={now} />
        </Panel>

        {/* status log */}
        <Panel className="flex flex-col lg:[grid-area:log]">
          <div className="flex items-center justify-between">
            <PanelLabel>Status log</PanelLabel>
            <span className={`text-xs border border-gray-200 dark:border-[#2a3446] rounded-full px-3 py-0.5 ${muted}`}>Today · {todayEvents.length}</span>
          </div>
          {/* how often each status was logged today */}
          <div className="mt-3 flex flex-wrap gap-1.5">
            {statusCountRows(todayEvents).map(({ status, count }) => (
              <span
                key={status}
                className={`inline-flex items-center gap-1.5 rounded-full border border-gray-200 dark:border-[#2a3446] px-2.5 py-0.5 text-xs ${count ? "text-gray-700 dark:text-[#e6e9ef]" : muted}`}
              >
                <span className="w-2 h-2 rounded-full shrink-0" style={{ backgroundColor: machineStatusColor(status) }} />
                {machineStatusLabel({ status, comment: null })}
                <b className="tabular-nums font-semibold">{count}</b>
              </span>
            ))}
          </div>
          <div className="mt-3 min-h-0 overflow-y-auto">
            <table className="w-full text-[15px]">
              <thead>
                <tr className={`text-left text-xs uppercase tracking-[0.12em] border-b border-gray-200 dark:border-[#1f2837] ${muted}`}>
                  <th className="py-2 font-semibold">Status type</th>
                  <th className="py-2 font-semibold text-right">Timestamp</th>
                </tr>
              </thead>
              <tbody>
                {todayEvents.length === 0 ? (
                  <tr><td colSpan={2} className={`py-3 text-sm ${muted}`}>Nothing logged yet today.</td></tr>
                ) : (
                  todayEvents.slice(0, LOG_ROWS).map((e, i) => (
                    <tr key={e._id} className={`border-b border-gray-100 dark:border-[#1a2130] transition-colors duration-700 ${e._id === flashId ? "bg-blue-50 dark:bg-[#1c2a44]" : ""} ${i === 0 ? "font-semibold text-gray-900 dark:text-white" : "text-gray-700 dark:text-[#e6e9ef]"}`}>
                      <td className="py-2">
                        <span className="flex items-center gap-3">
                          <span className="w-2.5 h-2.5 rounded-full shrink-0" style={{ backgroundColor: machineStatusColor(e.status) }} />
                          {machineStatusLabel(e)}
                        </span>
                      </td>
                      <td className="py-2 text-right tabular-nums">{hhmmss(new Date(e.timestamp))}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </Panel>
      </div>
      {otherModal}
    </div>
  );
}
