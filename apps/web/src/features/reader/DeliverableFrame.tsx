import { useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { z } from "zod";
import { deliverableComparison, deliverableFrame, deliverablePartPath, deliverableStoredPart, deliverableSummary, fileFormat, totalTokenCounters } from "@alpacawork/contract";
import { commandRoute } from "@alpacawork/contract/command-path";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogHeading } from "@/components/ui/dialog";
import { useWorkspaceInfo } from "@/data/queries";
import { api, FILE_READ_BYTES } from "@/data/resources";
import { decodeText } from "@/domain/text-bytes";
import { duration } from "../analysis/format";
import { formatLogTime } from "@/domain/time";
import { useImageViewer, type SliderImage } from "./ImageSlider";
import { cn } from "@/lib/utils";
import { DiffBlock } from "./diff/DiffBlock";
import { HtmlFrame, isHtml } from "./files/HtmlFrame";

type Part = z.infer<typeof deliverableStoredPart>;
type Mode = "whole" | "change" | "compare";
type Props = {
  deliverable: string; version?: number; part?: string; against?: number; show?: Mode;
  size: "inline" | "card" | "full";
};

const listSchema = z.array(deliverableSummary);
function useDeliverableRead<T>(schema: z.ZodType<T>, params: Record<string, string>, enabled = true) {
  const root = useWorkspaceInfo(info => info.root);
  const search = new URLSearchParams(params).toString();
  return useQuery({ queryKey: ["deliverables", root, search, params.task ?? null], enabled: enabled && !!root,
    queryFn: ({ signal }) => api.request(commandRoute("deliverable/get") + "?" + search, schema, signal) });
}
export function useTaskDeliverables(task?: string) {
  return useDeliverableRead(listSchema, { task: task ?? "" }, !!task);
}

function PartPreview({ id, version, part, full, openImage }: {
  id: string; version: number; part: Part; full: boolean; openImage: (from: HTMLElement, url: string) => void;
}) {
  const { t } = useTranslation("reader");
  const name = part.path ?? part.label;
  const format = fileFormat(name);
  const url = deliverablePartPath(id, version, part.label);
  const readText = part.kind === "file" && !isHtml(name) && !!format && (!format.kind || format.kind === "diff");
  const bytes = useQuery({ queryKey: ["deliverable-content", useWorkspaceInfo(info => info.root), url], enabled: readText,
    staleTime: Infinity, queryFn: ({ signal }) => api.requestBytes(url, FILE_READ_BYTES, signal) });
  if (part.kind !== "file") {
    const href = part.kind === "commit" ? null : part.ref;
    return href && /^https?:\/\//i.test(href) ? <a className="inline-link flex min-h-10 items-center break-all" href={href} target="_blank" rel="noreferrer">{href}</a> : <code className="break-all">{part.ref}</code>;
  }
  if (isHtml(name)) return <HtmlFrame url={url} name={name} />;
  if (format?.kind === "image") return <button type="button" className="block min-h-10 w-full cursor-zoom-in"
    onClick={event => openImage(event.currentTarget, url)}><img className={cn("mx-auto block max-w-full object-contain", !full && "max-h-72")} src={url} alt={part.label} /></button>;
  if (format?.kind === "video") return <video className="w-full" controls src={url} />;
  if (format?.kind === "audio") return <audio className="w-full" controls src={url} />;
  if (bytes.data) {
    const text = decodeText(bytes.data);
    if (text !== null) return format?.kind === "diff" ? <DiffBlock text={text} /> : <pre className={cn("m-0 overflow-auto whitespace-pre-wrap text-sm", !full && "max-h-72")}>{text}</pre>;
  }
  return <a className="inline-link flex min-h-10 items-center" href={url} target="_blank" rel="noreferrer">{name} · {typeof part.bytes === "number" && part.bytes + " B · "}{t("deliverable.open")}</a>;
}

