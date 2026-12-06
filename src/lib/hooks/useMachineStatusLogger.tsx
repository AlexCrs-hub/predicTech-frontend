import { useCallback, useState } from "react";
import { toast } from "@/lib/hooks/use-toast";
import { useNotifications } from "@/context/NotificationContext";
import OtherStatusModal from "@/lib/components/machine/OtherStatusModal";
import {
  ActiveMachineStatus,
  MachineStatusEvent,
  logMachineStatus,
  machineStatusLabel,
} from "@/lib/api/machineStatusEventsApi";

/**
 * Logs a machine status at the current time.
 * - "Maintenance" also creates a maintenance ticket (Tickets page) once the status is saved.
 * - "Other" first asks for a description in a modal; render `otherModal` somewhere in the page.
 */
export function useMachineStatusLogger({
  machineId,
  machineName,
  livePowerKw = 0,
  thresholdKw = 0,
  onLogged,
}: {
  machineId: string;
  machineName: string;
  livePowerKw?: number;
  thresholdKw?: number;
  onLogged: (event: MachineStatusEvent) => void;
}) {
  const { createTicket } = useNotifications();
  const [saving, setSaving] = useState<ActiveMachineStatus | null>(null);
  const [otherOpen, setOtherOpen] = useState(false);
  const closeOther = useCallback(() => setOtherOpen(false), []);

  const log = async (status: ActiveMachineStatus, comment?: string): Promise<boolean> => {
    if (!machineId || saving) return false;
    setSaving(status);
    try {
      const event = await logMachineStatus(machineId, status, comment);
      onLogged(event);
      const time = new Date(event.timestamp).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
      if (status === "maintenance") {
        createTicket({
          machineId,
          machineName,
          sensorName: "Machine status",
          value: livePowerKw,
          threshold: thresholdKw,
          comment: `Maintenance logged by the operator at ${time}.`,
        });
        toast({ title: "Maintenance logged", description: `Ticket created · marked on the timeline at ${time}.` });
      } else {
        toast({ title: `${machineStatusLabel(event)} logged`, description: `Marked on the timeline at ${time}.` });
      }
      return true;
    } catch (err) {
      toast({
        title: "Could not log the status",
        description: err instanceof Error ? err.message : "Please try again.",
        variant: "destructive",
      });
      return false;
    } finally {
      setSaving(null);
    }
  };

  /** Button handler: "Other" opens the description modal, every other status is logged right away */
  const pick = (status: ActiveMachineStatus) => {
    if (status === "other") setOtherOpen(true);
    else void log(status);
  };

  const otherModal = otherOpen ? (
    <OtherStatusModal
      saving={saving === "other"}
      onClose={closeOther}
      onSubmit={async (description) => {
        // keep the modal (and the typed text) open if saving fails
        if (await log("other", description)) setOtherOpen(false);
      }}
    />
  ) : null;

  return { saving, pick, otherModal };
}
