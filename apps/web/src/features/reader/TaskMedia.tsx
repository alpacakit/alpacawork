import { useLayoutEffect, useRef, useState, type VideoHTMLAttributes } from "react";
import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";
import { Icon } from "@/components/ui/icon";
import { cn } from "@/lib/utils";
import { mediaKind, type MediaKind } from "@/domain/task-files";
import { durationText } from "@/lib/media-time";
import { ESCAPE_LAYER, useEscapeLayer } from "@/lib/escape-layer";
import { emptyPicture, mediaSeconds, mediaSize, noteMediaSize } from "./media-size";
import { useNearView } from "./near-view";
import { embedFrame } from "./EmbedFrame";
import { VideoControls, mediaKey, type VideoControlsLook } from "./VideoControls";
import { useControlsShown } from "./video-controls-shown";
import { notify, recordFailure } from "@/lib/notify";

// Videos and sounds, including portals in the coordinator's document. Independently opened original-file tabs are not Task players.
const taskMedia = new Set<HTMLMediaElement>();
const taskVideos = new Set<HTMLVideoElement>();
/** The players a person works, in the bodies and in the viewer; `keep` writes down where the video stands. */
const players = new Map<HTMLVideoElement, { src: string; viewer: boolean; keep: () => void }>();
/** Where each recording was last left in this visit. Every place that shows it starts there: the viewer, a frame opened large, the body again. */
const places = new Map<string, number>();
/** The recording that was playing in a body's player as the page took that player away. */
let taken: { src: string; at: number } | null = null;
const plays = (video: HTMLVideoElement) => !video.paused && !video.ended;
const onScreen = (video: HTMLVideoElement) => video.isConnected && video.checkVisibility?.() !== false;

/**
 * Whether a body's player that has just appeared takes over a recording already playing: opening a frame large, and
 * closing it, builds the page again round the same video. The old player leaves just before the new one comes, or just after.
 */
const takesOver = (src: string) => [...players].some(([video, player]) => player.src === src && plays(video)) ||
  (taken?.src === src && performance.now() - taken.at < 1000);

/** A person may start another video or sound, but two Task players never play together. */
export function pauseTaskMedia(except?: HTMLMediaElement) {
  taskMedia.forEach(media => {
    if (media !== except) media.pause();
  });
}

/**
 * Every start of a Task player. A start the player was stopped out of before its data came (the viewer opened, another
 * player began) is no failure; the browser refusing, or having nothing it can play, is.
 */
export async function playTaskMedia(media: HTMLMediaElement) {
  try { await media.play(); }
  catch (error) { if ((error as DOMException).name !== "AbortError") throw error; }
}

// One speed for every Task video in this visit: the next slide, a reopened video and the body's videos all play at
// the speed last chosen, and a reload starts again at 1x. Each video still reads its own speed back to draw it.
let videoSpeed = 1;
function applySpeed(video: HTMLVideoElement) {
  // The default too: the browser resets the speed to it whenever the element loads its source again.
  video.defaultPlaybackRate = videoSpeed;
  video.playbackRate = videoSpeed;
}
// The speed each video last played at: a `ratechange` that moved only its default (a video that refused the speed
// itself) is not a new speed, so a refusing video never hands its old speed back to the others.
const playedSpeed = new WeakMap<HTMLVideoElement, number>();
/**
 * A speed set on any Task video, by this app's control or the browser's own (its full-screen menu), becomes the one
 * speed: every video's `ratechange` comes here. The others already at it write nothing, so the echo stops at once.
 */
function shareSpeed(from: HTMLVideoElement) {
  const speed = from.playbackRate;
  if (playedSpeed.get(from) === speed) return;
  playedSpeed.set(from, speed);
  if (speed === videoSpeed) return;
  videoSpeed = speed;
  taskVideos.forEach(video => {
    if (video.playbackRate === videoSpeed && video.defaultPlaybackRate === videoSpeed) return;
    try { applySpeed(video); } catch (error) { recordFailure(error, "task video speed"); }
  });
}

/**
 * The body's player the viewer was opened from, and what it was showing then, so one recording plays on through both. One at a time: only one viewer is open.
 */
