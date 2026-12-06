import { useState, useEffect } from "react";
import { Link } from "react-router-dom";
import { useNotifications, Report, ReportStatus } from "@/context/NotificationContext";
import { fetchAllMachines } from "@/lib/api/machineApi";
import { Machine } from "@/lib/components/machineList/types";
import { getMachineUtilization } from "@/lib/utils/machineSimulation";
import { useWebSocket } from "@/context/WebSocketContext";
import { downloadCsv } from "@/lib/utils/exportCsv";
import { fetchUtilization, fetchCycles, fetchCutting, fetchDowntimeHours, toPeriod } from "@/lib/api/metricsApi";
import { fetchDowntimeBreakdown, formatDuration, DowntimeBreakdown } from "@/lib/api/downtimeRecordsApi";
import {
  BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip,
  ResponsiveContainer, Cell, LineChart, Line,
} from "recharts";
import { Download } from "lucide-react";
import {
  MachineStatusEvent, fetchMachineStatusEvents, machineStatusColor, machineStatusLabel, statusTimeTotals,
} from "@/lib/api/machineStatusEventsApi";

// ── Period options ────────────────────────────────────────────────────────────
const PERIODS = [
  { label: "1 day",   hours: 24   },
  { label: "7 days",  hours: 168  },
  { label: "1 month", hours: 720  },
] as const;
type Period = typeof PERIODS[number];

// ── Cost chart periods ────────────────────────────────────────────────────────
const COST_PERIODS = [
  { label: "1 day",   days: 1  },
  { label: "7 days",  days: 7  },
  { label: "1 month", days: 30 },
] as const;
type CostPeriod = typeof COST_PERIODS[number];

// ── Per-machine real metrics (fetched after machine list loads) ───────────────
type MachineMetric = {
  utilization: number;
  cycles: number;
  cuttingHours: number;
  cuttingPct: number;
  downtimeHours: number;
};

function buildCostData(machines: Machine[], days: number): { date: string; cost: number }[] {
  const today = new Date();
  return Array.from({ length: days }, (_, i) => {
    const d = new Date(today);
    d.setDate(today.getDate() - (days - 1 - i));
    const label = days === 1
      ? d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
      : d.toLocaleDateString([], { month: "short", day: "numeric" });
    // deterministic daily cost: sum utilisation-based kWh per machine
    const dailyCost = machines.reduce((sum, m) => {
      const u = getMachineUtilization(m._id);
      // seed per machine+day so values are stable but vary by day
      const seed = (u.runtimePct + i * 3 + m._id.charCodeAt(0)) % 20;
      const kwhDay = (u.runtimePct / 100) * (m.maxPowerConsumption ?? 10) * 24 * (0.85 + seed * 0.01);
      return sum + kwhDay * ENERGY_RATE;
    }, 0);
    return { date: label, cost: +dailyCost.toFixed(2) };
  });
}

// Short x-axis labels for the time breakdown chart (the tooltip shows the full name)
const SHORT_STATUS_LABEL: Record<string, string> = {
  "Waiting for blocks": "Waiting",
};

// Downtime detected from the current: one record per stop (current below the machine's
// downtime threshold). Reasons are not logged any more, so stops are only split by length.
type DowntimeSummary = { totalMs: number; stops: number; long: { ms: number; count: number }; micro: { ms: number; count: number } };

function summarizeDowntime(b: DowntimeBreakdown | null | undefined): DowntimeSummary {
  const empty = { totalMs: 0, stops: 0, long: { ms: 0, count: 0 }, micro: { ms: 0, count: 0 } };
  if (!b || !Array.isArray(b.reasons)) return empty;
  const micro = b.reasons.find((r) => r.reason === "micro_stop") ?? { ms: 0, count: 0 };
  // stops of 5 min or more: the old "unreported" bucket plus any reason logged in the past
  const long = b.reasons
    .filter((r) => r.reason !== "micro_stop")
    .reduce((acc, r) => ({ ms: acc.ms + r.ms, count: acc.count + r.count }), { ms: b.unreported?.ms ?? 0, count: b.unreported?.count ?? 0 });
  return { totalMs: b.totalMs, stops: long.count + micro.count, long, micro: { ms: micro.ms, count: micro.count } };
}

const ENERGY_RATE = 0.15; // €/kWh

// ── Report card helpers ───────────────────────────────────────────────────────
const STATUS_LABEL: Record<ReportStatus, string> = {
  new: "New",
  in_progress: "In Progress",
  needs_more_time: "Needs More Time",
  fixed: "Fixed",
};

const STATUS_BADGE: Record<ReportStatus, string> = {
  new:             "bg-gray-100 dark:bg-zinc-800 text-gray-600 dark:text-zinc-400 border-gray-300 dark:border-zinc-600",
  in_progress:     "bg-blue-100 dark:bg-blue-900/30 text-blue-700 dark:text-blue-400 border-blue-300 dark:border-blue-700",
  needs_more_time: "bg-orange-100 dark:bg-orange-900/30 text-orange-700 dark:text-orange-400 border-orange-300 dark:border-orange-700",
  fixed:           "bg-green-100 dark:bg-green-900/30 text-green-700 dark:text-green-400 border-green-300 dark:border-green-700",
};

