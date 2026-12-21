import type { TFunction } from "i18next";
import { useMutation, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { commandRoute } from "@alpacawork/contract/command-path";
import {
  automationApprovalResultSchema,
  automationApprovalSetResultSchema,
  type AutomationApprovalPolicy,
  type AutomationApprovalResult,
  type AutomationApprovalSettingInput,
  type AutomationInheritedApproval,
} from "@alpacawork/contract/automation-program";
import { api } from "@/data/resources";
import { workspaceWriteBasis } from "@/data/connection";
import { useWorkspaceInfo } from "@/data/queries";

export function useAutomationApproval(under: string | null, enabled = true) {
  const root = useWorkspaceInfo(info => info.root);
  const version = useWorkspaceInfo(info => info.automationsVersion);
  return useQuery<AutomationApprovalResult>({
    queryKey: ["automation-approval", root, under, version],
    enabled: enabled && !!root,
    staleTime: Infinity,
    placeholderData: (previous, query) => query?.queryKey[2] === under ? previous : undefined,
    queryFn: ({ signal }) => {
      const query = under ? `?under=${encodeURIComponent(under)}` : "";
      return api.request(`${commandRoute("automation/approval/get")}${query}`, automationApprovalResultSchema, signal);
    },
  });
}

export async function saveAutomationApproval(
  client: QueryClient,
  root: string,
  input: { under?: string; approval: AutomationApprovalSettingInput },
  opId: string,
) {
  const answer = await api.request(
    commandRoute("automation/approval/set"),
    automationApprovalSetResultSchema,
    undefined,
    input,
    opId,
    workspaceWriteBasis(),
  );
  const scope = input.under ?? null;
  client.setQueriesData({ queryKey: ["automation-approval", root, scope] }, () => ({
    project: answer.project,
    editApproval: answer.editApproval,
  }));
  void client.invalidateQueries({ queryKey: ["automation-approval", root] });
  void client.invalidateQueries({ queryKey: ["automation", root] });
  return answer;
}

export function useSetAutomationApproval(under: string | null) {
  const client = useQueryClient();
  const root = useWorkspaceInfo(info => info.root);
  return useMutation({
    mutationFn: (approval: AutomationApprovalSettingInput) =>
      saveAutomationApproval(client, root, under ? { under, approval } : { approval }, crypto.randomUUID()),
  });
}

/** Options for a project or automation selector: the inherited option names its source and current effective value. */
export function approvalChoices(
  t: TFunction<"automations">,
  inherited: AutomationInheritedApproval | null,
  projects: readonly { id: string; title: string }[],
): [AutomationApprovalSettingInput, string][] {
  const value = t(`approval.${inherited?.value ?? "manual"}`);
  const source = inherited && inherited.source.kind !== "global" ? inherited.source.project : null;
  const follow = source
    ? t("approval.followProject", { project: projects.find(project => project.id === source)?.title ?? source, value })
    : t("approval.followGlobal", { value });
  return [["inherit", follow], ["manual", t("approval.manual")], ["auto", t("approval.auto")]];
}

export type { AutomationApprovalPolicy, AutomationApprovalSettingInput, AutomationInheritedApproval };
