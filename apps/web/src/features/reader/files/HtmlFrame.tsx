import { useLayoutEffect, useRef, useState } from "react";
import { cn } from "@/lib/utils";

export const isHtml = (name: string) => /\.html$/i.test(name);

const MIN_HEIGHT = 120;
const MAX_HEIGHT = 6000;
const INITIAL_HEIGHT = "clamp(320px, 75dvh, 800px)";

type HtmlFrameProps = { url: string; name: string; className?: string; fill?: boolean };

/**
 * The sandboxed document has no origin and cannot access the parent screen, API, or cookies.
 * In a reading column it supplies its height. In a tab it uses the available viewport and scrolls inside it.
 */
export function HtmlFrame(props: HtmlFrameProps) {
  // A WindowProxy is reused when src changes. A new iframe keeps a late measurement with its own document.
  return <HtmlDocument key={props.url} {...props} />;
}

function HtmlDocument({ url, name, className, fill = false }: HtmlFrameProps) {
  const frame = useRef<HTMLIFrameElement>(null);
  const [height, setHeight] = useState<number>();
  useLayoutEffect(() => {
    if (fill) return;
    const onMessage = (event: MessageEvent) => {
      // The frame's origin is opaque ("null"), so its own window is the check.
      if (event.source !== frame.current?.contentWindow || typeof event.data !== "object" || !event.data?.alpacaworkFrame) return;
      if (Number.isFinite(event.data.height)) {
        setHeight(Math.min(Math.max(Math.ceil(event.data.height), MIN_HEIGHT), MAX_HEIGHT));
      }
    };
    addEventListener("message", onMessage);
    return () => removeEventListener("message", onMessage);
  }, [fill]);

  // An inset ring keeps the viewport equal to the assigned height, including for pages sized with vh.
  return <iframe ref={frame} data-html-frame={name} title={name} src={`${url}${url.includes("?") ? "&" : "?"}frame=1`}
    sandbox="allow-scripts" referrerPolicy="no-referrer"
    className={cn("block w-full border-0 bg-sheet transition-none", fill ? "min-h-0 flex-1" : "rounded-box ring-1 ring-inset ring-line", className)}
    style={fill ? undefined : { height: height ?? INITIAL_HEIGHT }} />;
}
