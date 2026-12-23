import type { WriteBasis } from "@/data/connection";
import { ApiError, retryOf } from "@/data/client";
import { useWorkspaceInfo } from "@/data/queries";
import { intentKey } from "@/data/write-intent";
import { notify } from "@/lib/notify";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { sendDirectIntent } from "@/data/direct-write";

/** Restores an archived task or project, checked against the hash on screen and the read (`basis`) that showed it. */
export function useRestore() {
  const client = useQueryClient();
  const root = useWorkspaceInfo(info => info.root);
  return useMutation({
    meta: { errorToast: false },
    mutationFn: ({ id, expectedTaskHash, basis }: { id: string; expectedTaskHash: string; basis: WriteBasis }) =>
      sendDirectIntent(client, intentKey(root, "task/restore", id), { path: "task/restore", response: "task", label: id },
        () => ({ task: id, expectedTaskHash }), basis),
    onError: error => { if (!(error instanceof ApiError && error.code === "cancelled") && retryOf(error) !== "check") notify.failure(error, { about: "task lifecycle" }); },
  });
}
