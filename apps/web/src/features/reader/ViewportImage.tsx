import { useEffect, useRef, useState, type ComponentProps } from "react";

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
export function ViewportImage({ src, ...props }: Pick<ComponentProps<"img">, "src" | "alt" | "className" | "onError">) {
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
