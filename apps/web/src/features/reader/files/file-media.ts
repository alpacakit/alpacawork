import { mediaSize, noteMediaSize } from "../media-size";
import { taskFileUrl } from "@/data/task-file-url";
import { isMedia, type TaskFile } from "@/domain/task-files";
import type { SliderImage } from "../ImageSlider";

export type FileMediaSource = { name: string; src: string | null; readable?: false };

/** The address can be built before the metadata of a referenced Task file arrives. */
export const taskMediaSource = (owner: string, path: string, file?: TaskFile) => {
  const src = taskFileUrl(owner, path, file?.revision);
  // What the page has loaded is known better than what the file's header says.
  if (file?.pixels && !mediaSize(src)) noteMediaSize(src, ...file.pixels);
  return { name: file?.name ?? path, src, readable: file?.readable };
};

/** Media streams at any size. Keep unreadable files in their positions with an unavailable slide. */
export function fileMediaSlide(id: string, alt: string, { name, src, readable }: FileMediaSource): SliderImage | null {
  return src && isMedia(name) ? { id, path: name, alt, src, showable: readable !== false } : null;
}