export function DeliverableLink({ children, ...props }: Omit<Props, "size"> & { children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return <><Button variant="ref" onClick={() => setOpen(true)}>{children}</Button>
    {open && <FrameDialog {...props} onClose={() => setOpen(false)} />}</>;
}
function FrameDialog({ onClose, ...props }: Omit<Props, "size"> & { onClose: () => void }) {
  const title = useDeliverableRead(deliverableFrame, props.version ? { id: props.deliverable, version: String(props.version) } : { id: props.deliverable });
  return <Dialog open onOpenChange={next => { if (!next) onClose(); }}>
    <DialogContent size="large" aria-describedby={undefined}><DialogHeading title={title.data?.deliverable.name ?? props.deliverable} />
      <DialogBody><DeliverableFrame {...props} size="full" /></DialogBody>
    </DialogContent></Dialog>;
}

export function DeliverableFrame(props: Props) {
  const { t, i18n } = useTranslation("reader");
  const images = useImageViewer();
  const { deliverable: id, size } = props;
  const [version, setVersion] = useState(props.version);
  const [show, setShow] = useState<Mode>(props.show ?? "whole");
  const [label, setLabel] = useState(props.part);
  const [opened, setOpened] = useState(false);
  const [metadata, setMetadata] = useState(false);
  const read = useDeliverableRead(deliverableFrame, version ? { id, version: String(version) } : { id });
  const data = read.data, current = data?.version, run = data?.run;
  const base = props.against ?? current?.based_on;
  const comparison = useDeliverableRead(deliverableComparison, { id, from: String(base), to: String(current?.number) },
    show === "compare" && !!base && !!current);
  if (!data) return <span>{read.error ? read.error.message : id}</span>;
  const parts = data.parts.filter(p => p.role === (show === "change" ? "change" : "whole"));
  const pairs = comparison.data?.parts.filter(p => p.from?.role === "whole" || p.to?.role === "whole") ?? [];
  const options = (show === "compare" ? pairs : parts).map(p => p.label);
  const selected = label && options.includes(label) ? label : options[0];
  const part = parts.find(p => p.label === selected);
  const pair = pairs.find(p => p.label === selected);
  const slides: SliderImage[] = [];
  function includeImage(p: Part | null, n: number) {
    if (p?.kind !== "file" || !p.path || fileFormat(p.path)?.kind !== "image") return;
    const src = deliverablePartPath(id, n, p.label);
    slides.push({ id: src, path: p.path, alt: p.label + " · " + t("deliverable.version", { n }), src });
  }
  if (current && show === "compare" && base && pair) {
    includeImage(pair.from, base);
    includeImage(pair.to, current.number);
  } else if (current) {
    for (const p of parts) includeImage(p, current.number);
  }
  const preview = (p: Part, n: number) => <PartPreview id={id} version={n} part={p} full={size === "full"}
    openImage={(from, url) => images.open(from, slides, slides.findIndex(slide => slide.src === url))} />;
  const canChange = !!current?.change || data.parts.some(p => p.role === "change");
  const { input, cacheRead, cacheWrite, output } = run?.usage ?? {};
  const tokens = input?.run != null && cacheRead?.run != null && cacheWrite?.run != null && output?.run != null
    ? totalTokenCounters({ input: input.run, cacheRead: cacheRead.run, cacheWrite: cacheWrite.run, output: output.run }) : null;
  return <section data-deliverable={id} className={cn("my-2 flex min-w-0 flex-col gap-2 text-ink",
    size !== "full" && "rounded-md border border-line bg-paper p-3")}>
    <div className={cn("grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-1", current && "border-b border-rule pb-1")}>
      {size !== "card" && <header className="col-start-1 row-start-1 flex flex-wrap items-center gap-x-2 narrow:col-span-2">
        {size === "inline" && <strong className="font-medium">{data.deliverable.name}</strong>}
        {current && <span className="text-sm">{t("deliverable.version", { n: current.number })}
          {current.number !== data.latest && <> · <Button className="min-h-10" variant="ref" onClick={() => setVersion(undefined)}>
            {t("deliverable.latest", { n: data.latest })}</Button></>}</span>}
      </header>}
      {current && <div className={cn("col-start-1 row-start-2 flex flex-wrap items-center justify-between gap-1",
        size === "full" ? "col-span-2" : size === "inline" && "col-span-2 narrow:col-span-1")}>
        <div className="flex flex-wrap gap-1">{(["whole","change","compare"] as const).map(mode =>
          <Button key={mode} aria-pressed={show === mode} variant={show === mode ? "outline" : "quiet"} className="min-h-10 narrow:min-h-10"
            disabled={mode === "change" && !canChange || mode === "compare" && !base} onClick={() => setShow(mode)}>{t("deliverable." + mode)}</Button>)}</div>
        <Button variant="ref" className="ml-auto min-h-10" aria-expanded={metadata} onClick={() => setMetadata(!metadata)}>{t("deliverable.production")}</Button>
      </div>}
      {size !== "full" && <Button variant="outline" className={cn("col-start-2 justify-self-end min-h-10 self-start",
        size === "card" ? "row-start-2" : current ? "row-start-1 narrow:row-start-2" : "row-start-2")}
        onClick={() => setOpened(true)}>{t("deliverable.open")}</Button>}
    </div>
    {metadata && current && <div className="text-sm text-muted">{run ? <dl className="grid grid-cols-[auto_1fr] gap-x-3">
      <dt>{t("deliverable.model")}</dt><dd>{run.observedModel ?? run.launch.modelId ?? "—"}</dd>
      <dt>{t("deliverable.effort")}</dt><dd>{run.launch.effort ?? "—"}</dd>
      <dt>{t("deliverable.elapsed")}</dt><dd>{run.started_at && run.ended_at ? <>
        {duration(Date.parse(run.ended_at) - Date.parse(run.started_at))} ({formatLogTime(run.started_at, i18n.language)} – {formatLogTime(run.ended_at, i18n.language)})</> : "—"}</dd>
      <dt>{t("deliverable.tokens")}</dt><dd>{tokens?.toLocaleString(i18n.language) ?? "—"}</dd>
    </dl> : t("deliverable." + current.source)}</div>}
    {show === "compare" && base && current && <strong className="text-sm font-medium">{t("deliverable.range", { from: base, to: current.number })}</strong>}
    {current?.change && <div className="text-sm">{current.change}</div>}
    {options.length > 1 && <div className="flex flex-wrap gap-1">{options.map(option =>
      <Button key={option} variant="outline" className={cn("min-h-10 rounded-full", option === selected && "border-ink bg-hover")}
        aria-pressed={option === selected} onClick={() => setLabel(option)}>{option}</Button>)}</div>}
    {show === "compare" && current && base && pair ? pair.diff ? <DiffBlock text={pair.diff} /> :
      <div className="grid grid-cols-2 gap-3 narrow:grid-cols-1">{([["from", base], ["to", current.number]] as const).map(([side,n]) =>
        <div className="min-w-0" key={side}><div className="mb-1 text-sm text-muted">{t("deliverable.version", { n })}</div>
          {side === "to" && !pair.from && <div className="text-sm">{t("deliverable.added", { n })}</div>}
          {pair[side] ? preview(pair[side], n) : side === "to" ? t("deliverable.removed", { n }) : "—"}</div>)}</div>
      : show === "compare" ? comparison.error?.message : current && part ? preview(part, current.number) : null}
    {!current && <div className="text-sm text-muted">{data.deliverable.note || t("deliverable.noVersion")}</div>}
    {images.viewer}
    {opened && <FrameDialog {...props} version={current?.number} part={selected} show={show} onClose={() => setOpened(false)} />}
  </section>;
}
