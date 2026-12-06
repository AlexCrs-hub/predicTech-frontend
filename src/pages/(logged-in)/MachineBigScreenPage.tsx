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
    return <div className="flex-1 flex items-center justify-center text-sm text-[#8a93a6]">Waiting for live data…</div>;
  }
  const max = Math.max(...visible.map((p) => p.v), 0.1) * 1.1;
  const x = (t: number) => ((t - (now - SPARK_WINDOW_MS)) / SPARK_WINDOW_MS) * 200;
  const y = (v: number) => 40 - (v / max) * 38;
  const line = visible.map((p, i) => `${i ? "L" : "M"}${x(p.t).toFixed(1)},${y(p.v).toFixed(1)}`).join(" ");
  const area = `${line} L${x(visible[visible.length - 1].t).toFixed(1)},40 L${x(visible[0].t).toFixed(1)},40Z`;
  return (
    <svg className="flex-1 w-full min-h-[90px]" viewBox="0 0 200 40" preserveAspectRatio="none">
      <defs>
        <linearGradient id="bs-spark" x1="0" x2="0" y1="0" y2="1">
          <stop offset="0" stopColor="#3b82f6" stopOpacity=".45" />
          <stop offset="1" stopColor="#3b82f6" stopOpacity="0" />
        </linearGradient>
      </defs>
      <path d={area} fill="url(#bs-spark)" />
      <path d={line} fill="none" stroke="#60a5fa" strokeWidth="2.5" vectorEffect="non-scaling-stroke" strokeLinejoin="round" />
    </svg>
  );
}

function Panel({ children, className = "" }: { children: React.ReactNode; className?: string }) {
  return <div className={`rounded-2xl border border-[#1f2837] bg-[#131a26] p-5 min-h-0 ${className}`}>{children}</div>;
}

