import { Fragment, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { Tip } from "@/components/ui/tip";
import { isComposingKey } from "@/components/ui/composing";
import { cn } from "@/lib/utils";
import { durationText } from "@/lib/media-time";
import { MediaRange } from "./MediaRange";
import { VideoSeek } from "./VideoSeek";
import { tipKey } from "@/features/inbox/ui/tooltip";

/**
 * The viewer's own round button (close, ‹ ›): white over the picture in either theme, a 44px
 * target; its keyboard ring is white to show over the picture, and drawn inside as the row and the viewer clip what runs past.
 */
export const viewerButton = "min-h-11 min-w-11 focus-inset rounded-full text-white hover:bg-white/10 hover:text-white focus-visible:outline-white disabled:opacity-40 narrow:min-h-11 narrow:w-11";
/** The pager's pill. */
export const viewerPill = "flex min-h-11 items-center rounded-full border border-white/20 px-1 text-sm";

/**
 * What the row draws, read from the video at each of its events (the video is the only owner of play, time and sound).
 * `duration` is undefined until the video knows it (before metadata, or a recording whose length is not written).
 */
export type VideoControlsLook = {
  /** `waiting`: meant to play, but what comes next has not arrived. */
  paused: boolean; waiting: boolean; time: number; duration: number | undefined; muted: boolean; volume: number; volumeSettable: boolean; speed: number;
};
type VideoControlsActs = {
  toggle: () => void; seek: (time: number) => void; toggleMute: () => void; setVolume: (volume: number) => void;
  setSpeed: (speed: number) => void;
};
/** The row's last button, one step larger: a body's video opens in the viewer, the viewer's goes to the full screen. */
export type VideoGrow = { label: string; act: () => void; props?: Record<string, string | undefined> };

/** The speeds a person picks from, slow enough to follow an animation frame by frame. */
const VIDEO_SPEEDS = [0.2, 0.5, 1, 2, 3];

/** How far an arrow key moves: five seconds, or one in a recording so short that five would run past it. */
const seekStep = (duration: number) => duration < 30 ? 1 : 5;

/**
 * The keys of a Task video or sound, the ones video sites share; a sound has no `grow`, and its speed is in the browser's own menu. Returns whether the key was one: a letter typed into a field,
 * a key with a modifier, and Space on a button the keyboard walked to are not. The arrows move in the video; where they
 * already move between items (`paged`), they do so with Shift.
 */
export function mediaKey(event: KeyboardEvent, media: Pick<HTMLMediaElement, "currentTime" | "duration" | "playbackRate">,
  act: Pick<VideoControlsActs, "toggle" | "seek" | "toggleMute"> & { setSpeed?: VideoControlsActs["setSpeed"]; grow?: () => void }, paged: boolean): boolean {
  if (event.altKey || event.ctrlKey || event.metaKey || isComposingKey(event)) return false;
  const target = event.target as Element | null;
  const on = (selector: string) => typeof target?.closest === "function" && !!target.closest(selector);
  if (on("select,textarea,[contenteditable],input:not([type=range])")) return false;
  const seek = (way: 1 | -1) => act.seek(media.currentTime + way * seekStep(media.duration));
  const speed = (way: 1 | -1) => {
    const next = way > 0 ? VIDEO_SPEEDS.find(each => each > media.playbackRate) : VIDEO_SPEEDS.filter(each => each < media.playbackRate).at(-1);
    if (next !== undefined) act.setSpeed!(next);
  };
  switch (event.key) {
    case " ": if (on("button,a")) return false; if (!event.repeat) act.toggle(); break;
    case "k": case "K": if (!event.repeat) act.toggle(); break;
    case "ArrowLeft": case "ArrowRight":
      if ((paged && !event.shiftKey) || on("[data-video-volume]")) return false;
      seek(event.key === "ArrowRight" ? 1 : -1); break;
    case "m": case "M": if (!event.repeat) act.toggleMute(); break;
    case "f": case "F": if (!act.grow) return false; if (!event.repeat) act.grow(); break;
    case "<": case ">": if (!act.setSpeed) return false; speed(event.key === ">" ? 1 : -1); break;
    default: return false;
  }
  return true;
}

/** The card leaves the focus where it is, however it opened: a body's keys work only inside the video's frame. */
const keepFocus = (event: Event) => event.preventDefault();

/** An info mark whose card lists the keys `mediaKey` takes here. Not on a touch screen, which has no keys to press. */
function VideoKeys({ viewer, paged, duration, grow, className }: { viewer: boolean; paged: boolean; duration: number | undefined; grow: string; className?: string }) {
  const { t } = useTranslation("reader");
  const rows: [string, string[]][] = [
    [t("imageSlider.keys.play"), ["Space", "K"]],
    [t("imageSlider.keys.seek", { seconds: seekStep(duration ?? Infinity) }), paged ? ["Shift", "←", "→"] : ["←", "→"]],
    ...paged ? [[t("imageSlider.keys.move"), ["←", "→"]] as [string, string[]]] : [],
    [t("imageSlider.mute"), ["M"]],
    [t("imageSlider.speed"), ["<", ">"]],
    [grow, ["F"]],
    ...viewer ? [[t("imageSlider.closeMedia"), ["Esc"]] as [string, string[]]] : [],
  ];
  return <Tip hover side="top" heading={t("imageSlider.keys.title")} onOpenAutoFocus={keepFocus} onCloseAutoFocus={keepFocus} data-video-keys-card
    className="w-72 p-3" body={<>
      <dl className="mt-2 grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-1.5 text-xs">
        {rows.map(([label, keys]) => <Fragment key={label}><dt>{label}</dt>
          <dd className="m-0 flex justify-end gap-1">{keys.map(key => <kbd key={key} className="min-w-5 rounded-control border border-line px-1 text-center font-sans text-xs text-muted">{key}</kbd>)}</dd></Fragment>)}
      </dl>
      {!viewer && <p className="mt-2 text-xs text-muted">{t("imageSlider.keys.when")}</p>}
    </>}>
    <Button type="button" variant="quiet" size="icon" data-video-keys aria-label={t("imageSlider.keys.title")} className={className}><Icon name="info" /></Button>
  </Tip>;
}

/**
 * Every Task video's one speed control: the OS menu, so a phone opens its own large picker. Closed, it says the speed
 * the video plays at; a speed set elsewhere (the browser's full-screen menu) is shown as one more choice.
 */
function VideoSpeed({ speed, choose, className }: { speed: number; choose: (speed: number) => void; className?: string }) {
  const { t } = useTranslation("reader");
  const options = useMemo(() => {
    const speeds = VIDEO_SPEEDS.includes(speed) ? VIDEO_SPEEDS : [...VIDEO_SPEEDS, speed].sort((a, b) => a - b);
    return speeds.map(choice => <option key={choice} value={String(choice)} className="bg-raised text-ink">{choice}x</option>);
  }, [speed]);
  return <select name="speed" data-video-speed aria-label={t("imageSlider.speed")} value={String(speed)}
    onChange={event => choose(Number(event.currentTarget.value))}
    className={cn("cursor-pointer appearance-none text-center", className, words)}>
    {options}
  </select>;
}

/** A control over the picture: round and white; a finger's reach runs on past it (`touch-target`). It stands on a `ground` of its own or shares one. */
const face = "size-9 [&_svg]:size-5 focus-inset rounded-full text-current hover:bg-current/15 hover:text-current focus-visible:outline-current tightrow:pointer-fine:size-8";
/** Those that share a ground stand closer in a mouse's narrowest row, so that all the buttons fit on it. */
const sharedFace = cn(face, "minirow:pointer-fine:w-7");
/** What is read rather than drawn, the time and the speed: one size of type. */
const words = "text-sm font-medium tabular-nums tightrow:text-xs";
/** What tells controls from the picture under them, whatever it shows: dark enough for white on a white picture. */
const ground = "flex flex-none cursor-default items-center rounded-full bg-scrim/70 ring-1 ring-current/15 ring-inset group-data-shown/controls:pointer-events-auto";

/**
 * A Task video's controls, over the foot of its picture: the same in a body and in the viewer. Each group stands on its
 * own ground, and a press between them is a press on the picture. Hidden, they take no press but still take the focus,
 * which brings them back. Only a view: each control calls the video, and draws what it read.
 */
export function VideoControls({ src, shown, look, act, grow, viewer, paged }: {
  src: string; shown: boolean; look: VideoControlsLook; act: VideoControlsActs; grow: VideoGrow; viewer: boolean; paged: boolean;
}) {
  const { t } = useTranslation("reader");
  const known = look.duration !== undefined;
  const time = known ? Math.min(look.time, look.duration!) : look.time;
  const timeWords = durationText(time);
  const durationWords = known ? durationText(look.duration!) : "";
  const level = look.muted ? 0 : look.volume;
  const quiet = look.muted || look.volume === 0;
  /** An icon's name, and at its tip's end the key that does the same. */
  const named = (label: string, key: string, shortcut = key) => ({ "aria-label": label, title: label, ...tipKey(key), "aria-keyshortcuts": shortcut });
  return <>
  {/* Said over the picture whether the controls stand there or not; a wait too short to notice shows none. */}
  {look.waiting && <span data-video-waiting aria-hidden="true" className="pointer-events-none absolute inset-0 grid animate-fade place-items-center text-white [animation-delay:var(--motion-slow)]">
    <span className="grid place-items-center rounded-full bg-scrim/70 p-1"><Icon name="pending" className="size-8 animate-spin [stroke-width:1.25]" /></span></span>}
  <div data-video-controls data-shown={shown || undefined} aria-busy={look.waiting || undefined}
    className="group/controls pointer-events-none absolute inset-0 flex flex-col justify-end px-2 pb-2 text-sm text-white opacity-0 transition-opacity duration-(--motion-fast) [container:media-row/size] data-shown:opacity-100">
    <VideoSeek src={src} name="seek" data-video-seek aria-label={t("imageSlider.seek")} aria-valuetext={known ? `${timeWords} / ${durationWords}` : timeWords}
      max={look.duration ?? 0} step="any" value={known ? time : 0} pace={look.paused || look.waiting ? 0 : look.speed} disabled={!known}
      onChange={event => act.seek(Number(event.currentTarget.value))} className="relative mx-1 tightrow:mx-0 group-data-shown/controls:pointer-events-auto" />
    <div className="mx-1 mb-1 flex flex-wrap items-center gap-2 tightrow:mx-0 tightrow:mb-0 minirow:gap-1">
      <span className={ground}>
        <Button type="button" variant="quiet" size="icon" data-video-play {...named(look.paused ? t("imageSlider.play") : t("imageSlider.pause"), "Space")}
          onClick={act.toggle} className={face}><Icon name={look.paused ? "play" : "pause"} /></Button>
      </span>
      <span className={ground}>
        <Button type="button" variant="quiet" size="icon" data-video-mute {...named(quiet ? t("imageSlider.unmute") : t("imageSlider.mute"), "M")}
          onClick={act.toggleMute} className={face}><Icon name={quiet ? "muted" : "sound"} /></Button>
        {/* The level is the viewer's; a phone's width keeps the mute button alone, as the device sets the level. */}
        {viewer && look.volumeSettable && <MediaRange name="volume" data-video-volume aria-label={t("imageSlider.volume")} aria-valuetext={`${Math.round(level * 100)}%`}
          max={1} step={0.05} value={level} onChange={event => act.setVolume(Number(event.currentTarget.value))} className="mr-4 h-9 w-20 flex-none tightrow:hidden low:hidden" />}
      </span>
      {/* The length joins once the video knows it (until then the seek waits; no made-up 0:00). The time takes the room
          the buttons leave: too little for both beside each other, the length stands under the time; too little for that,
          the two go to a line above, so that the buttons stay on one. */}
      <span className="flex min-w-min flex-[1_0_min-content] minirow:order-first minirow:basis-full">
        <span data-video-time className={cn(ground, words, "h-9 min-w-min flex-initial flex-wrap content-center justify-center gap-x-1 gap-y-2 px-3 *:cap-box whitespace-nowrap tightrow:px-2 tightrow:pointer-fine:h-8")}>
          <span>{timeWords}</span>{known && <span className="font-normal opacity-80">/ {durationWords}</span>}
        </span>
      </span>
      <span className={cn(ground, "ml-auto")}>
        <VideoSpeed speed={look.speed} choose={act.setSpeed} className={sharedFace} />
        <VideoKeys viewer={viewer} paged={paged} duration={look.duration} grow={grow.label} className={cn(sharedFace, "pointer-coarse:hidden")} />
        {/* Drawn out to the edge of its box, unlike the others: a smaller box makes it look their size. */}
        <Button type="button" variant="quiet" size="icon" data-video-grow {...grow.props} {...named(grow.label, "F")} onClick={grow.act} className={cn(sharedFace, "[&_svg]:size-4")}>
          <Icon name="expand" /></Button>
      </span>
    </div>
  </div>
  </>;
}
