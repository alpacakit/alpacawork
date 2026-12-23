import { useEffect, useState, type RefObject } from "react";

const observers = new WeakMap<Document, IntersectionObserver>();
const waiting = new WeakMap<Element, () => void>();

function observerFor({ ownerDocument: document }: Element) {
  const Observer = document.defaultView?.IntersectionObserver;
  if (!Observer) return;
  let observer = observers.get(document);
  if (!observer) {
    observer = new Observer(entries => {
      for (const { target, isIntersecting } of entries) {
        if (!isIntersecting) continue;
        observer?.unobserve(target);
        waiting.get(target)?.();
        waiting.delete(target);
      }
    });
    observers.set(document, observer);
  }
  return observer;
}

/** Whether `place` has come into sight, for what is read only once it is looked at; where that cannot be told, it has. */
export function useSeen(place: RefObject<Element | null>) {
  const [seen, setSeen] = useState(false);
  useEffect(() => {
    const element = place.current;
    if (!element || seen) return;
    const observer = observerFor(element);
    if (!observer) { setSeen(true); return; }
    waiting.set(element, () => setSeen(true));
    observer.observe(element);
    return () => {
      observer.unobserve(element);
      waiting.delete(element);
    };
  }, [place, seen]);
  return seen;
}
