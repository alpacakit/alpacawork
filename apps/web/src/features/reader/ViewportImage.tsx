import { useRef, type ComponentProps } from "react";
import { useSeen } from "@/lib/use-seen";

/** The enclosing preview reserves its size. Request the image once it enters the visible scroll area. */
export function ViewportImage({ src, ...props }: Pick<ComponentProps<"img">, "src" | "alt" | "className" | "onError">) {
  const image = useRef<HTMLImageElement>(null);
  const seen = useSeen(image);
  return <img ref={image} src={seen ? src : undefined} {...props} />;
}
