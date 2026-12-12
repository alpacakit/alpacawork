import { useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { z } from "zod";
import { deliverableComparison, deliverableFrame, deliverablePartPath, deliverableStoredPart, fileFormat, totalTokenCounters } from "@alpacawork/contract";
import { useDeliverableRead } from "./deliverable-data";
export { useTaskDeliverables } from "./deliverable-data";
import { deliverableView, type DeliverableMode as Mode } from "./deliverable-view";
import { VersionJournal } from "./VersionJournal";
import { Icon } from "@/components/ui/icon";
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

type Props = {
  deliverable: string; version?: number; part?: string; against?: number; show?: Mode;
  size: "inline" | "full";
};

function ReferenceLink({ part }: { part: Part }) {
  let href = part.ref;
  if (part.kind === "commit") {
    const repo = typeof part.repo === "string" ? part.repo.replace(/^git@([^:]+):/, "https://$1/")
      .replace(/^ssh:\/\/git@/, "https://").replace(/(?:\.git)?\/?$/, "") : "";
    href = /^https?:\/\//i.test(repo) && /^[a-f0-9]+$/i.test(part.ref ?? "")
      ? repo + "/commit/" + part.ref : null;
  }
  return <div className="flex min-h-11 min-w-0 items-center gap-2 text-sm">
    <span className="shrink-0 text-muted">{part.label}</span>
    {href && /^https?:\/\//i.test(href) ? <a href={href} className="inline-link flex min-h-11 min-w-0 items-center break-all" target="_blank" rel="noreferrer" title={part.ref ?? undefined}>{part.kind === "commit" ? part.ref?.slice(0, 7) : part.ref}</a> : <code className="break-all">{part.ref}</code>}
  </div>;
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
  if (isHtml(name)) return <HtmlFrame url={url} name={name} />;
  if (format?.kind === "image") return <button type="button" className="block min-h-11 w-full cursor-zoom-in"
    onClick={event => openImage(event.currentTarget, url)}><img className={cn("mx-auto block max-w-full object-contain", !full && "max-h-72")} src={url} alt={part.label} /></button>;
  if (format?.kind === "video") return <video className="w-full" controls src={url} />;
  if (format?.kind === "audio") return <audio className="w-full" controls src={url} />;
  if (bytes.data) {
    const text = decodeText(bytes.data);
    if (text !== null) return format?.kind === "diff" ? <DiffBlock text={text} /> : <pre className={cn("m-0 overflow-auto whitespace-pre-wrap text-sm", !full && "max-h-72")}>{text}</pre>;
  }
  return <a className="inline-link flex min-h-11 items-center" href={url} target="_blank" rel="noreferrer">{name} · {typeof part.bytes === "number" && part.bytes + " B · "}{t("deliverable.open")}</a>;
}

export function DeliverableLink({ children, ...props }: Omit<Props, "size"> & { children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return <><Button variant="ref" onClick={() => setOpen(true)}>{children}</Button>
    {open && <FrameDialog {...props} onClose={() => setOpen(false)} />}</>;
}
export function FrameDialog({ onClose, ...props }: Omit<Props, "size"> & { onClose: () => void }) {
  const title = useDeliverableRead(deliverableFrame, props.version ? { id: props.deliverable, version: String(props.version) } : { id: props.deliverable });
  return <Dialog open onOpenChange={next => { if (!next) onClose(); }}>
    <DialogContent size="large" className="data-[size=large]:w-[min(68rem,96vw)]" aria-describedby={undefined}><DialogHeading title={title.data?.deliverable.name ?? props.deliverable} />
      <DialogBody><DeliverableFrame {...props} size="full" /></DialogBody>
    </DialogContent></Dialog>;
}

export function DeliverableFrame(props: Props) {
  const { t, i18n } = useTranslation("reader");
  const images = useImageViewer();
  const { deliverable: id, size } = props;
  const [version, setVersion] = useState(props.version);
  const [requested, setShow] = useState<Mode>(props.show ?? "whole");
  const [label, setLabel] = useState(props.part);
  const [opened, setOpened] = useState(false);
  const [journal, setJournal] = useState(false);
  const [metadata, setMetadata] = useState(false);
  const read = useDeliverableRead(deliverableFrame, version ? { id, version: String(version) } : { id });
  const data = read.data, current = data?.version, run = data?.run;
  const base = props.against ?? current?.based_on;
  const { mode: show, available } = deliverableView(requested, current, data?.parts ?? [], base);
  const comparison = useDeliverableRead(deliverableComparison, { id, from: String(base), to: String(current?.number) },
    show === "compare" && !!base && !!current);
  if (!data) return <span>{read.error ? read.error.message : id}</span>;
  const parts = data.parts.filter(p => p.role === (show === "change" ? "change" : "whole"));
  const pairs = comparison.data?.parts.filter(p => p.from?.role === "whole" || p.to?.role === "whole") ?? [];
  const files = parts.filter(p => p.kind === "file");
  const filePairs = pairs.filter(p => p.from?.kind === "file" || p.to?.kind === "file");
  const options = (show === "compare" ? filePairs : files).map(p => p.label);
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
  const preview = (p: Part, n: number) => p.kind !== "file" ? <ReferenceLink part={p} /> : <PartPreview id={id} version={n} part={p} full={size === "full"}
    openImage={(from, url) => images.open(from, slides, slides.findIndex(slide => slide.src === url))} />;

  const { input, cacheRead, cacheWrite, output } = run?.usage ?? {};
  const tokens = input?.run != null && cacheRead?.run != null && cacheWrite?.run != null && output?.run != null
    ? totalTokenCounters({ input: input.run, cacheRead: cacheRead.run, cacheWrite: cacheWrite.run, output: output.run }) : null;
  return <section data-deliverable={id} className={cn("my-2 min-w-0 text-ink", size !== "full" && "border-y border-rule py-2")}>
    <header className="flex flex-wrap items-center justify-between gap-x-3 border-b border-rule pb-1">
      <div className="min-w-0">
        {size === "inline" && <strong className="block text-base font-semibold">{data.deliverable.name}</strong>}
        {current && <div className="flex flex-wrap items-center gap-x-2">
          <b>{t("deliverable.version", { n: current.number })}</b>
          <time className="text-sm tabular-nums text-muted" dateTime={current.created_at}>{formatLogTime(current.created_at, i18n.language)}</time>
          {current.number !== data.latest && <Button variant="ref" size="touch" onClick={() => setVersion(undefined)}>{t("deliverable.latest", { n: data.latest })}</Button>}
        </div>}
      </div>
      {size !== "full" ? <Button variant="quiet" size="touch" onClick={() => setOpened(true)}>{t("deliverable.open")} <Icon name="right" /></Button>
        : !!data.latest && data.latest > 1 && <Button variant="quiet" size="touch" aria-expanded={journal} onClick={() => setJournal(!journal)}>
          {t("deliverable.history")} <span className="tabular-nums text-muted">{data.latest}</span><Icon name={journal ? "up" : "down"} />
        </Button>}
    </header>
    <div className={cn("grid min-w-0", journal && "grid-cols-[minmax(12rem,15rem)_minmax(0,1fr)] gap-x-6 narrow:grid-cols-1")}>
    {journal && current && <VersionJournal id={id} task={String(data.deliverable.task_id)} selected={current.number} onSelect={n => { setVersion(n); setLabel(undefined); setShow("whole"); }} />}
    <div className="min-w-0 narrow:row-start-1">
    {current && <nav className="flex flex-wrap items-center gap-x-3 border-b border-rule">
      {(["whole","change","compare"] as const).map(mode => <Button variant="ghost" size="touch" key={mode} aria-pressed={show === mode}
        className={cn("rounded-none whitespace-nowrap border-b-2 px-1 text-sm hover:text-ink disabled:opacity-50",
          show === mode ? "border-ink font-semibold text-ink" : "border-transparent text-muted")}
        disabled={!available[mode]} onClick={() => setShow(mode)}>{t("deliverable." + mode)}</Button>)}
      <Button variant="ref" size="touch" className="ml-auto" aria-expanded={metadata} onClick={() => setMetadata(!metadata)}>{t("deliverable.production")}</Button>
    </nav>}
    {metadata && current && <div className="text-sm text-muted">{run ? <dl className="grid grid-cols-[auto_1fr] gap-x-3">
      <dt>{t("deliverable.model")}</dt><dd>{run.observedModel ?? run.launch.modelId ?? "—"}</dd>
      <dt>{t("deliverable.effort")}</dt><dd>{run.launch.effort ?? "—"}</dd>
      <dt>{t("deliverable.elapsed")}</dt><dd>{run.started_at && run.ended_at ? <>
        {duration(Date.parse(run.ended_at) - Date.parse(run.started_at))} ({formatLogTime(run.started_at, i18n.language)} – {formatLogTime(run.ended_at, i18n.language)})</> : "—"}</dd>
      <dt>{t("deliverable.tokens")}</dt><dd>{tokens?.toLocaleString(i18n.language) ?? "—"}</dd>
    </dl> : t("deliverable." + current.source)}</div>}
    {show === "compare" && base && current && <strong className="text-sm font-medium">{t("deliverable.range", { from: base, to: current.number })}</strong>}
    {current?.change && <div className="my-3 text-base font-medium">{current.change}</div>}
    {options.length > 1 && <div className="mb-3 flex flex-wrap gap-x-2">{options.map(option =>
      <Button key={option} variant="quiet" size="touch" className={cn(option === selected && "bg-hover font-semibold")}
        aria-pressed={option === selected} onClick={() => setLabel(option)}>{option}</Button>)}</div>}
    {show === "compare" && current && base && pair ? pair.diff ? <DiffBlock text={pair.diff} /> :
      <div className="grid grid-cols-2 gap-3 narrow:grid-cols-1">{([["from", base], ["to", current.number]] as const).map(([side,n]) =>
        <div className="min-w-0" key={side}><div className="mb-1 text-sm text-muted">{t("deliverable.version", { n })}</div>
          {side === "to" && !pair.from && <div className="text-sm">{t("deliverable.added", { n })}</div>}
          {pair[side] ? preview(pair[side], n) : side === "to" ? t("deliverable.removed", { n }) : "—"}</div>)}</div>
      : show === "compare" ? comparison.error?.message : current && part ? preview(part, current.number) : null}
    {show === "compare" ? pairs.filter(p => p.from?.kind !== "file" && p.to?.kind !== "file").map(p =>
      <div key={p.label} className="grid grid-cols-2 gap-x-3 narrow:grid-cols-1">
        <div>{p.from && <ReferenceLink part={p.from} />}</div><div>{p.to && <ReferenceLink part={p.to} />}</div>
      </div>) : parts.filter(p => p.kind !== "file").map(p => <ReferenceLink key={p.label} part={p} />)}
    {!current && <div className="text-sm text-muted">{data.deliverable.note || t("deliverable.noVersion")}</div>}
    </div></div>
    {images.viewer}
    {opened && <FrameDialog {...props} version={current?.number} part={selected} show={show} onClose={() => setOpened(false)} />}
  </section>;
}
