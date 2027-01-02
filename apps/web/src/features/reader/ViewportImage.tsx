import { useState, type ComponentProps } from "react";
import { cn } from "@/lib/utils";
import { emptyPicture, settledSize } from "./media-size";
import { useNearView } from "./near-view";

/** The room a picture is given when its size was not known as it was first drawn. */
const UNKNOWN_SIZE = { w: 4, h: 3 };

/**
 * Request the image once it comes within a screen of being seen, so it is there by then. Until then an empty picture of
 * its size stands in: without a source a browser lays out its words (`alt`) instead, by other rules than a picture's.
 */
export function ViewportImage({ src, ...props }: { src: string } & Pick<ComponentProps<"img">, "alt" | "className" | "style" | "onError">) {
  const [image, setImage] = useState<HTMLImageElement | null>(null);
  const near = useNearView(image);
  return <img ref={setImage} src={near ? src : emptyPicture(settledSize(src) ?? UNKNOWN_SIZE)} {...props} />;
}

/**
 * A picture in its own shape, never larger than it is, within the width around it and the height `--picture-h` sets.
 * Its room does not change as it loads: one of another shape than was known stands whole within it. Its own line, if it
 * has one, is an outline laid over its edge: a border would take room out of that shape.
 */
export function ShapedImage({ src, className, ...props }: { src: string } & Pick<ComponentProps<"img">, "alt" | "className" | "onError">) {
  const size = settledSize(src);
  const { w, h } = size ?? UNKNOWN_SIZE, shape = w / h;
  const byHeight = `var(--picture-h) * ${shape}`;
  return <ViewportImage src={src} {...props} className={cn("block h-auto max-w-full object-contain", className)}
    style={{ aspectRatio: shape, width: size ? `min(${w}px, ${byHeight})` : `calc(${byHeight})` }} />;
}
