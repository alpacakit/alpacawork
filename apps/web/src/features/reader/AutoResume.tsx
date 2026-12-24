import { useTranslation } from "react-i18next";
import { useQuery } from "@tanstack/react-query";
import { commandRoute } from "@alpacawork/contract/command-path";
import { resumeStatusSchema } from "@alpacawork/contract";
import { api } from "@/data/resources";
import { useWorkspaceInfo } from "@/data/queries";
import type { Task } from "@/data/types";
import { formatNoticeTime } from "@/domain/time";
import { useNow } from "@/state/clock";

/**
 * Under a stop on a usage limit: when the server continues it with the same AI by itself (on the minute it is reached,
 * as a reset is said), or that its automatic continuations ran out. Read again whenever the Task changes; a time
 * already past is being admitted and is not said.
 */
export function AutoResumeLine({ task }: { task: Pick<Task, "id" | "hash"> }) {
  const { t, i18n } = useTranslation("ui");
  const now = useNow();
  const root = useWorkspaceInfo(info => info.root);
  const auto = useQuery({ queryKey: ["resume-status", root, task.id, task.hash], enabled: !!root,
    queryFn: ({ signal }) => api.request(`${commandRoute("task/resume-status")}?task=${encodeURIComponent(task.id)}`, resumeStatusSchema, signal),
  }).data?.autoResume;
  if (!auto || auto.kind === "scheduled" && Date.parse(auto.at) <= now) return null;
  const words = auto.kind === "scheduled"
    ? t("resume.scheduled", { when: formatNoticeTime(new Date(Math.ceil(Date.parse(auto.at) / 60_000) * 60_000).toISOString(), i18n.language, new Date(now)) })
    : t("resume.exhausted", { tries: auto.tries });
  return <span data-auto-resume={auto.kind} className="block">{words}</span>;
}
