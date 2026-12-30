import { useSteadyControl } from "@/lib/steady-control";
import { feedOpening, useConnection } from "./connection";
import { useWorkspaceWritable } from "./queries";

/**
 * useSteadyControl for a control of the settings, whose press is taken while the connection is being opened: its save
 * waits (waitToSend), or the press is kept (`press`). So it is usable from the start then, also where it is first shown
 * in that wait.
 */
export function useSteadySend(blocked: boolean, seen?: () => unknown) {
  const writable = useWorkspaceWritable(), opening = useConnection(feedOpening);
  return useSteadyControl(blocked, seen, writable && opening);
}
