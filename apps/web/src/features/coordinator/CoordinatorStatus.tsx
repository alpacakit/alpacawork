/* Hallmark · component: coordinator status · genre: modern-minimal (utilitarian) · theme: the app's tokens
 * states: default · hover · focus · active · open (the surface) · near and spent (the ring's tone) · warning (none can run) · busy (Reset waits for the answer) · clear asking (second press)
 */
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { CoordinatorConversation, CoordinatorNextLaunch } from "@alpacawork/contract/coordinator";
import { AgentMark } from "@/components/ui/agent-mark";
import { Button, HEAD_MARK } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { Popup } from "@/components/ui/popup";
import { TONE_FILL, TONE_TEXT, UsageRing } from "@/components/ui/usage-ring";
import { useWriteDisabled } from "@/data/queries";
import { launchName, modelLabel } from "@/domain/agent-label";
import { agentShortName } from "@/domain/agent-names";
import { conversationBoundary } from "@alpacawork/contract/agent-context";
import { AgentLabel } from "@/features/people/AgentLabel";
import { useContextWords } from "@/features/people/ContextMeter";
import { countUse } from "@/features/telemetry/count";
import { recordFailure } from "@/lib/notify";
import { cn } from "@/lib/utils";
import { openSettings } from "@/state/dialog-store";
import { useConversation } from "./coordinator";
import { compactCount } from "./reset-words";
import { useShownConversation } from "./shown";

/**
 * The coordinator in the send row: how full its conversation is, as a ring round its AI's mark, and the model and effort
 * the next message goes to (`next`, chosen in the settings, never here). What stands here never changes with the usage;
 * the ring's fill and tone say it. With no AI that can run (`next` null), the same place says so in the warning colour;
 * the send waits meanwhile. When setup is the primary action, leave this control for conversation usage and actions.
 * Pressed, it opens the coordinator's surface (CoordinatorSurface).
 */
export function CoordinatorStatus({ next, contextOnly = false }: { next: CoordinatorNextLaunch | null; contextOnly?: boolean }) {
  const { t } = useTranslation("ui");
  const conversation = useConversation(state => state.conversation);
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const words = useContextWords(conversation?.context ?? null);
  if (!conversation) return null;
  const label = next && launchLabel(next);
  // What is drawn for the eye alone, in full for a reader and a pointer's tip.
  const statusLabel = label ? t("coordinatorCard.ai.label", { ai: label.full })
    : contextOnly ? t("coordinatorCard.title") : t("coordinatorCard.ai.none");
  const named = `${statusLabel} ${words.label}`;
  return <>
    {/* As the row's other tools: its ground only when pointed at or open, a finger's height where a finger presses it. Its
        words are cut where they are long; with no room for a few letters (a very narrow phone) they wrap under the mark,
        out of the button's one line, and the mark stands alone. */}
    <button ref={trigger} type="button" data-coordinator-status={contextOnly ? "context" : next ? "" : "none"} aria-haspopup="dialog" aria-expanded={open} aria-label={named} title={named}
      onClick={() => setOpen(value => !value)}
      className={cn("flex h-8 min-w-8 max-w-full cursor-pointer flex-wrap items-center justify-end overflow-hidden rounded-full pr-2 pl-1 text-sm max-[23.24rem]:pr-1.5 max-[23.24rem]:pl-0 outline-none *:h-full hover:bg-hover active:bg-line aria-expanded:bg-hover focus-visible:ring-2 focus-visible:ring-ink/40 narrow:h-11 narrow:min-w-11 pointer-coarse:h-11 pointer-coarse:min-w-11",
        label || contextOnly ? "text-muted hover:text-ink aria-expanded:text-ink" : "text-warn",
        contextOnly && "justify-center px-0 narrow:px-0")}>
      <span className="grid w-6 flex-none place-items-center">
        {label ? <UsageRing percent={words.figure.percent ?? 0} tone={words.figure.tone} open={words.figure.open} round={<AgentMark name={next.agent} className="size-3.5" />} />
          : <Icon name={contextOnly ? "chat" : "caution"} className="size-4" />}
      </span>
      {!contextOnly && <span className="flex max-w-max min-w-0 flex-1 basis-10 items-center pl-1.5">
        {label ? <AgentLabel label={label} mark={false} /> : <span className="min-w-0 cap-truncate">{t("coordinatorCard.ai.setUp")}</span>}
      </span>}
    </button>
    {open && <CoordinatorSurface next={next} conversation={conversation} words={words} anchorRef={trigger} onClose={() => setOpen(false)} />}
  </>;
}

