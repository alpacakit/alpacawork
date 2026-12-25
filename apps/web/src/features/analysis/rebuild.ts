import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ANALYSIS_REBUILD_WAIT_MS, analysisRebuildSchema } from "@alpacawork/contract/analysis";
import { commandRoute } from "@alpacawork/contract/command-path";
import { ApiError } from "@/data/client";
import { api } from "@/data/resources";
import { useAnalysisLive } from "./live";

type State = { kind: "idle" | "running" } | { kind: "done" } |
  { kind: "failed"; reason: "connection" | "permission" | "rebuild" };

/** Counting every day again from the records: the act, whether it runs, and what it came to in words. */
export function useAnalysisRebuild() {
  const { t } = useTranslation("analysis");
  const live = useAnalysisLive();
  const [state, setState] = useState<State>({ kind: "idle" });
  const running = useRef(false);

  async function rebuild() {
    if (running.current) return;
    running.current = true;
    setState({ kind: "running" });
    try {
      await api.runWithin(commandRoute("analysis/rebuild"), analysisRebuildSchema, {}, ANALYSIS_REBUILD_WAIT_MS);
      await live.refreshAfterRebuild();
      setState({ kind: "done" });
    } catch (error) {
      const reason = error instanceof ApiError && error.code === "network_error" ? "connection"
        : error instanceof ApiError && error.code === "forbidden" ? "permission" : "rebuild";
      setState({ kind: "failed", reason });
    } finally {
      running.current = false;
    }
  }

  return {
    rebuild, running: state.kind === "running",
    action: state.kind === "failed" && state.reason !== "permission" ? t("rebuild.retry") : t("rebuild.action"),
    said: state.kind === "running" ? t("rebuild.running")
      : state.kind === "done" ? t("rebuild.done")
      : state.kind === "failed" ? state.reason === "connection" ? t("rebuild.connection")
        : state.reason === "permission" ? t("rebuild.permission") : t("rebuild.failed") : null,
  };
}
