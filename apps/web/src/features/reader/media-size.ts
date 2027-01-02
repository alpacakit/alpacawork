import { mediaKind } from "@/domain/task-files";

type Size = { w: number; h: number };

/** The size of each picture and video this page knows, by its URL: a part's version never changes what it holds. */
const sizes = new Map<string, Size>();
const measuring = new Map<string, Promise<void>>();
/** Asked for and failed: its place is not waited for again. */
const unmeasured = new Set<string>();

export const mediaSize = (src: string): Size | undefined => sizes.get(src);
/** Keep a size read as the media loaded. One the server told stands: a browser has none of its own for some SVGs. */
export function noteMediaSize(src: string, w: number, h: number) {
  if (w > 0 && h > 0 && !sizes.has(src)) sizes.set(src, { w, h });
}
/** How long each video the server told of plays, by its URL. */
const lengths = new Map<string, number>();
export const mediaSeconds = (src: string): number | undefined => lengths.get(src);
/** Keep what the server tells of a picture or video before it loads. The areas marked on a picture are measured by the same size. */
export function tellMedia(src: string, told: { pixels?: readonly [number, number]; seconds?: number } | undefined) {
  if (told?.pixels) sizes.set(src, { w: told.pixels[0], h: told.pixels[1] });
  if (told?.seconds) lengths.set(src, told.seconds);
}
/** The size of the picture that has loaded in `img`, or null when it is none. */
export function loadedSize(src: string, img: HTMLImageElement): Size | null {
  noteMediaSize(src, img.naturalWidth, img.naturalHeight);
  return img.naturalWidth > 0 && img.naturalHeight > 0 ? mediaSize(src)! : null;
}

/** What each picture in a text was first drawn by: its size, or null when it was not known then. */
const settled = new Map<string, Size | null>();
/**
 * The size a picture in a text is given its room by, the same each time this page draws it. What is learned later, as it
 * loads or is opened large, does not move the words around it, neither while they are read nor when they are returned to.
 */
export function settledSize(src: string): Size | null {
  let size = settled.get(src);
  if (size === undefined) settled.set(src, size = mediaSize(src) ?? null);
  return size;
}

/** An empty picture of `size`: as a video's poster it gives the player the room of its first frame, until it has one. */
export const emptyPicture = ({ w, h }: Size) =>
  `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"/>`)}`;

/** Whether nothing is left to learn about the room of a picture or video. */
export function mediaMeasured({ src, path }: { src: string; path: string }) {
  const kind = mediaKind(path);
  return kind !== "image" && kind !== "video" || sizes.has(src) || unmeasured.has(src);
}

/** Load a picture, or a video's head, before it is drawn, so its place has the right size from the first paint. */
export function measureMedia({ src, path }: { src: string; path: string }): Promise<void> {
  if (mediaMeasured({ src, path })) return Promise.resolve();
  const kind = mediaKind(path);
  const known = measuring.get(src);
  if (known) return known;
  const measured = new Promise<void>(resolve => {
    if (kind === "image") {
      const image = new Image();
      image.onload = () => { noteMediaSize(src, image.naturalWidth, image.naturalHeight); resolve(); };
      image.onerror = () => resolve();
      image.src = src;
      return;
    }
    const video = document.createElement("video");
    video.addEventListener("loadedmetadata", () => {
      noteMediaSize(src, video.videoWidth, video.videoHeight);
      resolve();
      video.removeAttribute("src");
      video.load();
    }, { once: true });
    video.addEventListener("error", () => resolve(), { once: true });
    video.preload = "metadata";
    video.src = src;
  }).then(() => { measuring.delete(src); if (!sizes.has(src)) unmeasured.add(src); });
  measuring.set(src, measured);
  return measured;
}
