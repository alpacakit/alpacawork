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
  input: { under?: string; approval: AutomationApprovalSettingInput; reason: string },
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
    mutationFn: ({ approval, reason }: { approval: AutomationApprovalSettingInput; reason: string }) =>
      saveAutomationApproval(client, root, under ? { under, approval, reason } : { approval, reason }, crypto.randomUUID()),
  });
}

const charWidth = (ch: string) => (ch.codePointAt(0) ?? 0) > 0xff ? 2 : 1;

/** Shortens a project name by visual width so the trailing effective value stays visible inside a closed `<select>`. */
export function shortenProjectName(name: string, maxWidth = 10): string {
  let width = 0;
  let result = "";
  const chars = [...name];
  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i]!;
    const next = width + charWidth(ch);
    if (next > maxWidth) {
      // Trim trailing chars until adding the ellipsis (width 2) stays within maxWidth.
      while (result && width + 2 > maxWidth) {
        const last = [...result].pop()!;
        result = result.slice(0, -last.length);
        width -= charWidth(last);
      }
      return `${result}…`;
    }
    result += ch;
    width = next;
  }
  return name;
}

/** Options for a project or automation selector: the inherited option names its source and current effective value. */
export function approvalChoices(
  t: TFunction<"automations">,
  inherited: AutomationInheritedApproval | null,
  projects: readonly { id: string; title: string }[],
): [AutomationApprovalSettingInput, string][] {
  const value = t(`approval.${inherited?.value ?? "manual"}`);
  const source = inherited && inherited.source.kind !== "global" ? inherited.source.project : null;
  const projectName = source ? shortenProjectName(projects.find(project => project.id === source)?.title ?? source) : null;
  const follow = projectName
    ? t("approval.followProject", { project: projectName, value })
    : t("approval.followGlobal", { value });
  return [["inherit", follow], ["manual", t("approval.manual")], ["auto", t("approval.auto")]];
}

export type { AutomationApprovalPolicy, AutomationApprovalSettingInput, AutomationInheritedApproval };
