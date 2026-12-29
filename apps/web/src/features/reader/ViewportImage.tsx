import { useEffect, useRef, useState, type ComponentProps } from "react";
import { findScrollContainer } from "@/lib/motion";
import { cn } from "@/lib/utils";
import { mediaSize, noteMediaSize } from "./media-size";

const observers = new WeakMap<Element, IntersectionObserver>();
const visible = new WeakMap<Element, () => void>();

/** One observer per scroll area, reaching a screen past it each way: measured from the page, that reach would be cut off at the area. */
function observerFor(image: HTMLImageElement) {
  const document = image.ownerDocument;
  const Observer = document.defaultView?.IntersectionObserver;
  if (!Observer) return;
  const area = findScrollContainer(image) ?? document.body;
  let observer = observers.get(area);
  if (!observer) {
    observer = new Observer(entries => {
      for (const { target, isIntersecting } of entries) {
        if (!isIntersecting) continue;
        observer?.unobserve(target);
        visible.get(target)?.();
        visible.delete(target);
      }
    }, { root: area === document.body ? null : area, rootMargin: "100% 0px" });
    observers.set(area, observer);
  }
  return observer;
}

/** Request the image once it comes within a screen of being seen, so it has its size by then. */
export function ViewportImage({ src, ...props }: Pick<ComponentProps<"img">, "src" | "alt" | "className" | "style" | "onLoad" | "onError">) {
  const image = useRef<HTMLImageElement>(null);
  const [seen, setSeen] = useState(false);
  useEffect(() => {
    const element = image.current;
    if (!element || seen) return;
    const observer = observerFor(element);
    if (!observer) {
      setSeen(true);
      return;
    }
    visible.set(element, () => setSeen(true));
    observer.observe(element);
    return () => {
      observer.unobserve(element);
      visible.delete(element);
    };
  }, [seen]);
  return <img ref={image} src={seen ? src : undefined} {...props} />;
}

/** The room a picture is given until its size is known. */
const UNKNOWN_SHAPE = 4 / 3;

/**
 * A picture in its own shape, never larger than it is, within the width around it and the height `--picture-h` sets.
 * Its room depends on its size alone, so one whose size is known keeps the same room before and after it loads. Its own
 * line, if it has one, is an outline laid over its edge: a border would take room out of that shape.
 */
export function ShapedImage({ src, className, ...props }: { src: string } & Pick<ComponentProps<"img">, "alt" | "className" | "onError">) {
  // Drawn again once loaded, with the size that told.
  const [, setLoaded] = useState<string>();
  const size = mediaSize(src);
  const shape = size ? size.w / size.h : UNKNOWN_SHAPE;
  const byHeight = `var(--picture-h) * ${shape}`;
  return <ViewportImage src={src} {...props} className={cn("block h-auto max-w-full object-contain", className)}
    style={{ aspectRatio: shape, width: size ? `min(${size.w}px, ${byHeight})` : `calc(${byHeight})` }}
    onLoad={({ currentTarget: { naturalWidth, naturalHeight } }) => { noteMediaSize(src, naturalWidth, naturalHeight); setLoaded(src); }} />;
}
