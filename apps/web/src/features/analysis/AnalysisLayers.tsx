import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { RegionSkeleton } from "@/components/ui/skeleton";
import { PhoneSheet } from "@/features/coordinator/PhoneSheet";
import { useScreenHeight } from "@/components/ui/bottom-sheet";
import { defineLazyModule, LazyFailureView, useLazyModule } from "@/lib/lazy-surface";
import { giveFocusBack, openerChain } from "@/lib/focus-return";
import { cn } from "@/lib/utils";
import { closeAnalysisLayer } from "@/state/history-step";
import { storedReaderAddress, useViewStore } from "@/state/view-store";
import { CardPreview, CardSkeleton } from "./CardPreview";
import { useCardReads } from "./data";
import { listTitle } from "./lists";
import { AnalysisReadVisibility } from "./live";
import { PointerTip } from "./parts";
import { analysisSurfaces, analysisValues, type AnalysisPlace } from "./place";

const closeLayers = () => closeAnalysisLayer(0);

/** The panel and its loading state are ready with the face. Fetch the panel bodies separately. */
type LayersPart = typeof import("./Layers");
const layersModule = defineLazyModule<LayersPart>(() => import("./Layers"));
export const loadAnalysisLayers = (again?: string) => layersModule.load(again);

function CardLayer({ place, project, part, waitFrom }: {
  place: AnalysisPlace; project: string | null; part: LayersPart | undefined; waitFrom: number;
}) {
  const reads = useCardReads(project, place.span, place.card!, "day");
  return part ? <part.CardPane place={place} reads={reads} waitFrom={waitFrom} />
    : <CardPreview><CardSkeleton waitFrom={waitFrom} /></CardPreview>;
}

const layerOf = (place: AnalysisPlace) => place.card ? "card" : place.drill ? "drill" : place.check ? "check" : "list";

export function AnalysisLayerPane({ place, project }: { place: AnalysisPlace; project: string | null }) {
  const [root, setRoot] = useState<HTMLDivElement | null>(null);
  const content = useLazyModule(layersModule);
  const kind = layerOf(place);
  const placeKey = JSON.stringify(analysisValues(place));
  useLayoutEffect(() => { if (root) root.scrollTop = 0; }, [root, placeKey]);
  return <div ref={setRoot} data-analysis-layer={kind}
    className={cn("min-h-0 flex-1 overflow-auto px-5 pt-4", kind === "card" && "[scrollbar-gutter:stable]")}>
    <PointerTip root={root} />
    <LayerBody place={place} project={project} days={null} content={content} />
  </div>;
}

