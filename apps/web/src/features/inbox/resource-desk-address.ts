import type { FaceName, Navigation } from "@/state/view-store";
import { addressOpenedTab, closeOpenedTab, openedFaceTab } from "./desk-reader-address";
import { SETTINGS_DESK, type FaceDeskKind, type TabRef } from "./tab-kinds";

export type ResourceDeskKind = Exclude<FaceDeskKind, "analysis">;
export const isResourceDesk = (key: string | null): key is ResourceDeskKind =>
  key === "automations" || key === "changes";

/** The desk on screen: the face's, else the read task's, else the settings' own where they alone are open (`settings`). */
export const faceDesk = (face: FaceName, task: string | null, settings: boolean) =>
  face === "use" ? task ?? (settings ? SETTINGS_DESK : null) : face;

export const resourceDeskTab = (navigation: Navigation, key: ResourceDeskKind): TabRef => openedFaceTab(navigation) ?? { kind: key };

export function addressResourceDeskTab(key: ResourceDeskKind, ref?: TabRef) {
  if (!ref || ref.kind === key) closeOpenedTab();
  else addressOpenedTab(ref);
}
