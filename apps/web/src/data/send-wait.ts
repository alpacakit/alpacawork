import { useSteadyControl } from "@/lib/steady-control";
import { feedOpening, useConnection } from "./connection";
import { useWorkspaceWritable, useWriteDisabled } from "./queries";

/**
 * useSteadyControl for a control that sends, whose press is taken while the connection is being opened: its save
 * waits (waitToSend), or the press is kept (`press`). So it is usable from the start then, also where it is first shown
 * in that wait.
 */
export function useSteadySend(blocked: boolean, seen?: () => unknown) {
  const writable = useWorkspaceWritable(), opening = useConnection(feedOpening);
  return useSteadyControl(blocked, seen, writable && opening);
}

/**
 * Whether a control looks unusable because nothing can be sent, for one that only opens or drafts something, or whose
 * save is a mutation (which itself waits for a connection being opened). One that sends otherwise takes its press
 * through `useSteadySend`; useWriteDisabled is the guard of the moment, never what a control looks like.
 */
export const useSendDisabled = (target?: Parameters<typeof useWriteDisabled>[0]) => useSteadySend(useWriteDisabled(target)).disabled;
