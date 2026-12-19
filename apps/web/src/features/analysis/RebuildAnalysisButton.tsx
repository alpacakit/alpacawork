import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ANALYSIS_REBUILD_WAIT_MS, analysisRebuildSchema } from "@alpacawork/contract/analysis";
import { commandRoute } from "@alpacawork/contract/command-path";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { ApiError } from "@/data/client";
import { api } from "@/data/resources";
import { useAnalysisLive } from "./live";

type State = { kind: "idle" | "running" } | { kind: "done" } |
  { kind: "failed"; reason: "connection" | "permission" | "rebuild" };

export function RebuildAnalysisButton() {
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

  return <div className="flex min-w-0 flex-wrap items-center justify-end gap-2">
    <Button variant="outline" className="flex-none gap-1.5 rounded-full px-3.5 font-semibold"
      onClick={rebuild} disabled={state.kind === "running"}>
      <Icon name="reload" className={state.kind === "running" ? "size-3.5 motion-safe:animate-spin" : "size-3.5"} />
      {state.kind === "failed" && state.reason !== "permission" ? t("rebuild.retry") : t("rebuild.action")}
    </Button>
    <span role="status" className="text-sm text-muted empty:hidden">
      {state.kind === "running" ? t("rebuild.running")
        : state.kind === "done" ? t("rebuild.done")
        : state.kind === "failed" ? state.reason === "connection" ? t("rebuild.connection")
          : state.reason === "permission" ? t("rebuild.permission") : t("rebuild.failed") : null}
    </span>
  </div>;
}
