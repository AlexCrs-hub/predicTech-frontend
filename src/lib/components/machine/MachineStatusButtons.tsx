import { useState } from "react";
import { toast } from "@/lib/hooks/use-toast";
import {
  MACHINE_STATUS_OPTIONS,
  MachineStatus,
  MachineStatusEvent,
  logMachineStatus,
  machineStatusColor,
  machineStatusLabel,
} from "@/lib/api/machineStatusEventsApi";

/** One-click machine status buttons. Each click logs the status at the current time. */
export default function MachineStatusButtons({
  machineId,
  onLogged,
}: {
  machineId: string;
  onLogged: (event: MachineStatusEvent) => void;
}) {
  const [saving, setSaving] = useState<MachineStatus | null>(null);

  const log = async (status: MachineStatus) => {
    if (!machineId || saving) return;
    setSaving(status);
    try {
      const event = await logMachineStatus(machineId, status);
      onLogged(event);
      const time = new Date(event.timestamp).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
      toast({ title: `${machineStatusLabel(event)} logged`, description: `Marked on the timeline at ${time}.` });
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

  return (
    <div className="flex flex-wrap gap-2 mb-3">
      {MACHINE_STATUS_OPTIONS.map((s) => (
        <button
          key={s}
          type="button"
          disabled={saving !== null}
          onClick={() => log(s)}
          className="inline-flex items-center gap-2 h-8 px-3.5 rounded-full border border-gray-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-xs font-medium text-gray-700 dark:text-zinc-200 shadow-sm transition-all hover:bg-gray-50 hover:border-gray-300 dark:hover:bg-zinc-800 dark:hover:border-zinc-600 active:scale-[0.97] disabled:opacity-50 disabled:pointer-events-none focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
        >
          {saving === s ? "Logging…" : machineStatusLabel({ status: s, comment: null })}
          <span
            className="w-2 h-2 rounded-full shrink-0"
            style={{ backgroundColor: machineStatusColor(s) }}
          />
        </button>
      ))}
    </div>
  );
}
