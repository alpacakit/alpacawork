import type { WorkspaceInfo } from "@/data/types";

export type AgentOffer = WorkspaceInfo["profiles"][number];
export const agentOffers = (profiles: readonly AgentOffer[]) => profiles;
