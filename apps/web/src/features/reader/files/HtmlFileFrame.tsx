import { RegionSkeleton } from "@/components/ui/skeleton";
import { baseName } from "@/domain/task-files";
import { openReaderFile } from "../../inbox/state";
import { EmbedFrame } from "../EmbedFrame";
import { FrameOpenActions } from "../FrameOpenActions";
import { useTaskFile } from "../viewer/Viewer";
import { HtmlFrame } from "./HtmlFrame";

/** A Task's HTML file a body embeds, live in the frame a deliverable stands in; one that cannot be shown says why there. */
export function HtmlFileFrame({ owner, path, caption, className }: { owner: string; path: string; caption: string; className?: string }) {
  const { failure, original } = useTaskFile({ owner, path, reads: "media" }, true);
  const name = caption || baseName(path);
  return <EmbedFrame data-html-file-frame={path} aria-label={name} caption={name} className={className}
    actions={original && <FrameOpenActions name={name} onOpenInTab={() => openReaderFile(owner, path)}
      onOpenMaximized={() => openReaderFile(owner, path, { maximize: true })} />}>
    {failure ?? (original ? <HtmlFrame url={original} name={name} /> : <RegionSkeleton shape="picture" />)}
  </EmbedFrame>;
}
