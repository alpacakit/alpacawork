import { useLayoutEffect, useRef, useState } from "react";
import { keyName, PAGE_HANDED_KEYS } from "@alpacawork/contract/task-file-route";
import { pageUrl } from "@/data/task-file-url";
import { cn } from "@/lib/utils";

const MIN_HEIGHT = 120;
const MAX_HEIGHT = 6000;
const INITIAL_HEIGHT = "clamp(320px, 75dvh, 800px)";

/** The height each document last asked for, by its URL: opened again, it takes that room from the first. */
const heights = new Map<string, number>();

type HtmlFrameProps = { url: string; name: string; className?: string; fill?: boolean };

/**
 * The sandboxed document has no origin and cannot access the parent screen, API, or cookies.
 * It passes on the keys that close a tab and go back or forward, which the screen cannot hear from inside it.
 * In a reading column it supplies its height. In a tab it uses the available viewport and scrolls inside it.
 */
export function HtmlFrame(props: HtmlFrameProps) {
  // A WindowProxy is reused when src changes. A new iframe keeps a late measurement with its own document.
  return <HtmlDocument key={props.url} {...props} />;
}

function HtmlDocument({ url, name, className, fill = false }: HtmlFrameProps) {
  const frame = useRef<HTMLIFrameElement>(null);
  const [height, setHeight] = useState(() => heights.get(url));
  const [come, setCome] = useState(false);
  useLayoutEffect(() => {
    const onMessage = (event: MessageEvent) => {
      // The frame's origin is opaque ("null"), so its own window is the check.
      if (event.source !== frame.current?.contentWindow || typeof event.data !== "object" || !event.data?.alpacaworkFrame) return;
      // A page shortcut pressed in the document the person is in: the screen's own listeners take it from the frame.
      // The page can post anything, so only these keys pass, never a plain key that acts on the task.
      const { key, metaKey, ctrlKey, shiftKey, repeat } = event.data.shortcut ?? {};
      if (PAGE_HANDED_KEYS.includes(keyName(key, shiftKey)) && (metaKey || ctrlKey) && document.activeElement === frame.current) {
        frame.current!.dispatchEvent(new KeyboardEvent("keydown", { key, metaKey, ctrlKey, shiftKey, repeat, bubbles: true, cancelable: true }));
      }
      if (!fill && Number.isFinite(event.data.height)) {
        const asked = Math.min(Math.max(Math.ceil(event.data.height), MIN_HEIGHT), MAX_HEIGHT);
        heights.set(url, asked);
        setHeight(asked);
      }
    };
    addEventListener("message", onMessage);
    return () => removeEventListener("message", onMessage);
  }, [fill, url]);

  // Until the document has come, its place is tinted as a picture's is, not left blank.
  // An inset ring keeps the viewport equal to the assigned height, including for pages sized with vh.
  return <iframe ref={frame} onLoad={() => setCome(true)} data-html-frame={name} title={name} src={pageUrl(url)}
    sandbox="allow-scripts" referrerPolicy="no-referrer"
    className={cn("block w-full border-0 transition-none", come ? "bg-sheet" : "bg-well", fill ? "min-h-0 flex-1" : "rounded-box ring-1 ring-inset ring-line", className)}
    style={fill ? undefined : { height: height ?? INITIAL_HEIGHT }} />;
}