const BORDER_ACCENT: Record<ReportStatus, string> = {
  new:             "border-l-gray-400 dark:border-l-zinc-600",
  in_progress:     "border-l-blue-500",
  needs_more_time: "border-l-orange-500",
  fixed:           "border-l-green-500",
};

function CompactReportCard({ report }: { report: Report }) {
  return (
    <Link to="/app/reports">
      <div className={`rounded-md border border-gray-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 shadow-sm overflow-hidden hover:shadow-md transition-shadow flex border-l-4 ${BORDER_ACCENT[report.status]}`}>
        <div className="flex flex-col px-3 py-2 flex-1 min-w-0">
          <div className="flex items-center justify-between gap-2">
            <span className="font-semibold text-sm text-gray-900 dark:text-zinc-100 truncate">
              {report.sensorName} — {report.machineName}
            </span>
            <span className={`text-xs font-semibold px-2 py-0.5 rounded-full border shrink-0 ${STATUS_BADGE[report.status]}`}>
              {STATUS_LABEL[report.status]}
            </span>
          </div>
          <span className="text-xs text-gray-500 dark:text-zinc-500 mt-0.5 truncate">{report.comment}</span>
        </div>
      </div>
    </Link>
  );
}

function SectionHeading({ children }: { children: React.ReactNode }) {
  return (
    <h2 className="text-[11px] font-semibold uppercase tracking-widest text-gray-400 dark:text-zinc-500">
      {children}
    </h2>
  );
}

function ExportBtn({ onClick }: { onClick: () => void }) {
  return (
    <button
      onClick={onClick}
      className="flex items-center gap-1 text-xs text-gray-400 dark:text-zinc-500 hover:text-blue-600 dark:hover:text-blue-400 transition-colors px-2 py-1 rounded border border-gray-200 dark:border-zinc-700 hover:border-blue-300 dark:hover:border-blue-700"
    >
      <Download className="size-3" />
      Export
    </button>
  );
}

// ── KPI tile ─────────────────────────────────────────────────────────────────
function KpiTile({
  label, value, sub, accent,
}: { label: string; value: string; sub?: string; accent?: string }) {
  return (
    <div className="rounded-xl border border-gray-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 shadow-sm px-5 py-4 flex flex-col gap-1">
      <span className="text-[10px] font-semibold uppercase tracking-widest text-gray-400 dark:text-zinc-500">
        {label}
      </span>
      <span className={`text-2xl font-extrabold leading-none ${accent ?? "text-gray-900 dark:text-zinc-50"}`}>
        {value}
      </span>
      {sub && <span className="text-xs text-gray-400 dark:text-zinc-500">{sub}</span>}
    </div>
  );
}

// ── Insights ─────────────────────────────────────────────────────────────────
type InsightType = "warning" | "good" | "info";
type Insight = { text: string; type: InsightType };

const INSIGHT_STYLE: Record<InsightType, { bar: string; dot: string; text: string }> = {
  warning: { bar: "bg-amber-50 dark:bg-amber-900/20 border-amber-200 dark:border-amber-800", dot: "bg-amber-400", text: "text-amber-700 dark:text-amber-400" },
  good:    { bar: "bg-green-50 dark:bg-green-900/20 border-green-200 dark:border-green-800",   dot: "bg-green-500",  text: "text-green-700 dark:text-green-400"  },
  info:    { bar: "bg-blue-50 dark:bg-blue-900/20 border-blue-200 dark:border-blue-800",       dot: "bg-blue-400",  text: "text-blue-700 dark:text-blue-400"    },
};

function InsightBar({ insights }: { insights: Insight[] }) {
  if (insights.length === 0) return null;
  return (
    <div className="flex flex-col gap-1.5 mt-1">
      {insights.map((ins, i) => {
        const s = INSIGHT_STYLE[ins.type];
        return (
          <div key={i} className={`flex items-start gap-2 rounded-lg border px-3 py-2 ${s.bar}`}>
            <span className={`mt-1.5 w-1.5 h-1.5 rounded-full shrink-0 ${s.dot}`} />
            <span className={`text-xs leading-snug ${s.text}`}>{ins.text}</span>
          </div>
        );
      })}
    </div>
  );
}

