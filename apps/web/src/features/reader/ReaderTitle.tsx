import { memo, type Ref } from "react";
import { useSheetControl } from "./TaskSheet";

/**
 * The title scrolls with the reading and takes the column's whole width; its heading is also a sheet grip. It is read,
 * not edited, on this surface. Opened from a control, the reader puts the focus here.
 */
export const ReaderTitle = memo(function ReaderTitle({ id, title, titleRef }: { id: string; title: string; titleRef?: Ref<HTMLHeadingElement> }) {
  const sheet = useSheetControl();
  return <div {...sheet?.grip} className="min-w-0">
    <h2 ref={titleRef} tabIndex={-1} data-reader-title={id} dir="auto" className="mb-1 text-xl text-ink outline-none [text-wrap:balance] [word-break:auto-phrase] narrow:text-lg [overflow-wrap:anywhere]">{title}</h2>
  </div>;
});
