import { useComposedRefs } from "radix-ui/internal";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ComponentProps } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { RegionSkeleton } from "@/components/ui/skeleton";
import { PhoneSheet } from "@/features/coordinator/PhoneSheet";
import { useScreenHeight, useSheetDeparture } from "@/components/ui/bottom-sheet";
import { defineLazyModule, LazyFailureView, useLazyModule } from "@/lib/lazy-surface";
import { giveFocusBack, openerChain } from "@/lib/focus-return";
import { measureScrollGutter } from "@/lib/scroll-gutter";
import { cn } from "@/lib/utils";
import { closeAnalysisLayer } from "@/state/history-step";
import { storedReaderAddress, useViewStore } from "@/state/view-store";
import { CardPreview, CardSkeleton } from "./CardPreview";
import { useCardReads } from "./data";
import { forgetLayer, KeptIn, useKeptScroll } from "./kept";
import { drillWords, listTitle } from "./lists";
import { AnalysisReadVisibility } from "./live";
import { PointerTip } from "./parts";
import { analysisSurfaces, layerName, type AnalysisPlace } from "./place";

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
  useKeptScroll(root, layerName(place));
  return <div ref={useComposedRefs<HTMLDivElement>(setRoot, measureScrollGutter)} data-analysis-layer={kind}
    className="pane-side min-h-0 flex-1 overflow-auto pt-4 scroll-gutter">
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
      if (!surfaces.includes(key)) { positions.current.delete(key); forgetLayer(key); }
    }
  }, [surfaces]);
  const layerRef = useComposedRefs(setLayerScroll, measureScrollGutter);
  const open = depth > 0;
  const closeAt = depth - 1;
  const closeTopLayer = useCallback(() => closeAnalysisLayer(closeAt), [closeAt]);
  const content = useLazyModule(layersModule);
  const reading = useViewStore(state => storedReaderAddress(state) !== null || state.beside !== null);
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
  const label = place.card ? t("card.make") : place.drill ? drillWords(place.drill).title
    : place.check ? `${t("overview.checkDetail")} ${place.check}` : place.list ? listTitle(place.list) : "";
  const contents = <>
      <div className="flex min-h-12 items-center justify-between gap-2 ps-(--pane-inset) pe-2 pt-3 pb-1">
        <h2 dir="auto" className="min-w-0 truncate text-base font-semibold">{label}</h2>
        <Button variant="quiet" size="icon" aria-label={t("list.close")} title={t("list.close")} data-layer-focus
          onClick={closeTopLayer}><Icon name="close" /></Button>
      </div>
      <div key={top} ref={layerRef} data-analysis-layer={top}
        className="min-h-0 flex-1 overflow-auto scroll-gutter">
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
          className="pane-sheet z-(--layer-reader) animate-sheet rounded-t-surface border-t-hairline border-lit-line bg-surface shadow-float">
          {contents}
        </PhoneSheet>
      : <RisenAside ref={setSurface} role="dialog" aria-label={label}
          className={cn("pane-sheet fixed inset-x-0 bottom-0 z-(--layer-reader) flex animate-sheet flex-col border-hairline border-lit-line bg-surface shadow-float",
              top === "list" ? "top-[18%] rounded-t-surface before:absolute before:top-1.5 before:left-1/2 before:-translate-x-1/2 before:h-1 before:w-9 before:rounded-mark before:bg-lit-line" : "top-[var(--bar-h,0px)]")}>
          {contents}
        </RisenAside>}
  </div>;
}

/** The layers' own sheet (a list, a drill-down, a check), which goes as it came. */
function RisenAside({ ref, ...props }: ComponentProps<"aside">) {
  const own = useRef<HTMLElement>(null);
  useSheetDeparture(own);
  return <aside ref={useComposedRefs<HTMLElement>(own, ref)} {...props} />;
}

/** What is kept inside a detail is kept for that detail. */
const LayerBody = (props: Parameters<typeof LayerContent>[0]) => <KeptIn name={layerName(props.place)}><LayerContent {...props} /></KeptIn>;

function LayerContent({ place, project, days, content: { mod: part, failure, retry, reload } }: {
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
