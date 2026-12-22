import { mediaKind } from "@/domain/task-files";

type Size = { w: number; h: number };

/** The pixel size of each picture and video this page has loaded, by its URL: a part's version never changes what it holds. */
const sizes = new Map<string, Size>();
const measuring = new Set<string>();

export const mediaSize = (src: string): Size | undefined => sizes.get(src);
export function noteMediaSize(src: string, w: number, h: number) {
  if (w > 0 && h > 0) sizes.set(src, { w, h });
}

/** An empty picture of `size`: as a video's poster it gives the player the room of its first frame, until it has one. */
export const emptyPicture = ({ w, h }: Size) =>
  `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"/>`)}`;

/** Load a picture, or a video's head, before it is drawn, so its place has the right size from the first paint. */
export function measureMedia({ src, path }: { src: string; path: string }) {
  if (sizes.has(src) || measuring.has(src)) return;
  const kind = mediaKind(path);
  if (kind !== "image" && kind !== "video") return;
  measuring.add(src);
  if (kind === "image") {
    const image = new Image();
    image.onload = () => { measuring.delete(src); noteMediaSize(src, image.naturalWidth, image.naturalHeight); };
    image.onerror = () => measuring.delete(src);
    image.src = src;
    return;
  }
  const video = document.createElement("video");
  const done = () => { measuring.delete(src); noteMediaSize(src, video.videoWidth, video.videoHeight); video.removeAttribute("src"); video.load(); };
  video.addEventListener("loadedmetadata", done, { once: true });
  video.addEventListener("error", () => measuring.delete(src), { once: true });
  video.preload = "metadata";
  video.src = src;
}
