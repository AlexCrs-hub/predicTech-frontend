import { useState } from "react";
import { toast } from "@/lib/hooks/use-toast";
import { useNotifications } from "@/context/NotificationContext";
import {
  ActiveMachineStatus,
  MachineStatusEvent,
  logMachineStatus,
  machineStatusLabel,
} from "@/lib/api/machineStatusEventsApi";

/**
 * Logs a machine status at the current time. "Maintenance" also creates a
 * maintenance ticket (shown on the Tickets page) once the status is saved.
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

  const log = async (status: ActiveMachineStatus) => {
    if (!machineId || saving) return;
    setSaving(status);
    try {
      const event = await logMachineStatus(machineId, status);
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

  return { saving, log };
}
