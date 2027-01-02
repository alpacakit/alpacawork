import { useState, type ComponentProps } from "react";
import { cn } from "@/lib/utils";
import { settledSize } from "./media-size";
import { useNearView } from "./near-view";

/** Request the image once it comes within a screen of being seen, so it is there by then. */
export function ViewportImage({ src, ...props }: Pick<ComponentProps<"img">, "src" | "alt" | "className" | "style" | "onError">) {
  const [image, setImage] = useState<HTMLImageElement | null>(null);
  const near = useNearView(image);
  return <img ref={setImage} src={near ? src : undefined} {...props} />;
}

/** The room a picture is given when its size was not known as it was first drawn. */
const UNKNOWN_SHAPE = 4 / 3;

/**
 * A picture in its own shape, never larger than it is, within the width around it and the height `--picture-h` sets.
 * Its room does not change as it loads: one of another shape than was known stands whole within it. Its own line, if it
 * has one, is an outline laid over its edge: a border would take room out of that shape. Until it is asked for, its words
 * (`alt`) stand in it, and are cut at its edge rather than stretch it.
 */
export function ShapedImage({ src, className, ...props }: { src: string } & Pick<ComponentProps<"img">, "alt" | "className" | "onError">) {
  const size = settledSize(src);
  const shape = size ? size.w / size.h : UNKNOWN_SHAPE;
  const byHeight = `var(--picture-h) * ${shape}`;
  return <ViewportImage src={src} {...props} className={cn("block h-auto max-w-full overflow-hidden object-contain", className)}
    style={{ aspectRatio: shape, width: size ? `min(${size.w}px, ${byHeight})` : `calc(${byHeight})` }} />;
}
