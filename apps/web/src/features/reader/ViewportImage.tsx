import { useEffect, useReducer, useRef, useState, type ComponentProps } from "react";
import { cn } from "@/lib/utils";
import { mediaSize, noteMediaSize } from "./media-size";

const observers = new WeakMap<Document, IntersectionObserver>();
const visible = new WeakMap<Element, () => void>();

function observerFor(image: HTMLImageElement) {
  const document = image.ownerDocument;
  const Observer = document.defaultView?.IntersectionObserver;
  if (!Observer) return;
  let observer = observers.get(document);
  if (!observer) {
    observer = new Observer(entries => {
      for (const { target, isIntersecting } of entries) {
        if (!isIntersecting) continue;
        observer?.unobserve(target);
        visible.get(target)?.();
        visible.delete(target);
      }
    });
    observers.set(document, observer);
  }
  return observer;
}

/** The enclosing preview reserves its size. Request the image once it enters the visible scroll area. */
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
 * Its room depends on its size alone, so one whose size is known keeps the same room before and after it loads.
 */
export function ShapedImage({ src, className, ...props }: { src: string } & Pick<ComponentProps<"img">, "alt" | "className" | "onError">) {
  const [, sized] = useReducer((times: number) => times + 1, 0);
  const size = mediaSize(src);
  const shape = size ? size.w / size.h : UNKNOWN_SHAPE;
  const byHeight = `var(--picture-h) * ${shape}`;
  return <ViewportImage src={src} {...props} className={cn("block h-auto max-w-full object-contain", className)}
    style={{ aspectRatio: shape, width: size ? `min(${size.w}px, ${byHeight})` : `calc(${byHeight})` }}
    onLoad={({ currentTarget: { naturalWidth, naturalHeight } }) => { noteMediaSize(src, naturalWidth, naturalHeight); sized(); }} />;
}