// ── Page ─────────────────────────────────────────────────────────────────────
export default function OverviewPage() {
  const [machines, setMachines] = useState<Machine[]>([]);
  const [machineMetrics, setMachineMetrics] = useState<Record<string, MachineMetric>>({});
  const [machineStatus, setMachineStatus] = useState<"loading" | "ok" | "auth" | "empty" | "error">("loading");
  const [period, setPeriod] = useState<Period>(PERIODS[0]);
  const [selectedMachine, setSelectedMachine] = useState<string>("all");
  const [costPeriod, setCostPeriod] = useState<CostPeriod>(COST_PERIODS[1]);
  const [statusEvents, setStatusEvents] = useState<Record<string, MachineStatusEvent[]>>({});
  const [dtByMachine, setDtByMachine] = useState<Record<string, DowntimeSummary>>({});
  const [dtStatus, setDtStatus] = useState<"loading" | "ok" | "error">("loading");
  const [statusLoad, setStatusLoad] = useState<"loading" | "ok" | "error">("loading");
  const { reports } = useNotifications();
  const { liveKw } = useWebSocket();

  useEffect(() => {
    fetchAllMachines()
      .then((res) => {
        if (res?.message === "You need to Login") { setMachineStatus("auth"); return; }
        const list = Array.isArray(res?.machines) ? res.machines : [];
        setMachines(list);
        setMachineStatus(list.length > 0 ? "ok" : "empty");
      })
      .catch(() => setMachineStatus("error"));
  }, []);

  // Fetch real per-machine metrics (intercepted in demo mode)
  useEffect(() => {
    if (machines.length === 0) return;
    Promise.all(
      machines.map(async (m) => {
        const [util, cyc, cut, dt] = await Promise.allSettled([
          fetchUtilization(m._id, "day"),
          fetchCycles(m._id, "day"),
          fetchCutting(m._id, "day"),
          fetchDowntimeHours(m._id, "day"),
        ]);
        const sim = getMachineUtilization(m._id);
        return {
          id: m._id,
          utilization:  util.status === "fulfilled" ? util.value.utilizationPercentage : sim.runtimePct,
          cycles:       cyc.status  === "fulfilled" ? cyc.value.cycles                : sim.cycles,
          cuttingHours: cut.status  === "fulfilled" ? cut.value.cuttingHours          : 0,
          cuttingPct:   cut.status  === "fulfilled" ? cut.value.cuttingPercentage     : sim.cuttingPct,
          downtimeHours:dt.status   === "fulfilled" ? dt.value.downtimeHours          : 0,
        };
      })
    ).then((results) => {
      setMachineMetrics(Object.fromEntries(results.map((r) => [r.id, r])));
    });
  }, [machines]);

  // Logged machine statuses of every machine for the selected period (time breakdown chart)
  useEffect(() => {
    if (machines.length === 0) return;
    let cancelled = false;
    setStatusLoad("loading");
    Promise.allSettled(
      machines.map((m) => fetchMachineStatusEvents(m._id, period.hours).then((list) => [m._id, list] as const)),
    ).then((results) => {
      if (cancelled) return;
      const byMachine: Record<string, MachineStatusEvent[]> = {};
      for (const r of results) {
        if (r.status === "fulfilled") byMachine[r.value[0]] = Array.isArray(r.value[1]) ? r.value[1] : [];
      }
      setStatusEvents(byMachine);
      setStatusLoad(results.every((r) => r.status === "rejected") ? "error" : "ok");
    });
    return () => { cancelled = true; };
  }, [machines, period.hours]);

  // Downtime from the current, per machine, for the selected period
  useEffect(() => {
    if (machines.length === 0) return;
    let cancelled = false;
    setDtStatus("loading");
    Promise.allSettled(
      machines.map((m) => fetchDowntimeBreakdown(toPeriod(period.hours), m._id).then((b) => [m._id, summarizeDowntime(b)] as const)),
    ).then((results) => {
      if (cancelled) return;
      const byMachine: Record<string, DowntimeSummary> = {};
      for (const r of results) if (r.status === "fulfilled") byMachine[r.value[0]] = r.value[1];
      setDtByMachine(byMachine);
      setDtStatus(results.every((r) => r.status === "rejected") ? "error" : "ok");
    });
    return () => { cancelled = true; };
  }, [machines, period.hours]);

  const activeReports = reports.filter((r) => r.status !== "fixed");

  const leaderboard = [...machines]
    .map((m) => {
      const real = machineMetrics[m._id];
      const sim  = getMachineUtilization(m._id);
      return {
        ...m,
        utilPct:    real?.utilization ?? sim.runtimePct,
        cuttingPct: real?.cuttingPct  ?? sim.cuttingPct,
        cycles:     real?.cycles      ?? sim.cycles,
      };
    })
    .sort((a, b) => b.utilPct - a.utilPct);

  const sourceMachines =
    selectedMachine === "all"
      ? machines
      : machines.filter((m) => m._id === selectedMachine);

  // time in each logged status, summed over the selected machines
  const chartData = statusTimeTotals(
    sourceMachines.map((m) => statusEvents[m._id] ?? []),
    Date.now(),
  ).map(({ status, ms, count }) => ({
    name: machineStatusLabel({ status, comment: null }),
    value: +(ms / 3_600_000).toFixed(1),
    count,
    color: machineStatusColor(status),
  }));
  const loggedCount = chartData.reduce((n, d) => n + d.count, 0);

  // Power & cost KPIs — fall back to simulated values when WebSocket is silent
  const wsKwTotal = machines.reduce((sum: number, m: Machine) => sum + (liveKw[m._id] || 0), 0);
  const totalKw = wsKwTotal > 0
    ? wsKwTotal
    : machines.reduce((sum: number, m: Machine) => {
        const u = getMachineUtilization(m._id);
        return sum + +(((u.runtimePct / 100) * (m.maxPowerConsumption ?? 10) * 0.75).toFixed(1));
      }, 0);
  const hourlyCostEur = totalKw * ENERGY_RATE;
  const dailyCostEur  = hourlyCostEur * 24;

  const costData = buildCostData(machines, costPeriod.days);
  const totalCostInPeriod = costData.reduce((s, d) => s + d.cost, 0);

  // Export helpers
  const exportCostChart = () => {
    downloadCsv(`energy_cost_${costPeriod.days}d.csv`, [
      ["Date", "Cost (EUR)"],
      ...costData.map((d) => [d.date, d.cost]),
    ]);
  };

  const exportTimeBreakdown = () => {
    downloadCsv("time_breakdown.csv", [
      ["Status", "Hours", "Times logged"],
      ...chartData.map((d) => [d.name, d.value, d.count]),
    ]);
  };

  const exportLeaderboard = () => {
    downloadCsv("utilization_leaderboard.csv", [
      ["Machine", "Runtime %", "Cutting %", "Cycles"],
      ...leaderboard.map((m) => [m.name, m.utilPct.toFixed(1), m.cuttingPct.toFixed(1), m.cycles]),
    ]);
  };

  // downtime for the machine(s) picked in the time breakdown
  const dtSource = sourceMachines.map((m) => ({ machine: m, dt: dtByMachine[m._id] })).filter((x) => x.dt);
  const dtTotal = dtSource.reduce<DowntimeSummary>(
    (acc, { dt }) => ({
      totalMs: acc.totalMs + dt.totalMs,
      stops: acc.stops + dt.stops,
      long: { ms: acc.long.ms + dt.long.ms, count: acc.long.count + dt.long.count },
      micro: { ms: acc.micro.ms + dt.micro.ms, count: acc.micro.count + dt.micro.count },
    }),
    { totalMs: 0, stops: 0, long: { ms: 0, count: 0 }, micro: { ms: 0, count: 0 } },
  );
  const dtPct = (ms: number) => (dtTotal.totalMs > 0 ? Math.round((ms / dtTotal.totalMs) * 100) : 0);
  const dtRows = [
    { key: "long", name: "Stops ≥ 5 min", color: "#f97316", ...dtTotal.long },
    { key: "micro", name: "Micro stops", color: "#eab308", ...dtTotal.micro },
  ];
  const dtMachines = dtSource
    .filter(({ dt }) => dt.totalMs > 0)
    .sort((a, b) => b.dt.totalMs - a.dt.totalMs);
  const dtMachineMax = Math.max(1, ...dtMachines.map(({ dt }) => dt.totalMs));
  const selectedMachineName = selectedMachine === "all"
    ? "all machines"
    : machines.find((m) => m._id === selectedMachine)?.name ?? "selected machine";

  const exportDowntime = () => {
    downloadCsv("downtime.csv", [
      ["Machine", "Downtime (min)", "Stops", "Stops >= 5 min", "Micro stops"],
      ...dtSource.map(({ machine, dt }) => [machine.name, Math.round(dt.totalMs / 60000), dt.stops, dt.long.count, dt.micro.count]),
    ]);
  };

  const downtimeInsights: Insight[] = [];
  if (dtTotal.totalMs > 0) {
    if (dtTotal.micro.count >= 20)
      downtimeInsights.push({ text: `${dtTotal.micro.count} micro stops under 5 min add up to ${formatDuration(dtTotal.micro.ms)} — frequent short stops are worth a look`, type: "warning" });
    if (dtMachines.length >= 2 && dtMachines[0].dt.totalMs / dtTotal.totalMs > 0.5)
      downtimeInsights.push({ text: `${dtMachines[0].machine.name} accounts for ${dtPct(dtMachines[0].dt.totalMs)}% of the downtime`, type: "info" });
  }

  // ── Insights computation ──────────────────────────────────────────────────
  // shares of the logged time
  const loggedH = chartData.reduce((h, d) => h + d.value, 0);
  const pctOf = (name: string) => (loggedH > 0 ? ((chartData.find((d) => d.name === name)?.value ?? 0) / loggedH) * 100 : 0);
  const cPct = pctOf("Cutting");
  const iPct = pctOf("Idle");
  const wPct = pctOf("Waiting for blocks");
  const mPct = pctOf("Maintenance");

  const timeInsights: Insight[] = [];
  if (loggedH > 0) {
    if (cPct > 55) timeInsights.push({ text: `Cutting ${cPct.toFixed(0)}% of the logged time — excellent throughput`, type: "good" });
    if (wPct > 15) timeInsights.push({ text: `Waiting for blocks ${wPct.toFixed(0)}% of the logged time — check the material supply`, type: "warning" });
    if (iPct > 25) timeInsights.push({ text: `Idle ${iPct.toFixed(0)}% of the logged time — consider optimizing shift scheduling`, type: "warning" });
    if (mPct > 10) timeInsights.push({ text: `Maintenance ${mPct.toFixed(0)}% of the logged time — preventive maintenance may reduce this`, type: "warning" });
  }

  const leaderboardInsights: Insight[] = (() => {
    if (leaderboard.length === 0) return [];
    const ins: Insight[] = [];
    const avg   = leaderboard.reduce((s, m) => s + m.utilPct, 0) / leaderboard.length;
    const worst = leaderboard[leaderboard.length - 1];
    const best  = leaderboard[0];
    const spread = best.utilPct - worst.utilPct;

    if (worst.utilPct < 40)
      ins.push({ text: `${worst.name} has low utilization (${worst.utilPct}%) — consider rebalancing load`, type: "warning" });
    else if (leaderboard.every((m) => m.utilPct >= 65))
      ins.push({ text: `All machines above 65% utilization — fleet is operating efficiently`, type: "good" });

    if (avg > 82)
      ins.push({ text: `Fleet average utilization is ${avg.toFixed(0)}% — monitor for overloading`, type: "warning" });
    else if (avg >= 60 && avg <= 82)
      ins.push({ text: `Fleet average utilization is ${avg.toFixed(0)}% — healthy balance`, type: "good" });

    if (spread > 35 && leaderboard.length > 1)
      ins.push({ text: `${best.name} (${best.utilPct}%) vs ${worst.name} (${worst.utilPct}%) — large utilization gap, consider rebalancing`, type: "info" });

    return ins;
  })();

  return (
    <div className="w-full p-6 flex flex-col gap-6 bg-gray-50 dark:bg-zinc-950 min-h-screen">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-bold text-gray-900 dark:text-zinc-50">Overview</h1>
        <div className="flex items-center gap-3">
          <div className="flex rounded-md border border-gray-200 dark:border-zinc-700 overflow-hidden">
            {PERIODS.map((p) => (
              <button
                key={p.label}
                className={`px-3 py-1.5 text-sm transition-colors ${
                  period.label === p.label
                    ? "bg-gray-900 dark:bg-zinc-100 text-white dark:text-zinc-900 font-medium"
                    : "bg-white dark:bg-zinc-900 text-gray-600 dark:text-zinc-400 hover:bg-gray-50 dark:hover:bg-zinc-800"
                }`}
                onClick={() => setPeriod(p)}
              >
                {p.label}
              </button>
            ))}
          </div>
          <Link to="/app/bigscreen" className="text-xs text-blue-600 dark:text-blue-400 hover:underline">
            Big screen →
          </Link>
        </div>
      </div>

      {/* ── status banners ── */}
      {machineStatus === "loading" && (
        <p className="text-sm text-gray-400 dark:text-zinc-500 animate-pulse">Loading machines…</p>
      )}
      {machineStatus === "auth" && (
        <div className="rounded-xl border border-amber-200 dark:border-amber-800 bg-amber-50 dark:bg-amber-900/20 px-5 py-3 text-sm text-amber-700 dark:text-amber-400">
          Session expired — please <a href="/login" className="underline font-semibold">log in again</a> to see live data.
        </div>
      )}
      {machineStatus === "error" && (
        <div className="rounded-xl border border-red-200 dark:border-red-800 bg-red-50 dark:bg-red-900/20 px-5 py-3 text-sm text-red-700 dark:text-red-400">
          Could not reach the server — check that the backend is running on port 8081.
        </div>
      )}
      {machineStatus === "empty" && (
        <div className="rounded-xl border border-gray-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-5 py-3 text-sm text-gray-500 dark:text-zinc-400">
          No machines found for this account. Add a machine to start seeing data.
        </div>
      )}

      {/* ── KPI tiles ── */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        <KpiTile
          label="Machines"
          value={String(machines.length)}
          sub={`${activeReports.length} open ticket${activeReports.length !== 1 ? "s" : ""}`}
        />
        <KpiTile
          label="Live Power"
          value={totalKw > 0 ? `${totalKw.toFixed(1)} kW` : "— kW"}
          sub="total across all machines"
          accent="text-blue-600 dark:text-blue-400"
        />
        <KpiTile
          label="Est. Hourly Cost"
          value={hourlyCostEur > 0 ? `€${hourlyCostEur.toFixed(2)}` : "€—"}
          sub={`@€${ENERGY_RATE}/kWh`}
          accent="text-emerald-600 dark:text-emerald-400"
        />
        <KpiTile
          label="Est. Daily Cost"
          value={dailyCostEur > 0 ? `€${dailyCostEur.toFixed(0)}` : "€—"}
          sub="24 h projection"
          accent="text-emerald-600 dark:text-emerald-400"
        />
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">

        {/* ── Left column ── */}
        <div className="flex flex-col gap-6">

          {/* Time breakdown chart */}
          <section className="flex flex-col gap-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <SectionHeading>Time breakdown — {period.label}</SectionHeading>
              <div className="flex items-center gap-2 flex-wrap">
                <ExportBtn onClick={exportTimeBreakdown} />
                <select
                  className="text-sm border border-gray-200 dark:border-zinc-700 rounded-md px-2 py-1 bg-white dark:bg-zinc-900 text-gray-700 dark:text-zinc-300 focus:outline-none focus:ring-1 focus:ring-blue-500"
                  value={selectedMachine}
                  onChange={(e) => setSelectedMachine(e.target.value)}
                >
                  <option value="all">All machines</option>
                  {machines.map((m) => (
                    <option key={m._id} value={m._id}>{m.name}</option>
                  ))}
                </select>
              </div>
            </div>
            <div className="rounded-xl border border-gray-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 shadow-sm p-4">
              <div className="relative">
              {loggedCount === 0 && (
                <p className="absolute inset-0 z-10 flex items-center justify-center text-sm text-gray-400 dark:text-zinc-500 pointer-events-none">
                  {statusLoad === "loading" ? "Loading statuses…" : statusLoad === "error" ? "Could not load the logged statuses." : "No statuses logged in this period."}
                </p>
              )}
              <ResponsiveContainer width="100%" height={240}>
                <BarChart data={chartData} barCategoryGap="25%">
                  <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#f0f0f0" />
                  <XAxis
                    dataKey="name"
                    interval={0}
                    tick={{ fontSize: 11, fill: "#9ca3af" }}
                    tickFormatter={(name: string) => SHORT_STATUS_LABEL[name] ?? name}
                    axisLine={false}
                    tickLine={false}
                  />
                  <YAxis
                    tick={{ fontSize: 11, fill: "#9ca3af" }}
                    axisLine={false}
                    tickLine={false}
                    tickFormatter={(v) => `${v}h`}
                    width={40}
                  />
                  <Tooltip
                    formatter={(value: number, _name, item) => [`${value} h · logged ${item.payload.count}×`, "Time"]}
                    contentStyle={{ fontSize: 12, borderRadius: 8, border: "1px solid #e5e7eb" }}
                    cursor={{ fill: "#f9fafb" }}
                  />
                  <Bar dataKey="value" radius={[4, 4, 0, 0]}>
                    {chartData.map((entry) => (
                      <Cell key={entry.name} fill={entry.color} />
                    ))}
                  </Bar>
                </BarChart>
              </ResponsiveContainer>
              </div>
              <p className="mt-1 text-[11px] text-gray-400 dark:text-zinc-500">
                From the logged machine statuses: each status lasts until the next one logged on that machine.
              </p>
            </div>
            <InsightBar insights={timeInsights} />
          </section>

          {/* Utilization leaderboard */}
          {leaderboard.length > 0 && (
            <section className="flex flex-col gap-3">
              <div className="flex items-center justify-between">
                <SectionHeading>Utilization leaderboard</SectionHeading>
                <ExportBtn onClick={exportLeaderboard} />
              </div>
              <div className="rounded-xl border border-gray-200 dark:border-zinc-800 overflow-hidden shadow-sm">
                <table className="w-full text-sm">
                  <thead className="bg-gray-50 dark:bg-zinc-800 text-xs text-gray-500 dark:text-zinc-400 uppercase">
                    <tr>
                      <th className="px-3 py-2 text-left w-8">#</th>
                      <th className="px-3 py-2 text-left">Machine</th>
                      <th className="px-3 py-2 text-right">Runtime</th>
                      <th className="px-3 py-2 text-right">Cutting</th>
                      <th className="px-3 py-2 text-right">Cycles</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-100 dark:divide-zinc-800 bg-white dark:bg-zinc-900">
                    {leaderboard.map((m, i) => (
                      <tr key={m._id} className="hover:bg-gray-50 dark:hover:bg-zinc-800 transition-colors">
                        <td className="px-3 py-2 text-gray-400 dark:text-zinc-600 font-mono">{i + 1}</td>
                        <td className="px-3 py-2 text-gray-900 dark:text-zinc-100">
                          <Link to={`/app/machine?machineId=${m._id}`} className="font-medium hover:text-blue-600 dark:hover:text-blue-400">
                            {m.name}
                          </Link>
                        </td>
                        <td className="px-3 py-2 text-right">
                          <div className="flex items-center justify-end gap-2">
                            <div className="w-16 h-1.5 rounded-full bg-gray-100 dark:bg-zinc-700 overflow-hidden">
                              <div className="h-full bg-green-500 rounded-full" style={{ width: `${m.utilPct}%` }} />
                            </div>
                            <span className="font-semibold tabular-nums text-gray-900 dark:text-zinc-100">{m.utilPct.toFixed(1)}%</span>
                          </div>
                        </td>
                        <td className="px-3 py-2 text-right text-gray-600 dark:text-zinc-400 tabular-nums">{m.cuttingPct.toFixed(1)}%</td>
                        <td className="px-3 py-2 text-right font-semibold tabular-nums text-gray-900 dark:text-zinc-100">{m.cycles}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <InsightBar insights={leaderboardInsights} />
            </section>
          )}
        </div>

        {/* ── Right column ── */}
        <div className="flex flex-col gap-6">

          {/* Downtime detected from the current (stops below the downtime threshold) */}
          <section className="flex flex-col gap-3">
            <div className="flex items-center justify-between">
              <SectionHeading>Downtime — {period.label} · {selectedMachineName}</SectionHeading>
              <ExportBtn onClick={exportDowntime} />
            </div>
            <div className="rounded-xl border border-gray-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 shadow-sm p-5">
              {dtStatus === "loading" && dtTotal.stops === 0 ? (
                <p className="text-sm text-gray-400 dark:text-zinc-500 animate-pulse">Loading downtime…</p>
              ) : dtStatus === "error" ? (
                <p className="text-sm text-red-500">Could not load downtime data.</p>
              ) : dtTotal.totalMs === 0 ? (
                <p className="text-sm text-gray-400 dark:text-zinc-500">No downtime in this period.</p>
              ) : (
                <>
                  <div className="flex items-baseline gap-2">
                    <span className="text-2xl font-extrabold tabular-nums text-gray-900 dark:text-zinc-50">{formatDuration(dtTotal.totalMs)}</span>
                    <span className="text-sm text-gray-500 dark:text-zinc-400">down · {dtTotal.stops} stop{dtTotal.stops !== 1 ? "s" : ""}</span>
                  </div>
                  <div className="mt-4 flex flex-col gap-3">
                    {dtRows.map(({ key, name, color, ms, count }) => (
                      <div key={key} className="flex items-center gap-3">
                        <span className="w-28 text-sm text-gray-600 dark:text-zinc-400 shrink-0">{name}</span>
                        <div className="flex-1 h-4 rounded-full bg-gray-100 dark:bg-zinc-800 overflow-hidden">
                          <div className="h-full rounded-full transition-all duration-500" style={{ width: `${dtPct(ms)}%`, backgroundColor: color }} />
                        </div>
                        <span className="text-sm font-semibold text-gray-800 dark:text-zinc-200 w-16 text-right shrink-0 tabular-nums">{formatDuration(ms)}</span>
                        <span className="text-xs text-gray-400 dark:text-zinc-500 w-14 text-right shrink-0 tabular-nums">{count}×</span>
                      </div>
                    ))}
                  </div>
                  {selectedMachine === "all" && dtMachines.length > 0 && (
                    <div className="mt-5 pt-4 border-t border-gray-100 dark:border-zinc-800">
                      <p className="text-[11px] font-semibold uppercase tracking-widest text-gray-400 dark:text-zinc-500 mb-3">By machine</p>
                      <div className="flex flex-col gap-2.5">
                        {dtMachines.slice(0, 5).map(({ machine, dt }) => (
                          <div key={machine._id} className="flex items-center gap-3">
                            <Link to={`/app/machine?machineId=${machine._id}`} className="w-28 text-sm text-gray-700 dark:text-zinc-300 truncate shrink-0 hover:text-blue-600 dark:hover:text-blue-400">
                              {machine.name}
                            </Link>
                            <div className="flex-1 h-2 rounded-full bg-gray-100 dark:bg-zinc-800 overflow-hidden">
                              <div className="h-full rounded-full bg-gray-400 dark:bg-zinc-500" style={{ width: `${(dt.totalMs / dtMachineMax) * 100}%` }} />
                            </div>
                            <span className="text-sm font-semibold text-gray-800 dark:text-zinc-200 w-16 text-right shrink-0 tabular-nums">{formatDuration(dt.totalMs)}</span>
                            <span className="text-xs text-gray-400 dark:text-zinc-500 w-14 text-right shrink-0 tabular-nums">{dt.stops} stops</span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                  <p className="mt-4 text-[11px] text-gray-400 dark:text-zinc-500">
                    Detected from the current: a stop is time below the machine's downtime threshold.
                  </p>
                </>
              )}
            </div>
            <InsightBar insights={downtimeInsights} />
          </section>

          {/* Maintenance Tickets */}
          <section className="flex flex-col gap-3">
            <SectionHeading>
              Maintenance Tickets
              <span className="ml-2 text-xs font-normal normal-case text-gray-400 dark:text-zinc-600">
                ({reports.length} total)
              </span>
            </SectionHeading>

            <div className="grid grid-cols-4 gap-2">
              {(["new", "in_progress", "needs_more_time", "fixed"] as const).map((s) => {
                const count = reports.filter((r) => r.status === s).length;
                const cfg = {
                  new:             { label: "New",         color: "bg-gray-100 dark:bg-zinc-800 text-gray-700 dark:text-zinc-300 border-gray-200 dark:border-zinc-700" },
                  in_progress:     { label: "In Progress", color: "bg-blue-50 dark:bg-blue-900/20 text-blue-700 dark:text-blue-400 border-blue-200 dark:border-blue-800" },
                  needs_more_time: { label: "Pending",     color: "bg-orange-50 dark:bg-orange-900/20 text-orange-700 dark:text-orange-400 border-orange-200 dark:border-orange-800" },
                  fixed:           { label: "Fixed",       color: "bg-green-50 dark:bg-green-900/20 text-green-700 dark:text-green-400 border-green-200 dark:border-green-800" },
                }[s];
                return (
                  <div key={s} className={`flex flex-col items-center py-2.5 rounded-xl border ${cfg.color}`}>
                    <span className="text-xl font-extrabold leading-none">{count}</span>
                    <span className="text-[10px] font-medium mt-1 opacity-80">{cfg.label}</span>
                  </div>
                );
              })}
            </div>

            {reports.some((r) => r.escalation) && (
              <div className="flex items-center gap-2 px-3 py-2 rounded-lg bg-orange-50 dark:bg-orange-900/20 border border-orange-200 dark:border-orange-800">
                <span className="text-orange-600 dark:text-orange-400 text-sm">⬆</span>
                <span className="text-xs text-orange-700 dark:text-orange-400 font-medium">
                  {reports.filter((r) => r.escalation).length} ticket(s) escalated to management
                </span>
              </div>
            )}

            {activeReports.length === 0 ? (
              <p className="text-sm text-gray-500 dark:text-zinc-500">No active reports.</p>
            ) : (
              activeReports.slice(0, 5).map((r) => <CompactReportCard key={r.id} report={r} />)
            )}
            {activeReports.length > 0 && (
              <Link to="/app/reports" className="text-xs text-blue-600 dark:text-blue-400 hover:underline text-right">
                View all tickets →
              </Link>
            )}
          </section>
        </div>
      </div>

      {/* ── Energy Cost Trend ── */}
      <section className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-3">
            <SectionHeading>Energy cost trend</SectionHeading>
            {machines.length > 0 && (
              <span className="text-xs font-semibold text-emerald-600 dark:text-emerald-400">
                Total: €{totalCostInPeriod.toFixed(2)}
              </span>
            )}
          </div>
          <div className="flex items-center gap-2">
            <ExportBtn onClick={exportCostChart} />
            <div className="flex rounded-md border border-gray-200 dark:border-zinc-700 overflow-hidden">
              {COST_PERIODS.map((p) => (
                <button
                  key={p.label}
                  onClick={() => setCostPeriod(p)}
                  className={`px-3 py-1 text-sm transition-colors ${
                    costPeriod.label === p.label
                      ? "bg-gray-900 dark:bg-zinc-100 text-white dark:text-zinc-900 font-medium"
                      : "bg-white dark:bg-zinc-900 text-gray-600 dark:text-zinc-400 hover:bg-gray-50 dark:hover:bg-zinc-800"
                  }`}
                >
                  {p.label}
                </button>
              ))}
            </div>
          </div>
        </div>
        <div className="rounded-xl border border-gray-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 shadow-sm p-4">
          {machines.length === 0 ? (
            <p className="text-sm text-gray-400 dark:text-zinc-500 text-center py-8">No machine data available.</p>
          ) : (
            <ResponsiveContainer width="100%" height={220}>
              <LineChart data={costData} margin={{ top: 4, right: 8, bottom: 0, left: 0 }}>
                <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#f0f0f0" />
                <XAxis
                  dataKey="date"
                  tick={{ fontSize: 11, fill: "#9ca3af" }}
                  axisLine={false}
                  tickLine={false}
                  interval={costPeriod.days <= 7 ? 0 : Math.floor(costPeriod.days / 6)}
                />
                <YAxis
                  tick={{ fontSize: 11, fill: "#9ca3af" }}
                  axisLine={false}
                  tickLine={false}
                  tickFormatter={(v) => `€${v}`}
                  width={46}
                />
                <Tooltip
                  formatter={(value: number) => [`€${value.toFixed(2)}`, "Cost"]}
                  contentStyle={{ fontSize: 12, borderRadius: 8, border: "1px solid #e5e7eb" }}
                  cursor={{ stroke: "#e5e7eb" }}
                />
                <Line
                  type="monotone"
                  dataKey="cost"
                  stroke="#10b981"
                  strokeWidth={2}
                  dot={costPeriod.days <= 7}
                  activeDot={{ r: 5 }}
                />
              </LineChart>
            </ResponsiveContainer>
          )}
        </div>
      </section>
    </div>
  );
}