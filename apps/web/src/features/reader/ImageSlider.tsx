import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useSurfaceDocument } from "@/lib/surface";
import { defineLazySurface } from "@/lib/lazy-surface";
import { useViewStore } from "@/state/view-store";
import { closeLocalStep, currentLocalStep, openLocalStep, subscribeLocalStep } from "@/lib/history";
import { closeImage } from "@/state/history-step";
import type { MediaAnnotation } from "./AnnotatedMedia";
import { pauseTaskMedia } from "./TaskMedia";

/** `id` is what the URL's `image` names the slide by; `src` is a managed file's address (a Task's or the coordinator's). */
export type SliderImage = {
  id: string;
  path: string;
  alt: string;
  src: string;
  showable?: boolean;
  source?: string;
  annotations?: readonly MediaAnnotation[];
};

const imageSliderSurface = defineLazySurface(
  () => import("./ImageSliderDialog"),
  (module) => module.ImageSliderDialog,
);

/** One image viewing surface for reports and Task files. Embla moves the slides; `active` follows its selection. */
export const ImageSlider = imageSliderSurface.Surface;

/** Focus goes back to what opened the viewer, on that window's frame: the app's stops while it is behind the coordinator's own window. */
const focusBack = (from: HTMLElement) => (from.ownerDocument.defaultView ?? window).requestAnimationFrame(() => from.focus({ preventScroll: true }));

/** The slider over a list whose open image the URL names (a report feed, a Files sheet). */
export function UrlImageSlider({ images }: { images: SliderImage[] }) {
  const id = useViewStore(state => state.image);
  const active = id ? images.findIndex(image => image.id === id) : -1;
  if (active < 0) return null;
  return <ImageSlider images={images} active={active}
    select={index => useViewStore.getState().setImage(images[index]!.id)} close={closeImage} />;
}

/**
 * The slider over a list its opener holds (a draft's files, an image outside a report feed): `open` shows `images`
 * from `active`, and focus returns to `from` once it closes. `viewer` is rendered beside the opener.
 */
export function useImageViewer() {
  const at = useSurfaceDocument();
  const step = useSyncExternalStore(subscribeLocalStep, currentLocalStep);
  const [held, setHeld] = useState<{ images: SliderImage[]; active: number; from: HTMLElement | null; step: string | null } | null>(null);
  const shown = held?.step === step || held?.step === null ? held : null;
  const opener = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (shown) { opener.current = shown.from; return; }
    if (opener.current?.isConnected) focusBack(opener.current);
    opener.current = null;
  }, [shown]);
  const open = useCallback((from: HTMLElement | null, images: SliderImage[], active: number) => {
    pauseTaskMedia();
    const show = (step: string | null) => setHeld({ images, active, from, step });
    // A separate conversation window has a viewer of its own.
    if (at === document) openLocalStep(show);
    else show(null);
  }, [at]);
  const close = () => {
    if (shown?.step) closeLocalStep(shown.step);
    else setHeld(null);
  };
  const viewer = shown && <ImageSlider images={shown.images} active={shown.active}
    container={shown.from?.closest<HTMLElement>('[data-slot="dialog-content"]')}
    select={active => setHeld(current => current ? { ...current, active } : null)} close={close} />;
  return { open, viewer };
}

/** Opens a URL-named image from `opener`; focus returns there once the URL no longer names an image. */
export function useOpenUrlImage() {
  const opener = useRef<HTMLElement | null>(null);
  const id = useViewStore(state => state.image);
  useEffect(() => {
    const element = opener.current;
    if (id || !element) return;
    opener.current = null;
    if (element.isConnected) focusBack(element);
  }, [id]);
  return useCallback((from: HTMLElement | null, id: string) => {
    pauseTaskMedia();
    opener.current = from;
    useViewStore.getState().setImage(id);
  }, []);
}
