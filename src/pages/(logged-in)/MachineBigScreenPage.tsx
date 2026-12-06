import { useCallback, useEffect, useMemo, useState } from "react";
import { Link, useLocation } from "react-router-dom";
import { useWebSocket } from "@/context/WebSocketContext";
import { fetchMachineById } from "@/lib/api/machineApi";
import { fetchCutting, fetchCycles } from "@/lib/api/metricsApi";
import { fetchPowerTimeseries } from "@/lib/api/readingWindowApi";
import {
  MACHINE_STATUS_OPTIONS,
  MachineStatus,
  MachineStatusEvent,
  fetchMachineStatusEvents,
  logMachineStatus,
  machineStatusColor,
  machineStatusLabel,
} from "@/lib/api/machineStatusEventsApi";
import ProductionTimeline from "@/lib/components/machine/ProductionTimeline";
import { Machine } from "@/lib/components/machineList/types";
import { toast } from "@/lib/hooks/use-toast";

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

function timeAgo(iso: string, now: Date) {
  const min = Math.max(0, Math.round((now.getTime() - new Date(iso).getTime()) / 60_000));
  if (min < 1) return "just now";
  if (min < 60) return `${min} min ago`;
  const h = Math.floor(min / 60);
  return `${h} h ${min % 60} min ago`;
}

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
    <svg className="flex-1 w-full min-h-[80px]" viewBox="0 0 200 40" preserveAspectRatio="none">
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
  const [saving, setSaving] = useState<MachineStatus | null>(null);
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

  const logStatus = async (status: MachineStatus) => {
    if (!machineId || saving) return;
    setSaving(status);
    try {
      const event = await logMachineStatus(machineId, status);
      setEvents((prev) => [event, ...prev.filter((e) => e._id !== event._id)]);
      toast({ title: `${machineStatusLabel(event)} logged`, description: `At ${hhmm(new Date(event.timestamp))}.` });
    } catch (err) {
      toast({
        title: "Could not log the status",
        description: err instanceof Error ? err.message : "Please try again.",
        variant: "destructive",
      });
    } finally {
      setSaving(null);
    }
  };

  // before the first live reading arrives, show the latest server value
  const shownValue = liveValue > 0 ? liveValue : history.length ? history[history.length - 1].v : 0;
  const todayStart = startOfToday().getTime();
  const todayEvents = events.filter((e) => new Date(e.timestamp).getTime() >= todayStart);
  const latest = todayEvents[0] ?? null;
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
    // lg and up: two columns; on screens at least 800px tall they fill the space below the 72px navbar without scrolling.
    <div className="min-h-[calc(100vh-72px)] [@media(min-width:1024px)_and_(min-height:800px)]:h-[calc(100vh-72px)] bg-gray-50 dark:bg-[#0b0f17] text-gray-900 dark:text-[#e6e9ef] flex flex-col gap-4 lg:gap-5 p-4 md:p-6 [@media(min-width:1024px)_and_(min-height:800px)]:overflow-hidden">
      {/* top bar */}
      <div className="flex items-center gap-x-4 gap-y-2 flex-wrap">
        <h1 className="text-[clamp(1.4rem,2.4vw,2.6rem)] font-extrabold tracking-tight">
          {machine?.name ?? <span className={`${muted} animate-pulse`}>Loading…</span>}
        </h1>
        <span className={`inline-flex items-center gap-2 px-3.5 py-1 rounded-full border text-sm font-bold tracking-[0.08em] ${stateStyle.pill}`}>
          <span className="w-2 h-2 rounded-full" style={{ backgroundColor: stateStyle.dot, boxShadow: `0 0 8px ${stateStyle.dot}` }} />
          {stateLabel}
        </span>
        <span className="flex-1" />
        <Link to={`/app/machine?machineId=${machineId}`} className={`text-xs underline hover:text-gray-900 dark:hover:text-white ${muted}`}>
          ← Exit big screen
        </Link>
        <span className={`text-sm ${muted}`}>{now.toLocaleDateString([], { weekday: "short", day: "numeric", month: "short" })}</span>
        <span className="text-[clamp(1.4rem,2.4vw,2.6rem)] font-bold tabular-nums">{hhmm(now)}</span>
      </div>
      {error && <p className="text-red-500 dark:text-red-400 text-sm">{error}</p>}

      <div className="grid grid-cols-1 gap-4 lg:gap-5 flex-1 min-h-0 lg:grid-cols-[1.6fr_1fr] lg:grid-rows-[1fr_auto_auto] lg:[grid-template-areas:'hero_buttons'_'kpis_log'_'timeline_log']">
        {/* live current / power */}
        <Panel className="grid grid-cols-1 sm:grid-cols-[auto_1fr] gap-4 sm:gap-8 lg:[grid-area:hero]">
          <div>
            <PanelLabel>{liveAmps != null ? "Live current" : "Live power"}</PanelLabel>
            <div className="mt-3 font-extrabold leading-none tabular-nums tracking-[-0.04em] text-[clamp(3.5rem,8vw,10rem)]">
              {shownValue > 0 ? shownValue.toFixed(1) : "—"}
              <span className={`ml-2 text-[0.36em] font-semibold tracking-normal ${muted}`}>{liveAmps != null ? "A" : "kW"}</span>
            </div>
            <div className={`mt-4 flex flex-wrap gap-x-6 gap-y-1 text-base ${muted}`}>
              {liveAmps != null && <span>Power <b className={strong}>{livePower > 0 ? `${livePower.toFixed(1)} kW` : "—"}</b></span>}
              {machine?.maxPowerConsumption ? <span>Max <b className={strong}>{machine.maxPowerConsumption} kW</b></span> : null}
              {livePower > 0 && <span>Cost now <b className={strong}>€{(livePower * ENERGY_RATE).toFixed(2)}/h</b></span>}
            </div>
          </div>
          <div className="flex flex-col min-h-[100px]">
            <Sparkline points={history} />
            <div className={`mt-1 flex justify-between text-xs tabular-nums ${muted}`}>
              <span>−10 min</span><span>−5 min</span><span>now</span>
            </div>
          </div>
        </Panel>

        {/* status buttons */}
        <Panel className="flex flex-col lg:[grid-area:buttons]">
          <PanelLabel>Log machine status</PanelLabel>
          <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-2 auto-rows-fr gap-2.5 mt-3 flex-1">
            {MACHINE_STATUS_OPTIONS.map((s, i) => {
              const color = machineStatusColor(s);
              const current = latest?.status === s;
              // the odd last button spans the row in the 2-column layouts
              const spanLast = i === MACHINE_STATUS_OPTIONS.length - 1 && MACHINE_STATUS_OPTIONS.length % 2 === 1;
              return (
                <button
                  key={s}
                  type="button"
                  disabled={saving !== null}
                  onClick={() => logStatus(s)}
                  className={`flex items-center justify-between gap-3 min-h-[3.75rem] lg:min-h-[3.25rem] px-5 rounded-xl border text-[clamp(1rem,1.4vw,1.6rem)] font-semibold text-left transition-all active:scale-[0.98] disabled:opacity-60 ${
                    spanLast ? "col-span-2 md:col-span-1 lg:col-span-2" : ""
                  } ${
                    current
                      ? "text-gray-900 dark:text-white"
                      : "border-gray-200 bg-white hover:bg-gray-50 hover:border-gray-300 dark:border-[#2a3446] dark:bg-[#1a2232] dark:hover:bg-[#202a3d] dark:hover:border-[#3a465c]"
                  }`}
                  style={current ? { borderColor: color, backgroundColor: `${color}1f`, boxShadow: `inset 0 0 0 1px ${color}` } : undefined}
                >
                  {saving === s ? "Logging…" : machineStatusLabel({ status: s, comment: null })}
                  <span className="w-4 h-4 rounded-full shrink-0" style={{ backgroundColor: color }} />
                </button>
              );
            })}
          </div>
          <p className={`mt-3 text-base ${muted}`}>
            {latest ? (
              <>Last: <b className={strong}>{machineStatusLabel(latest)}</b> · {timeAgo(latest.timestamp, now)}</>
            ) : (
              "No status logged today."
            )}
          </p>
        </Panel>

        {/* cycles + energy cost */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 lg:gap-5 lg:[grid-area:kpis]">
          <Panel className="flex items-end justify-between gap-4">
            <div>
              <PanelLabel>Cycles · today</PanelLabel>
              <div className="mt-2 font-extrabold leading-none tabular-nums tracking-[-0.03em] text-[clamp(2.5rem,3.8vw,4.5rem)]">
                {cycles ?? "—"}
              </div>
            </div>
            <div className={`text-right text-base leading-relaxed ${muted}`}>
              Cycle time <b className={strong}>{cycleTimeS != null ? `${cycleTimeS} s` : "—"}</b>
            </div>
          </Panel>
          <Panel className="flex items-end justify-between gap-4">
            <div>
              <PanelLabel>Energy cost · today</PanelLabel>
              <div className="mt-2 font-extrabold leading-none tabular-nums tracking-[-0.03em] text-[clamp(2.5rem,3.8vw,4.5rem)]">
                {costToday != null ? `€${costToday.toFixed(2)}` : "—"}
              </div>
            </div>
            <div className={`text-right text-base leading-relaxed ${muted}`}>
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
          <div className="mt-3 min-h-0 overflow-y-auto">
            <table className="w-full text-[clamp(1rem,1.2vw,1.4rem)]">
              <thead>
                <tr className={`text-left text-xs uppercase tracking-[0.12em] border-b border-gray-200 dark:border-[#1f2837] ${muted}`}>
                  <th className="py-2 font-semibold">Status type</th>
                  <th className="py-2 font-semibold text-right">Timestamp</th>
                </tr>
              </thead>
              <tbody>
                {todayEvents.length === 0 ? (
                  <tr><td colSpan={2} className={`py-3 text-base ${muted}`}>Nothing logged yet today.</td></tr>
                ) : (
                  todayEvents.slice(0, LOG_ROWS).map((e, i) => (
                    <tr key={e._id} className={`border-b border-gray-100 dark:border-[#1a2130] ${i === 0 ? "font-semibold text-gray-900 dark:text-white" : "text-gray-700 dark:text-[#e6e9ef]"}`}>
                      <td className="py-2.5">
                        <span className="flex items-center gap-3">
                          <span className="w-3 h-3 rounded-full shrink-0" style={{ backgroundColor: machineStatusColor(e.status) }} />
                          {machineStatusLabel(e)}
                        </span>
                      </td>
                      <td className="py-2.5 text-right tabular-nums">{hhmmss(new Date(e.timestamp))}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </Panel>
      </div>
    </div>
  );
}