type Opened = { video: HTMLVideoElement; src: string; playing: boolean; frame: string | undefined };
let opened: Opened | null = null;

/** The picture on show, so the viewer stands with it from its first paint instead of black until its own video loads. */
function frameOf(video: HTMLVideoElement): string | undefined {
  if (video.readyState < video.HAVE_CURRENT_DATA || !video.videoWidth) return undefined;
  try {
    const canvas = video.ownerDocument.createElement("canvas");
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    canvas.getContext("2d")!.drawImage(video, 0, 0);
    return canvas.toDataURL("image/jpeg", 0.9);
  } catch { return undefined; } // Only the wait looks different: the video itself is still opened.
}

/** What the viewer goes on from, when it opens on the video a body's player was opened from. */
export const openedVideo = (src: string): Readonly<Opened> | null => opened?.src === src ? opened : null;

/** The viewer closes: the bodies' videos take the places it leaves them at, and the one it was opened from plays on if it was playing there. */
export function returnVideos() {
  const from = opened;
  opened = null;
  let playing = false;
  players.forEach((player, video) => {
    if (!player.viewer) return;
    player.keep();
    if (player.src === from?.src && plays(video)) playing = true;
  });
  players.forEach((player, video) => {
    const place = places.get(player.src);
    if (!player.viewer && place !== undefined && place !== video.currentTime) video.currentTime = place;
  });
  if (playing && from?.video.isConnected) playTaskMedia(from.video).catch(error => recordFailure(error, "task video going on after the viewer"));
}

type TaskVideoProps = VideoHTMLAttributes<HTMLVideoElement> & {
  src: string; viewer?: boolean;
  /** Play as soon as it stands here, from where the recording was left. */
  goOn?: boolean;
  /** Its data is asked for at once, not as it comes near the view: a slide beside the one on show. */
  atOnce?: boolean;
  /** The arrow keys move between this and the items beside it; with Shift they move in the video. */
  paged?: boolean;
  /** Opens the viewer from a body's player; without it, the row's last button goes to the full screen. */
  expand?: { open: (from: HTMLElement | null) => void; props?: Record<string, string | undefined> };
};
type WebKitVideo = HTMLVideoElement & {
  webkitEnterFullscreen?: () => void; webkitExitFullscreen?: () => void; webkitDisplayingFullscreen?: boolean;
};
/** Not zero: a phone draws the first picture of a video only once it is asked for a time in it. */
const START = 0.001;
const initialLook: VideoControlsLook = { paused: true, waiting: false, time: 0, duration: undefined, muted: false, volume: 1, volumeSettable: false, speed: 1 };

/**
 * The box a video stands in: the picture's size, but never too small for the controls. Past a small or an upright picture
 * it is black, and a low one stands at its top, clear of them.
 */
const videoFrame = "relative flex min-h-40 w-fit max-w-full flex-col items-center bg-scrim bg-clip-padding before:w-80 before:max-w-full before:content-['']";
const viewerVideoFrame = "max-h-full overflow-hidden rounded-box";
/** The viewer's box, and the picture in it: the still of a video beside the one on show has both too, so that nothing moves as it becomes that one. */
export const viewerVideoBox = cn(videoFrame, viewerVideoFrame);
export const viewerVideoPicture = "block h-auto min-h-0 max-h-(--picture-height) w-auto max-w-full object-contain";

const onControls = (event: { target: EventTarget }) => !!(event.target as Element).closest("[data-video-controls]");

/**
 * A Task video with its controls over it, the same in a body and in the viewer; `controls={false}` is the bare
 * picture (a poster). The browser's own controls stand only in its full screen. A source owns one lifetime.
 */
export function TaskVideo(props: TaskVideoProps) {
  return <TaskVideoSource key={props.src} {...props} />;
}

