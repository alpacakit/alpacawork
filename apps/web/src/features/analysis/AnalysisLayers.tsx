import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { ReadFailure } from "@/components/ui/loadable";
import { RegionSkeleton } from "@/components/ui/skeleton";
import { PhoneSheet } from "@/features/coordinator/PhoneSheet";
import { keepFocusInside } from "@/features/reader/TaskSheet";
import { useScreenHeight } from "@/components/ui/bottom-sheet";
import { failedAddress } from "@/lib/failed-address";
import { giveFocusBack, openerChain } from "@/lib/focus-return";
import { cn } from "@/lib/utils";
import { windowBox, WindowWidthHandle } from "@/features/shell/docked-window";
import type { ReaderMode } from "@/features/reader/Reader";
import { closeAnalysisLayer } from "@/state/history-step";
import { readerShows, useNarrow, useViewStore } from "@/state/view-store";
import { CardPreview, CardSkeleton } from "./CardPreview";
import { useCardReads } from "./data";
import { listTitle } from "./lists";
import { PointerTip, useChoices } from "./parts";
import { analysisSurfaces, type AnalysisPlace } from "./place";

const closeLayers = () => closeAnalysisLayer(0);

/** The panel and its loading state are ready with the face. Fetch the panel bodies separately. */
type LayersPart = typeof import("./Layers");
let layersPart: LayersPart | undefined;
export const loadAnalysisLayers = (again?: string) => (again ? import(/* @vite-ignore */ again) as Promise<LayersPart>
  : import("./Layers")).then(part => layersPart = part);

function useLayerContent() {
  const [part, setPart] = useState(layersPart);
  const [attempt, setAttempt] = useState<{ again?: string; failure?: unknown }>({});
  useEffect(() => {
    if (part || "failure" in attempt) return;
    let live = true;
    const loaded = layersPart ? Promise.resolve(layersPart) : loadAnalysisLayers(attempt.again);
    loaded.then(next => { if (live) setPart(next); }, failure => { if (live) setAttempt({ ...attempt, failure }); });
    return () => { live = false; };
  }, [part, attempt]);

  const retry = () => {
    const address = failedAddress(attempt.failure);
    // A dynamic import remembers a failure by URL. Ask at a fresh address or reload if the browser gave no address.
    if (!address) { location.reload(); return; }
    setAttempt({ again: `${address.split("?")[0]}?again=${Date.now()}` });
  };
  return { part, attempt, retry };
}

function CardLayer({ place, project, part, waitFrom }: {
  place: AnalysisPlace; project: string | null; part: LayersPart | undefined; waitFrom: number;
}) {
  const bucket = useChoices(state => state.bucket);
  const reads = useCardReads(project, place.span, place.card!, bucket);
  return part ? <part.CardPane place={place} reads={reads} waitFrom={waitFrom} />
    : <CardPreview><CardSkeleton waitFrom={waitFrom} /></CardPreview>;
}

/**
 * What a number opens: the list of the tasks behind it; or the share card. A task opened from the list is the reader over
 * the face (the same window as on the list of tasks), and the list waits under it, out of sight, until the reader closes.
 * It is the reader's window, placed by the page as the reader is (Workbench, `mode`): docked, it stands as wide as the
 * reader would, its edge resizing it (and the reader with it) up to the whole screen, and the charts narrow beside it as
 * the list does, so another day or number opens in its place and the focus stays where it is (it moves into the window
 * when the window first opens). Where there is no room beside the charts, or the window was made full, it covers the
 * page as the reader does; on a phone it is a sheet from the bottom. × closes every layer; the list's way back and Back
 * close one.
 */
