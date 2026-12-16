import { useId } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { Switch } from "@/components/ui/switch";
import { ApiError } from "@/data/client";
import { useWorkspaceInfo, useWriteDisabled } from "@/data/queries";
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
/** Whether turning a version on waits for the before-on band: an unread review, a missing destination, or newly requested coordinator access. */
export const needsBefore = (version: Version, live?: Version | null) =>
  reviewToRead(version) || missingDestination(version) || Boolean(version.facts.coordinator) && !live?.facts.coordinator;

/** Server refusals from `automation/enable` that mean the person must complete setup or acknowledge review in the before-on band. */
function needsSetupBeforeEnable(error: unknown): boolean {
  if (!(error instanceof ApiError)) return false;
  if (error.reason?.kind === "automation_destination_missing") return true;
  return error.code === "conflict" && error.message === "Acknowledge the review before enabling";
}

type ToggleableAutomation = Pick<Automation, "id" | "name" | "hash" | "enabled" | "everEnabled" | "disabledReason">;

/**
 * Single owner of on/off toggling across the automation list (`row`) and detail meta row (`detail`).
 * Never-enabled drafts omit the row switch so first-time activation always goes through the before-on band;
 * if an already-enabled automation later needs setup or review before re-enabling, it opens the before-on band instead of toasting an error.
 */
export function AutomationToggle({ automation, variant, needsBeforeOn = false, onNeedSetup }: {
  automation: ToggleableAutomation;
  variant: "row" | "detail";
  needsBeforeOn?: boolean;
  onNeedSetup?: () => void;
}) {
  const { t } = useTranslation("automations");
  const switchId = useId();
  const client = useQueryClient();
  const root = useWorkspaceInfo(info => info.root);
  const writeDisabled = useWriteDisabled();
  const act = useAutomationAct({ errorToast: false });

  const on = automation.enabled;
  const isDraft = !on && !automation.everEnabled && !automation.disabledReason;
  if (variant === "row" && isDraft) return null;

  const unavailable = !on && automation.disabledReason === "ai_unavailable";
  const disabled = writeDisabled || act.isPending || unavailable;
  const title = t(on ? "actions.disable" : "band.turnOn");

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
    if (needsBeforeOn) {
      routeToSetup();
      return;
    }
    if (variant === "row" && root) {
      const cached = client.getQueriesData<Automation>({ queryKey: ["automation", root, automation.id] }).find(([, value]) => value)?.[1];
      if (cached && needsBefore(cached.latest, cached.live)) {
        routeToSetup();
        return;
      }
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
