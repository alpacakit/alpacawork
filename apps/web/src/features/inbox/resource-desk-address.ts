import type { FaceName, Navigation } from "@/state/view-store";
import { addressOpenedTab, closeOpenedTab, openedFaceTab } from "./desk-reader-address";
import { type FaceDeskKind, type TabRef } from "./tab-kinds";

export type ResourceDeskKind = Exclude<FaceDeskKind, "analysis">;
export const isResourceDesk = (key: string | null): key is ResourceDeskKind =>
  key === "automations" || key === "changes";

export const faceDesk = (face: FaceName, task: string | null) => face === "use" ? task : face;

export const resourceDeskTab = (navigation: Navigation, key: ResourceDeskKind): TabRef => openedFaceTab(navigation) ?? { kind: key };

export function addressResourceDeskTab(key: ResourceDeskKind, ref?: TabRef) {
  if (!ref || ref.kind === key) closeOpenedTab();
  else addressOpenedTab(ref);
}
