import { useMachineStatusLogger } from "@/lib/hooks/useMachineStatusLogger";
import {
  MACHINE_STATUS_OPTIONS,
  MachineStatusEvent,
  machineStatusColor,
  machineStatusLabel,
} from "@/lib/api/machineStatusEventsApi";

/**
 * One-click machine status buttons. Each click logs the status at the current time;
 * Maintenance also creates a ticket, Other asks for a description first.
 */
export default function MachineStatusButtons({
  machineId,
  machineName,
  livePowerKw,
  thresholdKw,
  onLogged,
}: {
  machineId: string;
  machineName: string;
  livePowerKw?: number;
  thresholdKw?: number;
  onLogged: (event: MachineStatusEvent) => void;
}) {
  const { saving, pick, otherModal } = useMachineStatusLogger({ machineId, machineName, livePowerKw, thresholdKw, onLogged });

  return (
    <div className="flex flex-wrap gap-2 mb-3">
      {MACHINE_STATUS_OPTIONS.map((s) => (
        <button
          key={s}
          type="button"
          disabled={saving !== null}
          onClick={() => pick(s)}
          title={s === "maintenance" ? "Logs Maintenance and creates a ticket" : s === "other" ? "Describe the status, then log it" : undefined}
          className="inline-flex items-center gap-2 h-8 px-3.5 rounded-full border border-gray-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-xs font-medium text-gray-700 dark:text-zinc-200 shadow-sm transition-all hover:bg-gray-50 hover:border-gray-300 dark:hover:bg-zinc-800 dark:hover:border-zinc-600 active:scale-[0.97] disabled:opacity-50 disabled:pointer-events-none focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
        >
          {saving === s ? "Logging…" : machineStatusLabel({ status: s, comment: null })}
          <span
            className="w-2 h-2 rounded-full shrink-0"
            style={{ backgroundColor: machineStatusColor(s) }}
          />
        </button>
      ))}
      {otherModal}
    </div>
  );
}
