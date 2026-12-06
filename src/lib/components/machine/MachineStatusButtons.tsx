import { useState } from "react";
import { toast } from "@/lib/hooks/use-toast";
import { COMMENT_MAX_LENGTH } from "@/lib/api/downtimeRecordsApi";
import {
  MACHINE_STATUS_OPTIONS,
  MachineStatus,
  MachineStatusEvent,
  logMachineStatus,
  machineStatusColor,
  machineStatusLabel,
} from "@/lib/api/machineStatusEventsApi";

/**
 * One-click machine status buttons. Each click logs the status at the current time;
 * "Other…" opens a field for a custom status.
 */
export default function MachineStatusButtons({
  machineId,
  onLogged,
}: {
  machineId: string;
  onLogged: (event: MachineStatusEvent) => void;
}) {
  const [saving, setSaving] = useState<MachineStatus | null>(null);
  const [otherOpen, setOtherOpen] = useState(false);
  const [comment, setComment] = useState("");

  const log = async (status: MachineStatus, text?: string) => {
    if (!machineId || saving) return;
    setSaving(status);
    try {
      const event = await logMachineStatus(machineId, status, text);
      onLogged(event);
      const time = new Date(event.timestamp).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
      toast({ title: `${machineStatusLabel(event)} logged`, description: `Marked on the timeline at ${time}.` });
      if (status === "other") {
        setComment("");
        setOtherOpen(false);
      }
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

  const submitOther = () => {
    if (comment.trim()) log("other", comment);
  };

  const chip = "text-xs px-3 py-1.5 rounded-lg border font-medium transition-colors disabled:opacity-50";

  return (
    <div className="flex flex-col gap-2 mb-3">
      <div className="flex flex-wrap gap-2">
        {MACHINE_STATUS_OPTIONS.map((s) => {
          const color = machineStatusColor(s);
          return (
            <button
              key={s}
              type="button"
              disabled={saving !== null}
              onClick={() => log(s)}
              className={`${chip} hover:brightness-95 active:scale-[0.98]`}
              style={{ backgroundColor: `${color}18`, borderColor: color, color }}
            >
              {saving === s ? "Logging…" : machineStatusLabel({ status: s, comment: null })}
            </button>
          );
        })}
        <button
          type="button"
          disabled={saving !== null}
          onClick={() => setOtherOpen((o) => !o)}
          className={`${chip} ${
            otherOpen
              ? "border-gray-400 dark:border-zinc-500 text-gray-800 dark:text-zinc-100 bg-gray-100 dark:bg-zinc-800"
              : "border-gray-200 dark:border-zinc-700 text-gray-600 dark:text-zinc-300 hover:border-blue-400"
          }`}
        >
          Other…
        </button>
      </div>

      {otherOpen && (
        <form
          className="flex gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            submitOther();
          }}
        >
          <input
            autoFocus
            type="text"
            value={comment}
            maxLength={COMMENT_MAX_LENGTH}
            onChange={(e) => setComment(e.target.value)}
            placeholder="Describe the machine status"
            className="flex-1 min-w-0 text-sm rounded-lg px-3 py-1.5 border border-gray-200 dark:border-zinc-700 bg-gray-50 dark:bg-zinc-800 text-gray-800 dark:text-zinc-200 placeholder:text-gray-400 dark:placeholder:text-zinc-500 focus:outline-none focus:ring-2 focus:ring-blue-500"
          />
          <button
            type="submit"
            disabled={!comment.trim() || saving !== null}
            className="text-xs px-3 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-700 text-white font-medium disabled:opacity-50 transition-colors"
          >
            {saving === "other" ? "Logging…" : "Log"}
          </button>
        </form>
      )}
    </div>
  );
}