export function AnalysisLayers({ place, project, days, mode, canDock, windowHost, windowOverlay = false }: {
  place: AnalysisPlace; project: string | null; days: { from: string; to: string } | null; mode: ReaderMode; canDock: boolean;
  windowHost?: Element | null; windowOverlay?: boolean;
}) {
  const { t } = useTranslation("analysis");
  const narrow = useNarrow();
  const embedded = mode === "embedded";
  const cardOpen = !!place.card;
  const phoneCard = !embedded && narrow && cardOpen;
  const dockedInStage = mode === "docked" || (embedded && !windowOverlay);
  const overlayInStage = mode === "overlay" || (embedded && windowOverlay);
  const room = Math.round(useScreenHeight() * 0.88);
  const surface = useRef<HTMLElement | null>(null);
  const [surfaceBox, setSurfaceBox] = useState<HTMLElement | null>(null);
  const setSurface = useCallback((node: HTMLElement | null) => { surface.current = node; setSurfaceBox(node); }, []);
  const cardScroll = useRef<{ node: HTMLDivElement | null; top: number }>({ node: null, top: 0 });
  const setCardScroll = useCallback((node: HTMLDivElement | null) => {
    // Rotation can switch the frame while the card is open. Keep the person's place in the card.
    const saved = cardScroll.current;
    if (node) node.scrollTop = saved.top;
    else if (saved.node) saved.top = saved.node.scrollTop;
    saved.node = node;
  }, []);
  const depth = analysisSurfaces(place).length;
  const content = useLayerContent();
  const reading = useViewStore(state => readerShows(state) !== null);
  // Back to the layer under it, where there is one; × closes them all.
  const back = depth > 1;
  useEffect(() => {
    if (!depth || reading) return;
    const key = (event: KeyboardEvent) => { if (event.key === "Escape" && !event.defaultPrevented) { event.preventDefault(); closeAnalysisLayer(depth - 1); } };
    addEventListener("keydown", key);
    return () => removeEventListener("keydown", key);
  }, [depth, reading]);
  // A layer that opens takes the focus on its first control; back from a task to its list, the reader gives the focus
  // back to the row that opened it (its returnTo), as every window gives the focus back to what opened it.
  const rendered = depth > 0 && (!embedded || !!windowHost);
  const shown = useRef(false);
  useEffect(() => {
    const first = !shown.current;
    shown.current = rendered;
    if (rendered && (first || !dockedInStage)) surface.current?.querySelector<HTMLElement>("[data-layer-focus]")?.focus({ preventScroll: true });
  }, [place.list, place.card, phoneCard, rendered, dockedInStage]);
  // As every window does: what had the focus when the first layer opened gets it back when the last one closes (a
  // chart and its legend give it back to themselves, ChartGroup).
  const opener = useRef<Element[]>([]), open = depth > 0;
  useLayoutEffect(() => {
    if (open) { opener.current = openerChain(document.activeElement); return; }
    const chain = opener.current;
    opener.current = [];
    giveFocusBack(chain);
  }, [open]);
  useLayoutEffect(() => { if (!cardOpen) cardScroll.current.top = 0; }, [cardOpen]);
  if (!depth) return null;
  const label = place.card ? t("card.make") : place.list ? listTitle(place.list) : "";
  const contents = <>
      <div className={cn("flex min-h-12 items-center gap-2 pt-3.5 pe-3 pb-1.5 ps-6", narrow && "pt-4.5 pe-2 ps-4")}>
        {back && <button type="button" data-layer-focus onClick={() => closeAnalysisLayer(1)}
          className="-ms-2 inline-flex h-7 items-center gap-0.5 rounded-md ps-1 pe-2.5 text-muted hover:bg-hover hover:text-ink">
          <Icon name="left" className="size-3.5" />{t("list.back")}</button>}
        <span className="me-auto" />
        <Button variant="ghost" size="icon" aria-label={t("list.close")} title={t("list.close")} data-layer-focus={back ? undefined : ""}
          onClick={closeLayers}><Icon name="close" /></Button>
      </div>
      {/* The card keeps the scrollbar's room from the start, so the picture standing in place while its controls load
          keeps its width when they arrive taller than the window and bring the bar. */}
      <div ref={cardOpen ? setCardScroll : undefined} data-analysis-layer
        className={cn("min-h-0 flex-1 overflow-auto px-6 narrow:px-4", cardOpen && "[scrollbar-gutter:stable]")}>
        <LayerBody place={place} project={project} days={days} content={content} />
      </div>
  </>;
  // Under the reader the layers keep their place (and the list its scroll), out of sight and reach.
  const layer = <div className={reading ? "hidden" : "contents"}>
    <PointerTip root={surfaceBox} />
    {phoneCard
      ? <PhoneSheet ref={setSurface} role="dialog" aria-label={label} label={t("card.resize")}
          below={0} room={room} expanded onLetGo={closeLayers} store={null} first={0.82}
          className="z-(--layer-reader) animate-sheet rounded-t-pane border-t-hairline border-lit-line bg-lit shadow-float">
          {contents}
        </PhoneSheet>
      : <aside ref={setSurface} role="dialog" data-analysis-panel={embedded ? mode : narrow ? undefined : mode} data-window={embedded || !narrow ? "" : undefined} aria-label={label}
          onKeyDown={overlayInStage ? keepFocusInside : undefined}
          className={embedded ? "flex h-full min-h-0 w-full flex-1 flex-col overflow-hidden bg-lit"
            : narrow ? "fixed inset-x-0 top-[18%] bottom-0 z-(--layer-reader) flex animate-sheet flex-col rounded-t-pane border-hairline border-lit-line bg-lit shadow-float before:absolute before:top-1.5 before:left-1/2 before:-ms-4.5 before:h-1 before:w-9 before:rounded-xs before:bg-lit-line"
            : cn(windowBox(mode === "overlay" ? "overlay" : "docked"), "animate-side")}>
          {canDock && <WindowWidthHandle label={t("list.resize")} />}
          {contents}
        </aside>}
  </div>;
  return embedded ? (windowHost ? createPortal(layer, windowHost) : null) : layer;
}

function LayerBody({ place, project, days, content: { part, attempt, retry } }: {
  place: AnalysisPlace;
  project: string | null;
  days: { from: string; to: string } | null;
  content: ReturnType<typeof useLayerContent>;
}) {
  const [waitFrom] = useState(() => performance.now());
  if ("failure" in attempt) return <ReadFailure size="region" error={attempt.failure} retry={retry} />;
  if (place.card) return <CardLayer place={place} project={project} part={part} waitFrom={waitFrom} />;
  if (!part) return <RegionSkeleton shape="analysisList" waitFrom={waitFrom} />;
  return place.list && <part.ListPane key={JSON.stringify(place.list)} place={place} project={project} days={days} />;
}
