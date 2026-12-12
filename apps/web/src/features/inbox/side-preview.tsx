import { useEffect } from "react";
import type { IconName } from "@/components/ui/icon";
import { RegionSkeleton } from "@/components/ui/skeleton";
import { baseName, isMedia, mediaKind } from "@/domain/task-files";
import { openTaskLink } from "@/state/bootstrap";
import { fileDocument, fileReading } from "@/features/reader/viewer/FilePages";
import { fileTakes, useTaskFile } from "@/features/reader/viewer/Viewer";

/** A tab has its own toolbar and source selection. Read and draw the same page as the reader. */
export function useTabFile(owner: string, path: string, source: boolean) {
  const media = mediaKind(path);
  const target = { owner, path, reads: media ? "media" : "file" } as const;
  const read = useTaskFile(target, true);
  const { file, text, failure, original } = read;
  const doc = !media && file && text !== undefined ? fileDocument(path, text, { ...file, onFollow: openTaskLink }) : null;
  const byLines = doc?.kind === "pages" && (source || !doc.looks.source);
  useEffect(() => {
    if (byLines) void import("@/features/reader/diff/diff-runtime").then(runtime => runtime.startPainting());
  }, [byLines]);

  const body = failure ?? (media && original
    ? <div className="flex flex-col items-center gap-3">
        {media === "image" && <img src={original} alt={baseName(path)} className="max-h-[70vh] w-full rounded-md border border-line bg-bg object-contain" />}
        {media === "video" && <video src={original} controls className="max-h-[70vh] w-full rounded-md border border-line bg-bg" />}
        {media === "audio" && <audio src={original} controls className="w-full" />}
      </div>
    : doc?.kind === "pages" ? doc.pages[0]!.body({ split: false, source }) : <RegionSkeleton shape="text" />);
  return { body, file: file?.file, canToggleSource: doc?.kind === "pages" && doc.looks.source, takes: fileTakes(target, read) };
}

export function iconForFile(name: string): IconName {
  if (isMedia(name)) return "image";
  const reading = fileReading(name);
  if (reading === "page") return "preview";
  if (reading === "table") return "rows";
  if (reading === "lines") return "code";
  return "file";
}