function PanelLabel({ children }: { children: React.ReactNode }) {
  return <p className="text-xs font-semibold uppercase tracking-[0.14em] text-[#8a93a6]">{children}</p>;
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
    ? { pill: "bg-[#0f2e1d] text-[#4ade80] border-[#1d5c38]", dot: "#4ade80" }
    : isIdle
    ? { pill: "bg-[#2e2510] text-[#fbbf24] border-[#5c4a1d]", dot: "#fbbf24" }
    : { pill: "bg-[#1f2430] text-[#8a93a6] border-[#2a3446]", dot: "#64748b" };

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

  if (!machineId) {
    return (
      <div className="min-h-screen bg-[#0b0f17] text-[#e6e9ef] p-8">
        No machine selected. <Link to="/app" className="underline">Choose a machine</Link>.
      </div>
    );
  }

  return (
    // forced dark: the timeline uses dark: variants
    <div className="dark">
      {/* fills the screen below the 72px navbar; on large screens nothing scrolls */}
      <div className="min-h-[calc(100vh-72px)] xl:h-[calc(100vh-72px)] bg-[#0b0f17] text-[#e6e9ef] flex flex-col gap-5 p-6 xl:overflow-hidden">
        {/* top bar */}
        <div className="flex items-center gap-4 flex-wrap">
          <h1 className="text-[clamp(1.5rem,2.4vw,2.6rem)] font-extrabold tracking-tight">
            {machine?.name ?? <span className="text-[#8a93a6] animate-pulse">Loading…</span>}
          </h1>
          <span className={`inline-flex items-center gap-2 px-3.5 py-1 rounded-full border text-sm font-bold tracking-[0.08em] ${stateStyle.pill}`}>
            <span className="w-2 h-2 rounded-full" style={{ backgroundColor: stateStyle.dot, boxShadow: `0 0 10px ${stateStyle.dot}` }} />
            {stateLabel}
          </span>
          <span className="flex-1" />
          <Link to={`/app/machine?machineId=${machineId}`} className="text-xs text-[#8a93a6] hover:text-white underline">
            ← Exit big screen
          </Link>
          <span className="text-sm text-[#8a93a6]">{now.toLocaleDateString([], { weekday: "short", day: "numeric", month: "short" })}</span>
          <span className="text-[clamp(1.5rem,2.4vw,2.6rem)] font-bold tabular-nums">{hhmm(now)}</span>
        </div>
        {error && <p className="text-red-400 text-sm">{error}</p>}

        <div className="grid grid-cols-1 xl:grid-cols-[1.65fr_1fr] gap-5 flex-1 min-h-0">
          {/* left: live load, cycles + cost, timeline */}
          <div className="grid grid-rows-[1fr_auto_auto] gap-5 min-h-0">
            <Panel className="grid grid-cols-1 md:grid-cols-[auto_1fr] gap-8">
              <div>
                <PanelLabel>{liveAmps != null ? "Live current" : "Live power"}</PanelLabel>
                <div className="mt-3 font-extrabold leading-none tabular-nums tracking-[-0.04em] text-[clamp(4rem,8.5vw,10rem)]">
                  {shownValue > 0 ? shownValue.toFixed(1) : "—"}
                  <span className="ml-2 text-[0.36em] font-semibold text-[#8a93a6] tracking-normal">{liveAmps != null ? "A" : "kW"}</span>
                </div>
                <div className="mt-4 flex gap-6 text-base text-[#8a93a6]">
                  {liveAmps != null && <span>Power <b className="text-[#e6e9ef] font-semibold">{livePower > 0 ? `${livePower.toFixed(1)} kW` : "—"}</b></span>}
                  {machine?.maxPowerConsumption ? <span>Max <b className="text-[#e6e9ef] font-semibold">{machine.maxPowerConsumption} kW</b></span> : null}
                  {livePower > 0 && <span>Cost now <b className="text-[#e6e9ef] font-semibold">€{(livePower * ENERGY_RATE).toFixed(2)}/h</b></span>}
                </div>
              </div>
              <div className="flex flex-col min-h-0">
                <Sparkline points={history} />
                <div className="mt-1 flex justify-between text-xs text-[#8a93a6] tabular-nums">
                  <span>−10 min</span><span>−5 min</span><span>now</span>
                </div>
              </div>
            </Panel>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
              <Panel className="flex items-end justify-between gap-4">
                <div>
                  <PanelLabel>Cycles · today</PanelLabel>
                  <div className="mt-2 font-extrabold leading-none tabular-nums tracking-[-0.03em] text-[clamp(2.5rem,3.8vw,4.5rem)]">
                    {cycles ?? "—"}
                  </div>
                </div>
                <div className="text-right text-base text-[#8a93a6] leading-relaxed">
                  Cycle time <b className="text-[#e6e9ef] font-semibold">{cycleTimeS != null ? `${cycleTimeS} s` : "—"}</b>
                </div>
              </Panel>
              <Panel className="flex items-end justify-between gap-4">
                <div>
                  <PanelLabel>Energy cost · today</PanelLabel>
                  <div className="mt-2 font-extrabold leading-none tabular-nums tracking-[-0.03em] text-[clamp(2.5rem,3.8vw,4.5rem)]">
                    {costToday != null ? `€${costToday.toFixed(2)}` : "—"}
                  </div>
                </div>
                <div className="text-right text-base text-[#8a93a6] leading-relaxed">
                  <b className="text-[#e6e9ef] font-semibold">{energyKwh != null ? energyKwh.toFixed(1) : "—"}</b> kWh
                  <br />@ €{ENERGY_RATE}/kWh
                </div>
              </Panel>
            </div>

            <Panel>
              <div className="flex justify-between items-baseline mb-1">
                <PanelLabel>Production timeline · last {TIMELINE_WINDOW_HOURS}h</PanelLabel>
                <span className="text-sm text-[#8a93a6] tabular-nums">{hhmm(timelineStart)} – now</span>
              </div>
              <ProductionTimeline events={events} start={timelineStart} now={now} />
            </Panel>
          </div>

          {/* right: status buttons + log */}
          <div className="grid grid-rows-[auto_1fr] gap-5 min-h-0">
            <Panel>
              <PanelLabel>Log machine status</PanelLabel>
              <div className="grid grid-cols-2 gap-3 mt-4">
                {MACHINE_STATUS_OPTIONS.map((s, i) => {
                  const current = latest?.status === s;
                  return (
                    <button
                      key={s}
                      type="button"
                      disabled={saving !== null}
                      onClick={() => logStatus(s)}
                      className={`flex items-center justify-between gap-3 h-[clamp(3.5rem,5vw,5.5rem)] px-5 rounded-xl border text-[clamp(1rem,1.4vw,1.6rem)] font-semibold text-left transition-all active:scale-[0.98] disabled:opacity-60 ${
                        i === MACHINE_STATUS_OPTIONS.length - 1 && MACHINE_STATUS_OPTIONS.length % 2 === 1 ? "col-span-2" : ""
                      } ${
                        current
                          ? "border-[#0ea5e9] bg-[#10283a] shadow-[inset_0_0_0_1px_#0ea5e9]"
                          : "border-[#2a3446] bg-[#1a2232] hover:bg-[#202a3d] hover:border-[#3a465c]"
                      }`}
                      style={current ? { borderColor: machineStatusColor(s), boxShadow: `inset 0 0 0 1px ${machineStatusColor(s)}` } : undefined}
                    >
                      {saving === s ? "Logging…" : machineStatusLabel({ status: s, comment: null })}
                      <span className="w-4 h-4 rounded-full shrink-0" style={{ backgroundColor: machineStatusColor(s) }} />
                    </button>
                  );
                })}
              </div>
              <p className="mt-4 text-base text-[#8a93a6]">
                {latest ? (
                  <>Last: <b className="text-[#e6e9ef]">{machineStatusLabel(latest)}</b> · {timeAgo(latest.timestamp, now)}</>
                ) : (
                  "No status logged today."
                )}
              </p>
            </Panel>

            <Panel className="flex flex-col">
              <div className="flex items-center justify-between">
                <PanelLabel>Status log</PanelLabel>
                <span className="text-xs text-[#8a93a6] border border-[#2a3446] rounded-full px-3 py-0.5">Today · {todayEvents.length}</span>
              </div>
              <table className="w-full mt-3 text-[clamp(1rem,1.2vw,1.4rem)]">
                <thead>
                  <tr className="text-left text-xs uppercase tracking-[0.12em] text-[#8a93a6] border-b border-[#1f2837]">
                    <th className="py-2 font-semibold">Status type</th>
                    <th className="py-2 font-semibold text-right">Timestamp</th>
                  </tr>
                </thead>
                <tbody>
                  {todayEvents.length === 0 ? (
                    <tr><td colSpan={2} className="py-3 text-base text-[#8a93a6]">Nothing logged yet today.</td></tr>
                  ) : (
                    todayEvents.slice(0, LOG_ROWS).map((e, i) => (
                      <tr key={e._id} className={`border-b border-[#1a2130] ${i === 0 ? "text-white font-semibold" : ""}`}>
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
            </Panel>
          </div>
        </div>
      </div>
    </div>
  );
}
