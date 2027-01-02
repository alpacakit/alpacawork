import { useEffect, useState } from "react";
import { findScrollContainer } from "@/lib/motion";

const observers = new WeakMap<Element, IntersectionObserver>();
const waiting = new WeakMap<Element, () => void>();

/** One observer per scroll area, reaching a screen past it each way: measured from the page, that reach would be cut off at the area. */
function observerFor(element: HTMLElement) {
  const document = element.ownerDocument;
  const Observer = document.defaultView?.IntersectionObserver;
  if (!Observer) return;
  const area = findScrollContainer(element) ?? document.body;
  let observer = observers.get(area);
  if (!observer) {
    observer = new Observer(entries => {
      for (const { target, isIntersecting } of entries) {
        if (!isIntersecting) continue;
        observer?.unobserve(target);
        waiting.get(target)?.();
        waiting.delete(target);
      }
    }, { root: area === document.body ? null : area, rootMargin: "100% 0px" });
    observers.set(area, observer);
  }
  return observer;
}

/**
 * Whether `element` has come within a screen of being seen, so what it shows is asked for by then and not before: a
 * phone's line carries what is read first. Once true it stays so; `always` is for what is asked for at once.
 */
export function useNearView(element: HTMLElement | null, always = false): boolean {
  const [near, setNear] = useState(always);
  useEffect(() => {
    if (!element || near) return;
    const observer = observerFor(element);
    if (!observer) {
      setNear(true);
      return;
    }
    waiting.set(element, () => setNear(true));
    observer.observe(element);
    return () => {
      observer.unobserve(element);
      waiting.delete(element);
    };
  }, [element, near]);
  return near;
}