const openCoordinatorAiSettings = () => openSettings("models", "coordinatorAi");

export function CoordinatorSetup({ className }: { className: string }) {
  const { t } = useTranslation("ui");
  return <Button type="button" data-coordinator-setup title={t("coordinatorCard.ai.none")}
    className={cn("flex-none gap-1 rounded-full px-2.5", className)} onClick={openCoordinatorAiSettings}>
    <Icon name="caution" className="size-4 flex-none" />
    <span className="cap-box">{t("coordinatorCard.ai.setUp")}</span>
  </Button>;
}

const launchLabel = (next: CoordinatorNextLaunch) => modelLabel(launchName(next).full);

/**
 * The coordinator's surface, arranged as the plan limits' one is (LimitsMenu): whose it is, one figure with its bar (a
 * line across it where the coordinator resets by itself), then the two ways to start it again: Reset (the conversation
 * stays, the AI starts over with its memo) and Clear conversation (all of it, pressed twice). The gear opens the
 * settings onto the input's AI.
 */
function CoordinatorSurface({ next, conversation, words, anchorRef, onClose }: {
  next: CoordinatorNextLaunch | null; conversation: CoordinatorConversation; words: ReturnType<typeof useContextWords>;
  anchorRef: React.RefObject<HTMLButtonElement | null>; onClose: () => void;
}) {
  const { t } = useTranslation("ui");
  const shown = useShownConversation();
  const disabled = useWriteDisabled();
  const [asking, setAsking] = useState(false);
  useEffect(() => { if (!asking) return; const timer = setTimeout(() => setAsking(false), 4000); return () => clearTimeout(timer); }, [asking]);
  // Reset waits for the answer at work (serve refuses it meanwhile): the coordinator starts again for the next message.
  const { busy, context } = conversation;
  const settings = () => { onClose(); openCoordinatorAiSettings(); };
  const reset = () => {
    onClose();
    void shown.press(conversation.id, "reset", () => useConversation.getState().reset()).catch(error => recordFailure(error, "coordinator reset"));
  };
  const clear = (pressed: HTMLElement) => {
    if (!asking) { setAsking(true); return; }
    const surface = anchorRef.current?.ownerDocument ?? pressed.ownerDocument;
    onClose(); countUse("coord.clear");
    // Emptied, the conversation is written to next: the input takes the focus the closing surface would give back (by the
    // press that cleared it; a press while it clears adds nothing).
    void shown.press(conversation.id, "clear", async () => {
      await useConversation.getState().clear();
      // After the closed surface has given the focus back to its button, and the emptied conversation's input is drawn.
      setTimeout(() => surface.querySelector<HTMLElement>("[data-one-input]")?.focus({ preventScroll: true }));
    })
      .catch(error => recordFailure(error, "coordinator clear"));
  };
  const { figure } = words, used = context?.usedTokens ?? null, window = context?.windowTokens ?? null;
  const resetsAt = conversationBoundary(conversation.autoReset, window)?.tokens ?? null;
  const line = resetsAt !== null && window !== null && resetsAt < window ? resetsAt / window * 100 : null;
  const tokens = used === null ? t("coordinatorCard.context.waiting")
    : window === null ? t("coordinatorCard.context.noWindow") : t("coordinatorCard.context.tokens", { used: compactCount(used), window: compactCount(window) });
  const label = next && launchLabel(next), named = t("coordinatorCard.ai.settings");
  return <Popup open onOpenChange={value => { if (!value) onClose(); }} label={t("coordinatorCard.title")} align="end" className="w-88 p-4 pt-3" anchorRef={anchorRef}
    heading={<span className="flex min-w-0 items-center gap-2">
      <span className="min-w-0 flex-1 truncate">{t("coordinatorCard.title")}</span>
      <Button variant="ghost" size="icon" data-coordinator-settings aria-label={named} title={named} onClick={settings}
        className={cn(HEAD_MARK, "-mr-2 text-muted hover:text-ink narrow:mr-1")}><Icon name="settings" className="size-3.5" /></Button>
    </span>}>
    <div data-coordinator-surface className="pt-2 text-sm">
      <section className="flex flex-col gap-4 pb-4">
        {label ? <div className="flex flex-wrap items-center gap-2">
          <h3 className="m-0 flex items-center gap-2 text-sm font-semibold"><AgentMark name={next.agent} roomy className="size-4" /><span className="cap-box">{agentShortName(next.agent)}</span></h3>
          {/* Whole, wrapped where it is long. With no model chosen there is nothing to say beside the agent. */}
          {next.values.model && <span className="min-w-0 text-xs wrap-anywhere text-muted">{label.full}</span>}
        </div>
          : <div className="-mx-2 -my-2"><SurfaceAction icon="caution" tone="text-warn" onPress={settings}
            name={t("coordinatorCard.ai.setUp")} about={t("coordinatorCard.ai.none")} /></div>}
        {/* The columns of a plan limit's row, so the two surfaces' bars start at one place. */}
        <div className="grid grid-cols-[minmax(0,7.5rem)_minmax(0,1fr)_2.5rem] items-center gap-x-3 gap-y-2">
          <span className="cap-box">{t("coordinatorCard.context.title")}</span>
          <span aria-hidden className={cn("relative h-1.5 rounded-full bg-line", window === null && "invisible")}>
            <span className={cn("block h-full rounded-full", TONE_FILL[figure.tone])} style={{ width: `${figure.percent ?? 0}%` }} />
            {line !== null && <span className="absolute -inset-y-0.75 w-0.5 -translate-x-1/2 rounded-full bg-ink" style={{ left: `${line}%` }} />}
          </span>
          <span className={cn("text-right font-medium tabular-nums cap-box", figure.percent === null ? "text-muted" : TONE_TEXT[figure.tone])}>{words.shown}</span>
          <span className="col-span-full text-xs text-muted">{tokens}{resetsAt !== null && <> · <span data-coordinator-auto-reset>{t("coordinatorCard.context.auto", { tokens: compactCount(resetsAt) })}</span></>}</span>
        </div>
      </section>
      {/* Their grounds reach 8px past the words on every side of the surface, its foot included. */}
      <div className="border-t border-line pt-2">
        <div className="-mx-2 -mb-2 grid">
          <SurfaceAction icon="reload" data-coordinator-reset disabled={disabled || busy || !!shown.closing} onPress={reset}
            name={t("coordinatorCard.reset.action")} about={busy ? t("coordinatorCard.reset.busy") : t("coordinatorCard.reset.about")} />
          <SurfaceAction icon="clear" data-coordinator-clear data-asking={asking || undefined} tone="text-error" asking={asking} disabled={disabled || !!shown.closing} onPress={clear}
            name={asking ? t("coordinatorCard.clearConfirm") : t("coordinatorCard.clear")} about={t("coordinatorCard.clearAbout")} />
        </div>
      </div>
    </div>
  </Popup>;
}

/** One of the surface's actions: its mark, its name, and under it what it does. `asking`: pressed once, on its own ground. */
function SurfaceAction({ icon, name, about, tone = "text-ink", asking = false, disabled = false, onPress, ...data }: {
  icon: "reload" | "clear" | "caution"; name: string; about: string; tone?: "text-ink" | "text-warn" | "text-error"; asking?: boolean; disabled?: boolean; onPress: (pressed: HTMLElement) => void } & Record<`data-${string}`, unknown>) {
  return <button type="button" {...data} disabled={disabled} onClick={event => onPress(event.currentTarget)}
    className={cn("flex min-h-13 w-full cursor-pointer gap-2 rounded-sm px-2 py-2 text-left outline-none hover:bg-hover active:bg-line focus-visible:ring-2 focus-visible:ring-ink/40 disabled:cursor-default disabled:hover:bg-transparent",
      tone, asking && "bg-error/15 hover:bg-error/20", disabled && "text-muted")}>
    <span className="grid h-lh w-4 flex-none place-items-center"><Icon name={icon} className="size-4" /></span>
    <span className="grid min-w-0 gap-0.5"><span className="font-medium">{name}</span><span className="text-xs text-muted">{about}</span></span>
  </button>;
}