/** On narrow screens the selected analysis layer opens over the charts. */
export function AnalysisLayers({ place, project, days }: {
  place: AnalysisPlace; project: string | null; days: { from: string; to: string } | null;
}) {
  const { t } = useTranslation("analysis");
  const top = layerOf(place);
  const cardOpen = top === "card";
  const room = Math.round(useScreenHeight() * 0.88);
  const surface = useRef<HTMLElement | null>(null);
  const [surfaceBox, setSurfaceBox] = useState<HTMLElement | null>(null);
  const setSurface = useCallback((node: HTMLElement | null) => { surface.current = node; setSurfaceBox(node); }, []);
  const surfaces = analysisSurfaces(place);
  const depth = surfaces.length;
  const scrollKey = surfaces.at(-1);
  const positions = useRef(new Map<string, number>());
  const scrollNode = useRef<HTMLDivElement | null>(null);
  const setLayerScroll = useCallback((node: HTMLDivElement | null) => {
    if (!scrollKey) return;
    if (node) node.scrollTop = positions.current.get(scrollKey) ?? 0;
    else if (scrollNode.current) positions.current.set(scrollKey, scrollNode.current.scrollTop);
    scrollNode.current = node;
  }, [scrollKey]);
  useLayoutEffect(() => {
    for (const key of positions.current.keys()) {
      if (!surfaces.includes(key)) positions.current.delete(key);
    }
  }, [surfaces]);
  const open = depth > 0;
  const closeAt = depth - 1;
  const closeTopLayer = useCallback(() => closeAnalysisLayer(closeAt), [closeAt]);
  const content = useLazyModule(layersModule);
  const reading = useViewStore(state => storedReaderAddress(state) !== null);
  useEffect(() => {
    if (!open || reading) return;
    const key = (event: KeyboardEvent) => { if (event.key === "Escape" && !event.defaultPrevented) { event.preventDefault(); closeTopLayer(); } };
    addEventListener("keydown", key);
    return () => removeEventListener("keydown", key);
  }, [open, reading, closeTopLayer]);
  // A layer that opens takes the focus on its first control; back from a task to its list, the reader gives the focus
  // back to the row that opened it (its returnTo), as every window gives the focus back to what opened it.
  useEffect(() => {
    if (open) surface.current?.querySelector<HTMLElement>("[data-layer-focus]")?.focus({ preventScroll: true });
  }, [top, open]);
  // As every window does: what had the focus when the first layer opened gets it back when the last one closes (a
  // chart and its legend give it back to themselves, ChartGroup).
  const opener = useRef<Element[]>([]);
  useLayoutEffect(() => {
    if (open) { opener.current = openerChain(document.activeElement); return; }
    const chain = opener.current;
    opener.current = [];
    giveFocusBack(chain);
  }, [open]);
  if (!open) return null;
  const label = place.card ? t("card.make") : place.drill ? t(`overview.source.${place.drill.source}`)
    : place.check ? t("overview.checkDetail") : place.list ? listTitle(place.list) : "";
  const contents = <>
      <div className="flex min-h-12 items-center gap-2 pt-4.5 pe-2 pb-1.5 ps-4">
        <span className="me-auto" />
        <Button variant="ghost" size="icon" aria-label={t("list.close")} title={t("list.close")} data-layer-focus
          onClick={closeTopLayer}><Icon name="close" /></Button>
      </div>
      {/* The card keeps the scrollbar's room from the start, so the picture standing in place while its controls load
          keeps its width when they arrive taller than the window and bring the bar. */}
      <div key={top} ref={setLayerScroll} data-analysis-layer={top}
        className={cn("min-h-0 flex-1 overflow-auto px-6 narrow:px-4", cardOpen && "[scrollbar-gutter:stable]")}>
        <AnalysisReadVisibility value={!reading}>
          <LayerBody place={place} project={project} days={days} content={content} />
        </AnalysisReadVisibility>
      </div>
  </>;
  // Under the reader the layers keep their place (and the list its scroll), out of sight and reach.
  return <div className={reading ? "hidden" : "contents"}>
    <PointerTip root={surfaceBox} />
    {cardOpen
      ? <PhoneSheet ref={setSurface} role="dialog" aria-label={label} label={t("card.resize")}
          below={0} room={room} expanded onLetGo={closeLayers} store={null} first={0.82}
          className="z-(--layer-reader) animate-sheet rounded-t-pane border-t-hairline border-lit-line bg-lit shadow-float">
          {contents}
        </PhoneSheet>
      : <aside ref={setSurface} role="dialog" aria-label={label}
          className={cn("fixed inset-x-0 bottom-0 z-(--layer-reader) flex animate-sheet flex-col border-hairline border-lit-line bg-lit shadow-float",
              top === "list" ? "top-[18%] rounded-t-pane before:absolute before:top-1.5 before:left-1/2 before:-ms-4.5 before:h-1 before:w-9 before:rounded-xs before:bg-lit-line" : "top-[var(--bar-h,0px)]")}>
          {contents}
        </aside>}
  </div>;
}

function LayerBody({ place, project, days, content: { mod: part, failure, retry, reload } }: {
  place: AnalysisPlace;
  project: string | null;
  days: { from: string; to: string } | null;
  content: ReturnType<typeof useLazyModule<LayersPart>>;
}) {
  const [waitFrom] = useState(() => performance.now());
  if (failure !== undefined) return <LazyFailureView size="region" failure={failure} retry={retry} reload={reload} />;
  if (place.card) return <CardLayer place={place} project={project} part={part} waitFrom={waitFrom} />;
  if (!part) return <RegionSkeleton shape="analysisList" waitFrom={waitFrom} />;
  if (place.drill) return <part.DrillPane place={place} project={project} />;
  if (place.check) return <part.CheckPane key={place.check} place={place} project={project} />;
  return place.list && <part.ListPane key={JSON.stringify(place.list)} place={place} project={project} days={days} />;
}
