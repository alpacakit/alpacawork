import { RegionSkeleton } from "@/components/ui/skeleton";
import { defineLazySurface } from "@/lib/lazy-surface";

/**
 * Deferred Markdown file renderer: keeps YAML front-matter parsing (`yaml`) out of the initial
 * startup bundle until a `.md` file is actually opened.
 */
export const markdownFileSurface = defineLazySurface(
  () => import("./MarkdownFileView"),
  (mod) => mod.MarkdownFileView,
  <RegionSkeleton shape="text" />,
);

export const MarkdownFile = markdownFileSurface.Surface;
