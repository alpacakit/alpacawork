import { useId } from "react";
import { useTranslation } from "react-i18next";
import { automationAddsAccess } from "@alpacawork/contract/automation-program";
import { Switch } from "@/components/ui/switch";
import { ApiError } from "@/data/client";
import { useWriteDisabled } from "@/data/queries";
import { notify } from "@/lib/notify";
import { cn } from "@/lib/utils";
import { useAutomationAct } from "./data";
import { openAutomationForEnable } from "./open";
import type { Automation, Version } from "./shape";

/** Whether a version's AI review found something the person has not acknowledged yet. */
export const reviewToRead = (version: Version) => version.review.state !== "ok" && !version.review.acknowledged;
/** A destination it sends to that is not configured yet: it cannot be turned on until entered. */
export const missingDestination = (version: Version) =>
  (version.missingDestinations?.length ?? 0) > 0 || version.facts.outside.some(destination => !destination.ready);
/** Whether a version adds coordinator access or a destination over the running version. */
const addsAccess = (version: Version, live?: Version | null) => automationAddsAccess(
  live ? { coordinator: Boolean(live.facts.coordinator), destinations: live.facts.outside.map(destination => destination.name) } : null,
  { coordinator: Boolean(version.facts.coordinator), destinations: version.facts.outside.map(destination => destination.name) },
);
/** Whether turning a version on waits for the before-on band: an unread review, a missing destination, or added access. */
export const needsBefore = (version: Version, live?: Version | null) =>
  reviewToRead(version) || missingDestination(version) || addsAccess(version, live);

/** Server refusals from `automation/enable` that mean the person must complete setup or acknowledge review in the before-on band. */
function needsSetupBeforeEnable(error: unknown): boolean {
  if (!(error instanceof ApiError)) return false;
  return error.reason?.kind === "automation_destination_missing"
    || error.reason?.kind === "automation_review_unacknowledged";
}

type ToggleableAutomation = Pick<Automation, "id" | "name" | "hash" | "enabled" | "everEnabled" | "disabledReason" | "needsBeforeEnable">;

/** Whether a directory row shows the inline on/off switch (never-enabled drafts activate through the before-on band instead). */
export const canToggleInRow = (automation: Pick<Automation, "enabled" | "everEnabled" | "disabledReason">) =>
  automation.enabled || automation.everEnabled || Boolean(automation.disabledReason);

/**
 * Single owner of on/off toggling across the automation list (`row`) and detail meta row (`detail`).
 * Never-enabled drafts omit the row switch so first-time activation always goes through the before-on band;
 * whether enabling the latest version needs setup, review acknowledgement, or first-time confirmation of a newer version
 * comes from the server's `needsBeforeEnable` flag (with typed error fallback if state changed concurrently).
 */
export function AutomationToggle({ automation, variant, onNeedSetup }: {
  automation: ToggleableAutomation;
  variant: "row" | "detail";
  onNeedSetup?: () => void;
}) {
  const { t } = useTranslation("automations");
  const switchId = useId();
  const writeDisabled = useWriteDisabled();
  const act = useAutomationAct({ errorToast: false });

  const on = automation.enabled;
  if (variant === "row" && !canToggleInRow(automation)) return null;

  const unavailable = !on && automation.disabledReason === "ai_unavailable";
  const disabled = writeDisabled || act.isPending || unavailable;
  const title = unavailable ? t("reason.builtinAiUnavailable") : t(on ? "actions.disable" : "band.turnOn");

  const handleCheckedChange = (nextOn: boolean) => {
    if (nextOn === on) return;
    if (!nextOn) {
      act.mutate({ act: "disable", automation }, {
        onError: error => notify.failure(error, { about: "automation/disable" }),
      });
      return;
    }
    const routeToSetup = () => {
      if (onNeedSetup) onNeedSetup();
      else openAutomationForEnable(automation.id);
    };
    if (automation.needsBeforeEnable) {
      routeToSetup();
      return;
    }
    act.mutate({ act: "enable", automation }, {
      onError: error => {
        if (needsSetupBeforeEnable(error)) {
          routeToSetup();
          return;
        }
        notify.failure(error, { about: "automation/enable" });
      },
    });
  };

  if (variant === "row") {
    return <Switch
      tone="working"
      size="sm"
      data-automation-row-toggle={automation.id}
      checked={on}
      disabled={disabled}
      aria-label={automation.name}
      title={title}
      // Keep the row's full-bleed ROW_COVER button from opening the detail panel when toggling inline.
      onClick={event => event.stopPropagation()}
      onCheckedChange={handleCheckedChange}
    />;
  }

  return <div data-automation-status={on ? "on" : "off"} className="inline-flex items-center gap-2">
    <Switch
      id={switchId}
      tone="working"
      size="sm"
      data-automation-toggle=""
      checked={on}
      disabled={disabled}
      aria-label={automation.name}
      title={title}
      // Prevent clicks on the switch or its paired label from bubbling into ancestor click handlers.
      onClick={event => event.stopPropagation()}
      onCheckedChange={handleCheckedChange}
    />
    <label
      htmlFor={switchId}
      onClick={event => event.stopPropagation()}
      className={cn(
        "select-none text-xs font-medium",
        disabled ? "cursor-not-allowed text-muted" : "cursor-pointer",
        !disabled && (on ? "text-ink" : "text-muted"),
      )}
    >
      {t(on ? "group.on" : "mark.off")}
    </label>
  </div>;
}
