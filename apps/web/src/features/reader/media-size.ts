import { mediaKind } from "@/domain/task-files";

type Size = { w: number; h: number };

/** The pixel size of each picture and video this page has loaded, by its URL: a part's version never changes what it holds. */
const sizes = new Map<string, Size>();
const measuring = new Map<string, Promise<void>>();
/** Asked for and failed: its place is not waited for again. */
const unmeasured = new Set<string>();

export const mediaSize = (src: string): Size | undefined => sizes.get(src);
export function noteMediaSize(src: string, w: number, h: number) {
  if (w > 0 && h > 0) sizes.set(src, { w, h });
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