function TaskVideoSource({ src, className, controls = true, viewer = false, paged = false, goOn = false, atOnce = false, expand, poster,
  onLoadedMetadata, onPlay, onError, onClick, ...props }: TaskVideoProps) {
  const { t } = useTranslation("reader");
  const [video, setVideo] = useState<WebKitVideo | null>(null);
  const [failed, setFailed] = useState(false);
  const near = useNearView(video, viewer || goOn || atOnce);
  // Until the video's own size is here, an empty poster of the size it is known to have keeps its room.
  const [room, setRoom] = useState(() => viewer ? undefined : mediaSize(src));
  // With no size to keep, the player would stand as a small box and then grow. It says so until it has its size.
  const [unsized, setUnsized] = useState(() => !viewer && !mediaSize(src));
  const [restoreAt] = useState(() => {
    players.forEach((player, playing) => { if (player.src === src && plays(playing)) player.keep(); });
    return places.get(src) || START;
  });
  const [look, setLook] = useState(() => ({ ...initialLook, time: restoreAt, duration: mediaSeconds(src), paused: !goOn }));
  const frame = useRef<HTMLSpanElement>(null);
  const [busy, setBusy] = useState(false);
  const { shown, wake, left, focused, press } = useControlsShown(frame, !look.paused);
  /** A finger pressed the picture while its controls were hidden: the tap brings them, and only the next one pauses. */
  const uncovers = useRef(false);
  /** The press began on a control. Let go over the picture, it is a click on the frame, which both stand in. */
  const fromControl = useRef(false);
  // What a press on the video comes to when it fails is said as the app says any failure, in the video's window.
  const said = { play: () => t("imageSlider.playFailed"), fullscreen: () => t("imageSlider.fullScreenFailed"), controls: () => t("imageSlider.controlsFailed") };
  const fail = (kind: keyof typeof said, cause?: unknown) => {
    if (cause !== undefined) recordFailure(cause, `task video ${kind}`);
    notify.error(said[kind](), { id: `task-video:${kind}` });
  };
  // Request lifetime and WebKit's event-only state belong here; `look`/`busy` only render what this element says.
  const life = useRef({ alive: false, request: 0, pending: false, webkit: false, volumeSettable: false,
    takesOver: false, kept: undefined as number | undefined });
  // Only a move is written down, so a second player of the recording, standing still, never takes its place back.
  const keep = () => {
    const state = life.current;
    if (!video || state.kept === undefined || !Number.isFinite(video.currentTime) || video.currentTime === state.kept) return;
    state.kept = video.currentTime;
    places.set(src, state.kept);
  };
  /** Where it stands and how long it is: its own word once it has loaded, until then the place and length known here. */
  const stand = (element: HTMLVideoElement) => {
    const loaded = element.readyState >= 1, length = loaded ? element.duration : mediaSeconds(src);
    return { loaded, time: loaded && Number.isFinite(element.currentTime) ? Math.max(0, element.currentTime) : places.get(src) ?? restoreAt,
      duration: length !== undefined && Number.isFinite(length) && length > 0 ? length : undefined };
  };
  const refresh = () => {
    if (!video || !life.current.alive) return;
    const full = life.current.pending || life.current.webkit || video.ownerDocument.fullscreenElement === video;
    video.controls = full;
    video.toggleAttribute("data-video-fullscreen", full);
    keep();
    setBusy(full);
    // Until it has loaded, the row says what it is about to do: stand at, or go on from, that place.
    const { loaded, time, duration } = stand(video);
    const paused = loaded ? !plays(video) : video.paused && !goOn;
    const next: VideoControlsLook = { paused, waiting: !paused && (video.seeking || video.readyState < video.HAVE_FUTURE_DATA), time, duration,
      muted: video.muted, volume: video.volume, volumeSettable: life.current.volumeSettable, speed: video.playbackRate };
    setLook(before => before.paused === next.paused && before.waiting === next.waiting && before.time === next.time && before.duration === next.duration &&
      before.muted === next.muted && before.volume === next.volume && before.volumeSettable === next.volumeSettable &&
      before.speed === next.speed ? before : next);
  };
  const exitFullscreen = async () => {
    if (!video) return;
    try {
      if (video.ownerDocument.fullscreenElement === video) await video.ownerDocument.exitFullscreen();
      else if (life.current.webkit || video.webkitDisplayingFullscreen) video.webkitExitFullscreen?.();
    } catch (error) {
      if (life.current.alive) fail("fullscreen", error);
      else recordFailure(error, "task video leaving fullscreen during cleanup");
    }
  };
  useLayoutEffect(() => {
    if (!video) return;
    const state = life.current;
    const at = video.ownerDocument;
    state.alive = true;
    taskVideos.add(video);
    taskMedia.add(video);
    if (controls) {
      state.takesOver = !viewer && takesOver(src);
      players.set(video, { src, viewer, keep });
    }
    // Probe a disposable element, never the person's playing volume. Some platforms deliberately make this read-only.
    if (controls) {
      try { const probe = at.createElement("video"); probe.volume = 0.5; state.volumeSettable = probe.volume === 0.5; }
      catch { state.volumeSettable = false; }
    }
    try { applySpeed(video); } catch (error) { recordFailure(error, "task video speed"); }
    playedSpeed.set(video, video.playbackRate);
    const events = controls ? ["play", "pause", "ended", "timeupdate", "durationchange", "loadedmetadata", "volumechange", "emptied", "seeking", "seeked", "waiting", "playing", "canplay"] : [];
    events.forEach(name => video.addEventListener(name, refresh));
    const rate = () => { shareSpeed(video); refresh(); };
    video.addEventListener("ratechange", rate);
    const changed = () => { state.pending = false; refresh(); };
    const rejected = () => { state.pending = false; fail("fullscreen"); refresh(); };
    const began = () => { state.webkit = true; state.pending = false; refresh(); };
    const ended = () => { state.webkit = false; state.pending = false; refresh(); };
    if (controls) {
      at.addEventListener("fullscreenchange", changed);
      video.addEventListener("fullscreenerror", rejected);
      video.addEventListener("webkitbeginfullscreen", began);
      video.addEventListener("webkitendfullscreen", ended);
    }
    const stop = () => { state.request++; video.pause(); };
    at.defaultView?.addEventListener("pagehide", stop);
    // Asked for at once, while the press that opened the viewer still counts: a phone starts a video with sound only then.
    // A browser that refuses leaves it paused at its place, ready to be played.
    if (goOn) playTaskMedia(video).catch(error => { recordFailure(error, "task video going on in the viewer"); refresh(); });
    refresh();
    return () => {
      void exitFullscreen();
      keep();
      if (controls && !viewer && plays(video)) taken = { src, at: performance.now() };
      state.alive = false; state.request++; state.pending = false; state.webkit = false;
      taskVideos.delete(video);
      taskMedia.delete(video);
      players.delete(video);
      at.defaultView?.removeEventListener("pagehide", stop);
      events.forEach(name => video.removeEventListener(name, refresh));
      video.removeEventListener("ratechange", rate);
      at.removeEventListener("fullscreenchange", changed);
      video.removeEventListener("fullscreenerror", rejected);
      video.removeEventListener("webkitbeginfullscreen", began);
      video.removeEventListener("webkitendfullscreen", ended);
      video.pause();
      video.controls = false;
    };
    // Each mounted element/source owns these subscriptions; media events read live values, not a captured render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [video, viewer, controls]);

  const toggle = async () => {
    if (!video) return;
    const state = life.current;
    const request = ++state.request;
    if (!video.paused && !video.ended) { video.pause(); refresh(); return; }
    try {
      const playing = playTaskMedia(video);
      refresh();
      await playing;
      if (!state.alive || request !== state.request) video.pause();
    } catch (error) {
      if (state.alive && request === state.request) { fail("play", error); refresh(); }
    }
  };
  const fullScreen = async () => {
    if (!video) return;
    const state = life.current;
    if (state.pending || state.webkit || video.ownerDocument.fullscreenElement === video) return;
    state.pending = true;
    refresh(); // Native controls must be ready before the user-activated browser call.
    try {
      if (video.requestFullscreen) await video.requestFullscreen();
      else if (video.webkitEnterFullscreen) { video.webkitEnterFullscreen(); state.webkit = !!video.webkitDisplayingFullscreen; }
      else throw new Error("Video fullscreen is unavailable");
      if (!state.alive) await exitFullscreen();
    } catch (error) {
      if (state.alive) fail("fullscreen", error);
    } finally { state.pending = false; refresh(); }
  };
  useEscapeLayer(busy, ESCAPE_LAYER.image + 1, () => {
    void exitFullscreen();
  });
  // Native media events may be queued. Read after a write too, so an immediate second input sees the real value.
  const change = (write: (element: WebKitVideo) => void) => {
    if (!video) return;
    try { write(video); }
    catch (error) { fail("controls", error); } finally { refresh(); }
  };

  // Changing the speed keeps the position: only the rate is written, never the time. The pressed video's failure is
  // said for it; the others follow from its `ratechange`.
  const act = { toggle: () => { void toggle(); },
    seek: (time: number) => change(element => {
      const { loaded, duration } = stand(element);
      if (!Number.isFinite(time) || !duration) return;
      const to = Math.max(0, Math.min(time, duration));
      // A place picked before the video has come is where it starts once it has.
      if (loaded) element.currentTime = to; else places.set(src, to);
    }),
    toggleMute: () => change(element => { const quiet = element.muted || element.volume === 0; if (quiet && element.volume === 0 && life.current.volumeSettable) element.volume = 1; element.muted = !quiet; }),
    setVolume: (volume: number) => change(element => { if (life.current.volumeSettable) { element.volume = Math.max(0, Math.min(volume, 1)); element.muted = false; } }),
    setSpeed: (speed: number) => change(element => { element.playbackRate = speed; shareSpeed(element); }) };
  const open = () => {
    if (!video) return;
    if (video.readyState >= 1) places.set(src, video.currentTime);
    opened = { video, src, playing: plays(video), frame: frameOf(video) };
    expand!.open(frame.current);
  };
  // One step larger, and from the full screen back.
  const grow = () => { if (busy) void exitFullscreen(); else if (expand) open(); else void fullScreen(); };
  const onKey = (event: KeyboardEvent) => {
    if (!video) return;
    const { time, duration = NaN } = stand(video);
    if (!mediaKey(event, { currentTime: time, duration, playbackRate: video.playbackRate }, { ...act, grow }, paged && !busy)) return;
    wake();
    event.preventDefault();
    event.stopPropagation();
  };
  const latestKey = useRef(onKey);
  latestKey.current = onKey;
  // The viewer's video takes its keys wherever the focus is in the viewer; a body's only while the focus is in it.
  useLayoutEffect(() => {
    const target = controls && (viewer ? video?.ownerDocument : frame.current);
    if (!target) return;
    const listener = (event: Event) => latestKey.current(event as KeyboardEvent);
    target.addEventListener("keydown", listener, true);
    return () => target.removeEventListener("keydown", listener, true);
  }, [video, viewer, controls]);

  // A click on the picture or on the black beside it. The picture takes its own: a browser hands a finger's press near a
  // control to that control, unless what the finger is on takes clicks itself.
  const pressed = () => { if (uncovers.current) wake(); else if (!busy) void toggle(); };
  if (failed) return controls
    ? <span data-video-error role="status" className={cn("block text-sm text-muted", className)}>
        {t("image.videoUnavailable", { name: props["aria-label"] ?? src })}
      </span>
    : <span data-video-error aria-hidden="true" className={cn("flex items-center justify-center text-white/70", className)}>
        <Icon name="error" className="size-5" />
      </span>;
  const player = <video ref={setVideo} data-task-video data-video-fullscreen={busy ? "" : undefined}
    src={`${src}#t=${restoreAt}`} controls={busy} playsInline preload={near ? "metadata" : "none"}
    data-unsized={unsized ? "" : undefined} poster={poster ?? (room && emptyPicture(room))} className={className} {...props} onPlay={event => { if (controls) wake(); pauseTaskMedia(event.currentTarget); onPlay?.(event); }}
    onLoadedMetadata={event => {
      noteMediaSize(src, event.currentTarget.videoWidth, event.currentTarget.videoHeight);
      setRoom(undefined);
      setUnsized(false);
      if (controls && video) {
        const others = [...players].filter(([other, player]) => other !== video && player.src === src && plays(other));
        others.forEach(([, player]) => player.keep());
        const place = places.get(src);
        if (place !== undefined) change(media => { media.currentTime = Number.isFinite(media.duration) ? Math.min(place, media.duration) : place; });
        life.current.kept = place ?? Math.min(video.currentTime, START);
        if (life.current.takesOver && onScreen(video) && !others.some(([other]) => onScreen(other)))
          playTaskMedia(video).catch(error => { recordFailure(error, "task video going on in another frame"); refresh(); });
      }
      onLoadedMetadata?.(event);
      refresh();
    }}
    onClick={event => { if (controls) pressed(); onClick?.(event); }}
    onError={event => { setFailed(true); onError?.(event); }} />;
  if (!controls) return player;
  // A press with the mouse leaves the focus on the player, not on the button pressed, so Space still plays and pauses.
  return <span ref={frame} tabIndex={-1} data-video-frame className={cn(!viewer && embedFrame, videoFrame, shown ? "cursor-pointer" : "cursor-none", "outline-none", viewer ? viewerVideoFrame : "keys:focus:outline-2 keys:focus:outline-solid keys:focus:outline-(--focus-ring)")}
    onPointerMove={event => { if (event.pointerType === "mouse") wake(onControls(event)); }} onPointerLeave={event => { if (event.pointerType === "mouse") left(); }}
    onPointerDown={event => { uncovers.current = event.pointerType !== "mouse" && !shown; fromControl.current = onControls(event); if (fromControl.current) press(event); }} onFocus={focused}
    onClick={event => { if (event.target === frame.current && !fromControl.current) pressed(); }}
    onMouseDown={event => {
      if ((event.target as Element).closest("input,select")) return;
      event.preventDefault();
      frame.current?.focus({ preventScroll: true });
    }}>{player}
    <VideoControls src={src} shown={shown} viewer={viewer} paged={paged} look={look} act={{ ...act, setSpeed: speed => { act.setSpeed(speed);
      // Picked with the pointer, the choice is over; the keyboard may still be going through the speeds.
      if (document.documentElement.dataset.input !== "keyboard") frame.current?.focus({ preventScroll: true }); } }}
      grow={expand ? { label: t("imageSlider.expandVideo"), act: open, props: expand.props } : { label: t("imageSlider.fullScreen"), act: grow }} />
  </span>;
}

type VideoPosterProps = { src: string; className?: string; pictureClassName?: string; badge?: false | "overlay" | "beside"; atOnce?: boolean; onError?: () => void };

/** A still first frame for the file sheet, attachment card, and neighbouring slide. */
export function VideoPoster(props: VideoPosterProps) {
  return <VideoPosterSource key={props.src} {...props} />;
}

function VideoPosterSource({ src, className, pictureClassName = "size-full object-contain", badge = "overlay", atOnce, onError }: VideoPosterProps) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [captured, setCaptured] = useState(false);
  const [duration, setDuration] = useState(() => mediaSeconds(src));
  const [failed, setFailed] = useState(false);
  const frameClassName = cn("pointer-events-none", pictureClassName);
  const capture = (event: { currentTarget: HTMLVideoElement }) => {
    const video = event.currentTarget;
    const frame = canvas.current;
    if (!frame || video.seeking || video.readyState < video.HAVE_CURRENT_DATA || !video.videoWidth || !video.videoHeight)
      return;
    const context = frame.getContext("2d");
    if (!context) return;
    frame.width = video.videoWidth;
    frame.height = video.videoHeight;
    try { context.drawImage(video, 0, 0); }
    catch { return; } // Keep the native preview if the frame cannot be copied.
    setCaptured(true);
    // This player exists only for the still. Opening the file mounts a separate player.
    video.removeAttribute("src");
    video.load();
  };
  const time = !failed && duration !== undefined && Number.isFinite(duration) ? durationText(duration) : null;
  const beside = badge === "beside";
  const poster = <span className={cn("relative block overflow-hidden bg-black", beside ? "h-6.5 w-11.5 rounded-control border border-line" : className)}>
    {!captured && <TaskVideo src={src} controls={false} atOnce={atOnce} tabIndex={-1} aria-hidden="true" className={frameClassName}
      onLoadedMetadata={event => setDuration(event.currentTarget.duration)} onLoadedData={capture} onSeeked={capture}
      onError={() => { setFailed(true); onError?.(); }} />}
    <canvas ref={canvas} hidden={!captured} aria-hidden="true" className={frameClassName} />
    {badge === "overlay" && !failed && <span aria-hidden="true" className="absolute bottom-1 left-1 flex items-center gap-1 rounded-mark bg-scrim/70 px-1 py-0.5 text-xs leading-none tabular-nums text-white">
      <span>▶</span>{time}
    </span>}
    {beside && !failed && <span aria-hidden="true" className="absolute inset-0 grid place-items-center bg-scrim/40 text-white">
      <Icon name="play" className="size-4 drop-shadow-media" />
    </span>}
  </span>;
  if (!beside) return poster;
  // Reserve the frame and hh:mm:ss before metadata loads. Late metadata leaves the frame on show, with the room of a short
  // time beside it, so that it stands still as the time comes.
  const waiting = duration === undefined && !failed;
  return <span className={cn("flex min-w-25 items-center justify-end gap-1.5 text-xs tabular-nums text-muted",
    waiting && "animate-fade [animation-delay:var(--motion-slow)]")}>
    {poster}{(time || waiting) && <span className={cn("whitespace-nowrap", waiting && "invisible")}>{time ?? durationText(0)}</span>}
  </span>;
}

/** What a media file says when it cannot be shown or played here, by its kind. */
export function mediaUnavailable(t: TFunction<"reader">, kind: MediaKind | null, name: string) {
  return kind === "video" ? t("image.videoUnavailable", { name }) : kind === "audio" ? t("image.audioUnavailable", { name }) : t("image.unavailable", { name });
}

/**
 * A sound: the browser's own player, which every platform draws with play, position and volume. It joins the Task
 * players, so starting it pauses a playing video. `onError` is a source it cannot play (a codec, a broken file).
 */
export function TaskAudio({ src, label, className, onError }: { src: string; label: string; className?: string; onError?: () => void }) {
  const [audio, setAudio] = useState<HTMLAudioElement | null>(null);
  useLayoutEffect(() => {
    if (!audio) return;
    taskMedia.add(audio);
    const stop = () => audio.pause();
    const view = audio.ownerDocument.defaultView;
    view?.addEventListener("pagehide", stop);
    return () => { taskMedia.delete(audio); view?.removeEventListener("pagehide", stop); audio.pause(); };
  }, [audio]);
  return <audio key={src} ref={setAudio} data-task-audio src={src} controls preload="metadata" aria-label={label}
    className={cn("block w-full max-w-md", className)} onPlay={event => pauseTaskMedia(event.currentTarget)} onError={onError} />;
}

/** A sound's still picture: its mark on a tile, where an image or a video shows a frame. */
export function AudioTile({ className }: { className?: string }) {
  return <span data-audio-tile className={cn("grid place-items-center bg-surface text-muted", className)}><Icon name="sound" className="size-5" /></span>;
}

/** A media file's still picture: a video's first frame, a sound's tile, or the image itself (a report row, a coordinator message). */
export function MediaThumb({ name, src, className, badge }: { name: string; src: string; className?: string; badge?: VideoPosterProps["badge"] }) {
  const kind = mediaKind(name);
  return kind === "video"
    ? <VideoPoster src={src} className={className} badge={badge} />
    : kind === "audio" ? <AudioTile className={className} />
    : <img src={src} alt="" loading="lazy" className={cn("object-cover object-left-top", className)} />;
}

/**
 * A body's video that opens in the viewer, shared by MarkdownMedia and DeliverablePartView. One that does not know its
 * size is held back only for a wait too short to notice: a slow or stopped load shows the box and its controls.
 */
export function ExpandableTaskVideo({ src, label, className, onError, onExpand, triggerProps }: {
  src: string; label: string; className?: string; onError?: () => void;
  onExpand?: (from: HTMLElement | null) => void; triggerProps?: Record<string, string | undefined>;
}) {
  return <span className="block w-fit max-w-full has-data-unsized:animate-fade has-data-unsized:[animation-delay:var(--motion-slow)]">
    <TaskVideo src={src} aria-label={label} onError={onError} className={className} expand={onExpand && { open: onExpand, props: triggerProps }} />
  </span>;
}
