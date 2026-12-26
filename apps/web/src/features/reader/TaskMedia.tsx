import { useLayoutEffect, useRef, useState, type VideoHTMLAttributes } from "react";
import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";
import { Icon } from "@/components/ui/icon";
import { cn } from "@/lib/utils";
import { mediaKind, type MediaKind } from "@/domain/task-files";
import { durationText } from "@/lib/media-time";
import { ESCAPE_LAYER, useEscapeLayer } from "@/lib/escape-layer";
import { emptyPicture, mediaSize, noteMediaSize } from "./media-size";
import { VideoControls, videoKey, type VideoControlsLook } from "./VideoControls";
import { notify, recordFailure } from "@/lib/notify";

// Videos and sounds, including portals in the coordinator's document. Independently opened original-file tabs are not Task players.
const taskMedia = new Set<HTMLMediaElement>();
const taskVideos = new Set<HTMLVideoElement>();
/** The players in the bodies, with their sources: the viewer takes each video from where it stands there, and puts it back. */
const bodyVideos = new Map<HTMLVideoElement, string>();

/** A person may start another video or sound, but two Task players never play together. */
export function pauseTaskMedia(except?: HTMLMediaElement) {
  taskMedia.forEach(media => {
    if (media !== except) media.pause();
  });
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
type Opened = { video: HTMLVideoElement; src: string; time: number; playing: boolean; frame: string | undefined };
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

/** Where the videos stand in the bodies as the viewer opens, by source; one still at its start has no place. */
export function videoPlaces(): Map<string, number> {
  const places = new Map([...bodyVideos].filter(([video]) => video.currentTime > 0).map(([video, src]) => [src, video.currentTime]));
  if (opened) places.set(opened.src, opened.time);
  return places;
}

/** The viewer closes: the bodies' videos take the places it leaves them at, and the one it was opened from plays on if the viewer was `playing` it. */
export function returnVideos(places: ReadonlyMap<string, number>, playing: boolean) {
  const from = opened;
  opened = null;
  bodyVideos.forEach((src, video) => {
    const time = places.get(src);
    if (time !== undefined && time !== video.currentTime) video.currentTime = time;
  });
  if (playing && from?.video.isConnected) from.video.play().catch(error => recordFailure(error, "task video going on after the viewer"));
}

type TaskVideoProps = VideoHTMLAttributes<HTMLVideoElement> & {
  src: string; viewer?: boolean; startAt?: number; onPositionChange?: (time: number) => void;
  /** Play from `startAt` as soon as it can. */
  goOn?: boolean;
  /** The arrow keys move between this and the items beside it; with Shift they move in the video. */
  paged?: boolean;
  /** Opens the viewer from a body's player; without it, the row's last button goes to the full screen. */
  expand?: { open: (from: HTMLElement | null) => void; props?: Record<string, string | undefined> };
};
type WebKitVideo = HTMLVideoElement & {
  webkitEnterFullscreen?: () => void; webkitExitFullscreen?: () => void; webkitDisplayingFullscreen?: boolean;
};
const initialLook: VideoControlsLook = { paused: true, time: 0, duration: undefined, muted: false, volume: 1, volumeSettable: false, speed: 1 };

/**
 * A Task video with its control row under it, the same in a body and in the viewer; `controls={false}` is the bare
 * picture (a poster). The browser's own controls stand only in its full screen. A source owns one lifetime.
 */
export function TaskVideo(props: TaskVideoProps) {
  return <TaskVideoSource key={props.src} {...props} />;
}

function TaskVideoSource({ src, className, controls = true, viewer = false, paged = false, startAt = 0.001, goOn = false, expand, poster, onPositionChange,
  onLoadedMetadata, onPlay, onError, onClick, ...props }: TaskVideoProps) {
  const { t } = useTranslation("reader");
  const [video, setVideo] = useState<WebKitVideo | null>(null);
  const [failed, setFailed] = useState(false);
  // Until the video's own size is here, an empty poster of the size it is known to have keeps its room.
  const [room, setRoom] = useState(() => viewer ? undefined : mediaSize(src));
  // With no size to keep, the player would stand as a small box and then grow. It says so until it has its size, or
  // until the browser stops loading without one, so that it can still be pressed.
  const [unsized, setUnsized] = useState(() => !viewer && !mediaSize(src));
  const restoreAt = useRef(startAt).current;
  const [look, setLook] = useState(() => ({ ...initialLook, time: restoreAt, paused: !goOn }));
  const frame = useRef<HTMLSpanElement>(null);
  const [busy, setBusy] = useState(false);
  // What a press on the video comes to when it fails is said as the app says any failure, in the video's window.
  const said = { play: () => t("imageSlider.playFailed"), fullscreen: () => t("imageSlider.fullScreenFailed"), controls: () => t("imageSlider.controlsFailed") };
  const fail = (kind: keyof typeof said, cause?: unknown) => {
    if (cause !== undefined) recordFailure(cause, `task video ${kind}`);
    notify.error(said[kind](), { id: `task-video:${kind}`, from: video });
  };
  // The viewer keeps only a revisit snapshot; it never writes the live media element's position.
  const remember = useRef(onPositionChange);
  remember.current = onPositionChange;
  // Request lifetime and WebKit's event-only state belong here; `look`/`busy` only render what this element says.
  const life = useRef({ alive: false, request: 0, pending: false, webkit: false, volumeSettable: false });
  const rememberPosition = () => {
    if (video && video.readyState >= 1 && Number.isFinite(video.currentTime)) remember.current?.(video.currentTime);
  };
  const refresh = () => {
    if (!video || !life.current.alive) return;
    const full = life.current.pending || life.current.webkit || video.ownerDocument.fullscreenElement === video;
    video.controls = full;
    video.toggleAttribute("data-video-fullscreen", full);
    rememberPosition();
    setBusy(full);
    // Until it has loaded, the row says what it is about to do: stand at, or go on from, `startAt`.
    const loaded = video.readyState >= 1;
    const next: VideoControlsLook = { paused: loaded ? video.paused || video.ended : !goOn, time: loaded && Number.isFinite(video.currentTime) ? Math.max(0, video.currentTime) : restoreAt,
      duration: Number.isFinite(video.duration) && video.duration > 0 ? video.duration : undefined,
      muted: video.muted, volume: video.volume, volumeSettable: life.current.volumeSettable, speed: video.playbackRate };
    setLook(before => before.paused === next.paused && before.time === next.time && before.duration === next.duration &&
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
    if (controls && !viewer) bodyVideos.set(video, src);
    // Probe a disposable element, never the person's playing volume. Some platforms deliberately make this read-only.
    if (controls) {
      try { const probe = at.createElement("video"); probe.volume = 0.5; state.volumeSettable = probe.volume === 0.5; }
      catch { state.volumeSettable = false; }
    }
    try { applySpeed(video); } catch (error) { recordFailure(error, "task video speed"); }
    playedSpeed.set(video, video.playbackRate);
    const events = controls ? ["play", "pause", "ended", "timeupdate", "durationchange", "loadedmetadata", "volumechange", "emptied", "seeking", "seeked"] : [];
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
    refresh();
    return () => {
      void exitFullscreen();
      rememberPosition();
      state.alive = false; state.request++; state.pending = false; state.webkit = false;
      taskVideos.delete(video);
      taskMedia.delete(video);
      bodyVideos.delete(video);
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
      const playing = video.play();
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
    seek: (time: number) => change(element => { if (Number.isFinite(element.duration) && element.duration > 0) element.currentTime = Math.max(0, Math.min(time, element.duration)); }),
    toggleMute: () => change(element => { const quiet = element.muted || element.volume === 0; if (quiet && element.volume === 0 && life.current.volumeSettable) element.volume = 1; element.muted = !quiet; }),
    setVolume: (volume: number) => change(element => { if (life.current.volumeSettable) { element.volume = Math.max(0, Math.min(volume, 1)); element.muted = false; } }),
    setSpeed: (speed: number) => change(element => { element.playbackRate = speed; shareSpeed(element); }) };
  const open = () => {
    if (!video) return;
    opened = { video, src, time: video.currentTime, playing: !video.paused && !video.ended, frame: frameOf(video) };
    expand!.open(frame.current);
  };
  // One step larger, and from the full screen back.
  const grow = () => { if (busy) void exitFullscreen(); else if (expand) open(); else void fullScreen(); };
  const onKey = (event: KeyboardEvent) => {
    if (!video || !videoKey(event, video, { ...act, grow }, paged && !busy)) return;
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

  if (failed) return controls
    ? <span data-video-error role="status" className={cn("block text-sm text-muted", className)}>
        {t("image.videoUnavailable", { name: props["aria-label"] ?? src })}
      </span>
    : <span data-video-error aria-hidden="true" className={cn("flex items-center justify-center text-white/70", className)}>
        <Icon name="error" className="size-5" />
      </span>;
  const player = <video ref={setVideo} data-task-video data-video-fullscreen={busy ? "" : undefined}
    src={`${src}#t=${restoreAt}`} controls={busy} playsInline preload="metadata"
    data-unsized={unsized ? "" : undefined} poster={poster ?? (room && emptyPicture(room))} className={cn(controls && "cursor-pointer", className)} {...props} onPlay={event => { pauseTaskMedia(event.currentTarget); onPlay?.(event); }}
    onLoadedMetadata={event => {
      noteMediaSize(src, event.currentTarget.videoWidth, event.currentTarget.videoHeight);
      setRoom(undefined);
      setUnsized(false);
      if (viewer && Number.isFinite(restoreAt)) change(media => { media.currentTime = Math.max(0, Number.isFinite(media.duration) ? Math.min(restoreAt, media.duration) : restoreAt); });
      // Nobody pressed play here: a browser that refuses leaves it paused at its place, ready to be played.
      if (goOn) event.currentTarget.play().catch(error => { recordFailure(error, "task video going on in the viewer"); refresh(); });
      onLoadedMetadata?.(event);
      refresh();
    }}
    onClick={event => { if (controls && !busy) void toggle(); onClick?.(event); }}
    onSuspend={() => setUnsized(false)}
    onError={event => { setFailed(true); onError?.(event); }} />;
  if (!controls) return player;
  // A press with the mouse leaves the focus on the player, not on the button pressed, so Space still plays and pauses.
  return <span ref={frame} tabIndex={-1} data-video-frame className={cn("flex w-fit max-w-full flex-col outline-none", viewer ? "max-h-full items-center" : "items-start")}
    onMouseDown={event => {
      if ((event.target as Element).closest("input,select")) return;
      event.preventDefault();
      frame.current?.focus({ preventScroll: true });
    }}>{player}
    <VideoControls viewer={viewer} look={look} act={{ ...act, setSpeed: speed => { act.setSpeed(speed); frame.current?.focus({ preventScroll: true }); } }}
      grow={expand ? { label: t("imageSlider.expandVideo"), icon: "maximize", act: open, props: expand.props } : { label: t("imageSlider.fullScreen"), icon: "expand", act: grow }} />
  </span>;
}

type VideoPosterProps = { src: string; className?: string; badge?: boolean; onError?: () => void };

/** A still first frame for the file sheet, attachment card, and neighbouring slide. */
export function VideoPoster(props: VideoPosterProps) {
  return <VideoPosterSource key={props.src} {...props} />;
}

function VideoPosterSource({ src, className, badge = true, onError }: VideoPosterProps) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [captured, setCaptured] = useState(false);
  const [duration, setDuration] = useState<number>();
  const [failed, setFailed] = useState(false);
  const frameClassName = "size-full object-contain pointer-events-none";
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
  return <span className={cn("relative block overflow-hidden bg-black", className)}>
    {!captured && <TaskVideo src={src} controls={false} tabIndex={-1} aria-hidden="true" className={frameClassName}
      onLoadedMetadata={event => setDuration(event.currentTarget.duration)} onLoadedData={capture} onSeeked={capture}
      onError={() => { setFailed(true); onError?.(); }} />}
    <canvas ref={canvas} hidden={!captured} aria-hidden="true" className={frameClassName} />
    {badge && !failed && <span aria-hidden="true" className="absolute bottom-1 left-1 flex items-center gap-1 rounded-mark bg-scrim/70 px-1 py-0.5 text-xs leading-none tabular-nums text-white">
      <span>▶</span>{duration !== undefined && Number.isFinite(duration) ? durationText(duration) : null}
    </span>}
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
export function MediaThumb({ name, src, className, badge }: { name: string; src: string; className?: string; badge?: boolean }) {
  const kind = mediaKind(name);
  return kind === "video"
    ? <VideoPoster src={src} className={className} badge={badge} />
    : kind === "audio" ? <AudioTile className={className} />
    : <img src={src} alt="" loading="lazy" className={cn("object-cover object-left-top", className)} />;
}

/** A body's video that opens in the viewer, shared by MarkdownMedia and DeliverablePartView. */
export function ExpandableTaskVideo({ src, label, className, onError, onExpand, triggerProps }: {
  src: string; label: string; className?: string; onError?: () => void;
  onExpand?: (from: HTMLElement | null) => void; triggerProps?: Record<string, string | undefined>;
}) {
  return <span className="block w-fit max-w-full has-data-unsized:opacity-0">
    <TaskVideo src={src} aria-label={label} onError={onError} className={className} expand={onExpand && { open: onExpand, props: triggerProps }} />
  </span>;
}
