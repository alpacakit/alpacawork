import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ANALYSIS_REBUILD_WAIT_MS, analysisRebuildSchema } from "@alpacawork/contract/analysis";
import { commandRoute } from "@alpacawork/contract/command-path";
import { ApiError } from "@/data/client";
import { api } from "@/data/resources";
import { notify } from "@/lib/notify";
import { useAnalysisLive } from "./live";

/** The one toast a rebuild is told in: that it runs, then what it came to in the same place. */
const TOAST = { id: "analysis-rebuild" };

/** Counting every day again from the records: the act, and whether it runs. */
export function useAnalysisRebuild() {
  const { t } = useTranslation("analysis");
  const live = useAnalysisLive();
  const [running, setRunning] = useState(false);
  const busy = useRef(false);

  async function rebuild() {
    if (busy.current) return;
    busy.current = true;
    setRunning(true);
    notify.pending(t("rebuild.running"), TOAST);
    try {
      await api.runWithin(commandRoute("analysis/rebuild"), analysisRebuildSchema, {}, ANALYSIS_REBUILD_WAIT_MS);
      await live.refreshAfterRebuild();
      notify.success(t("rebuild.done"), TOAST);
    } catch (error) {
      if (error instanceof ApiError && error.code === "forbidden") notify.error(t("rebuild.permission"), TOAST);
      else notify.error(t(error instanceof ApiError && error.code === "network_error" ? "rebuild.connection" : "rebuild.failed"),
        { ...TOAST, action: { label: t("rebuild.retry"), run: () => void rebuild() } });
    } finally {
      busy.current = false;
      setRunning(false);
    }
  }

  return { rebuild, running };
}
