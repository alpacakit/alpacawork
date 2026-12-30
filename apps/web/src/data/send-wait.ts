import { useSteadyControl } from "@/lib/steady-control";
import { feedOpening, useConnection } from "./connection";
import { useWorkspaceWritable } from "./queries";

/**
 * useSteadyControl for a control whose change is taken while the connection is being opened: its save waits
 * (waitToSend), so it is usable from the start then, also where it is first shown in that wait.
 */
export function useSteadySend(blocked: boolean) {
  const writable = useWorkspaceWritable(), opening = useConnection(feedOpening);
  return useSteadyControl(blocked, undefined, writable && opening);
}
