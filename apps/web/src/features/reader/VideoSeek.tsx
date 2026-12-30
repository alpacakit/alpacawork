import { useCallback, useLayoutEffect, useRef, useState, type ComponentProps, type PointerEvent } from "react";
import { cn } from "@/lib/utils";
import { durationText } from "@/lib/media-time";
import { MEDIA_KNOB, MediaRange } from "./MediaRange";
import { mediaSize } from "./media-size";

/** The seek of a Task video. Over it, the pointer sees the picture and the time it would go to. */
export function VideoSeek({ src, className, ...range }: ComponentProps<typeof MediaRange> & { src: string }) {
  const [at, setAt] = useState<{ x: number; time: number } | null>(null);
  const point = (event: PointerEvent<HTMLElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    const share = (event.clientX - box.left - MEDIA_KNOB / 2) / (box.width - MEDIA_KNOB);
    setAt({ x: event.clientX - box.left, time: Math.max(0, Math.min(share, 1)) * range.max });
  };
  const leave = () => setAt(null);
  return <span className={className} onPointerMove={range.disabled ? undefined : point} onPointerLeave={leave} onPointerCancel={leave}>
    {at && <SeekPreview src={src} {...at} />}
    <MediaRange {...range} className="h-6 pointer-coarse:h-11 pointer-coarse:pt-4" />
  </span>;
}

/** The room of the picture shown ahead. */
const PREVIEW = { w: 160, h: 112 };

/** A second, silent player of the recording, there only while the pointer is over the seek. The time stands alone until its first picture. */
function SeekPreview({ src, x, time }: { src: string; x: number; time: number }) {
  const player = useRef<HTMLVideoElement | null>(null);
  const wanted = useRef(time);
  const asked = useRef<number | null>(null);
  const [drawn, setDrawn] = useState(false);
  const size = mediaSize(src);
  // One picture at a time: what the pointer passed while it was being fetched is skipped.
  const go = () => {
    const video = player.current;
    if (!video || video.readyState < 1 || video.seeking || asked.current === wanted.current) return;
    asked.current = wanted.current;
    video.currentTime = wanted.current;
  };
  useLayoutEffect(() => { wanted.current = time; go(); }, [time]);
  const load = useCallback((video: HTMLVideoElement) => {
    player.current = video;
    video.src = src;
    return () => { player.current = null; asked.current = null; video.removeAttribute("src"); video.load(); };
  }, [src]);
  return <span data-video-preview aria-hidden="true" style={{ left: `clamp(${PREVIEW.w / 2}px, ${x}px, calc(100% - ${PREVIEW.w / 2}px))` }}
    className="pointer-events-none absolute bottom-full flex w-40 -translate-x-1/2 flex-col items-center gap-1">
    {size && <span className={cn("overflow-hidden rounded-control border border-current shadow-float shortrow:hidden", !drawn && "invisible")}
      style={{ width: Math.min(PREVIEW.w, PREVIEW.h * size.w / size.h), aspectRatio: `${size.w} / ${size.h}` }}>
      <video ref={load} muted playsInline preload="auto" onLoadedMetadata={go} onSeeked={() => { setDrawn(true); go(); }}
        className="size-full object-cover" />
    </span>}
    <span className="rounded-full bg-scrim/70 px-2 py-0.5 text-xs font-medium tabular-nums">{durationText(time)}</span>
  </span>;
}
