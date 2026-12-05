import { useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { i18n } from "@alpacawork/i18n";
import { cn } from "@/lib/utils";
import { useNarrow } from "@/state/view-store";
import { Icon } from "@/components/ui/icon";
import { RegionSkeleton } from "@/components/ui/skeleton";
import { OPEN, OpenMark, ReadPart, Section, Seg, tip, useChoices, useClientWidth, useReadSet, type PartRead } from "./parts";
import { parts, unitOf, type Kind } from "./format";

/** A cell: its number (its unit is the column's), its small window, its list; `split`: a share drawn as a small strip of its two parts. */
export type Cell = { text: string; tip?: string; open?: () => void; split?: [number, number] };
export type Row = { key: string; name: ReactNode; tag?: string; bar: number; cells: Cell[] };

export function BreakdownSection<K extends string, T>({ near, group, items, choose, read, children }: {
  near: (node: HTMLDivElement | null) => void; group: K; items: readonly (readonly [K, string])[];
  choose: (group: K) => void; read: PartRead<T>; children: (data: T) => ReactNode;
}) {
  const { t } = useTranslation("analysis");
  const title = t("breakdown.title"), set = useReadSet("breakdown", [read]);
  return <div ref={near}><Section title={title} aside={<Seg label={title} value={group} onChange={choose} items={items} />}>
    <ReadPart set={set} skeleton={<RegionSkeleton shape="analysisRows" />}>{([data]) => children(data as T)}</ReadPart>
  </Section></div>;
}

/** A table's unit is written once, in the heading. */
export const headWithUnit = (name: string, unit: string) => unit ? i18n.t("analysis:table.head", { name, unit }) : name;
export const head = (name: string, kind: Parameters<typeof unitOf>[0]) => headWithUnit(name, unitOf(kind));

/** A count or duration opens its tasks only when there are any. */
export const cell = (kind: Exclude<Kind, "tokens">, value: number, open: () => void): Cell =>
  ({ text: parts(kind, value).value, open: value ? open : undefined });

/**
 * A breakdown: the name, then the numbers, each a way into its tasks. The rows stand by the first number, most first,
 * and that column draws a quiet bar of how many, to compare the rows by. Each column's unit is in its heading, once.
 * The table is as wide as the page is now: the name over its left quarter (wrapping, never cut), the numbers sharing
 * the rest evenly. A heading wraps to the lines it needs, never over its neighbour.
 * Where the numbers would have less than `MIN_COLUMN` each (a phone, a narrow window, a long language), the table shows
 * the name and one column, chosen from that column's own heading: it never scrolls sideways. The first ten rows stand;
 * the rest come with a press.
 */
export const MIN_COLUMN = 88;

export function TableColumnPicker({ columns, selected, label, onChange }: {
  label?: string; columns: readonly string[]; selected: number; onChange: (column: number) => void;
}) {
  return <span className="relative inline-flex max-w-full items-center">
    <select aria-label={label ?? columns[selected]} value={selected} onChange={event => onChange(Number(event.target.value))}
      className={`max-w-full appearance-none truncate bg-transparent pe-4 text-end text-xs text-soft ${label ? "narrow:min-h-11" : ""}`}>
      {columns.map((each, index) => <option key={index} value={index}>{each}</option>)}
    </select>
    <Icon name="down" className="pointer-events-none absolute end-0 size-3 text-soft" />
  </span>;
}
/** Whether a table `width` pixels wide holds all its `count` numbers side by side (each at least MIN_COLUMN). */
export const holdsAll = (width: number, count: number) => (width * 0.75 - 6) / Math.max(1, count) >= MIN_COLUMN;

export function BreakdownTable({ id, head, columns, rows, limit = 10, tone = "muted" }: { id: string; head: string; columns: string[]; rows: Row[]; limit?: number;
  /** The colour of the rows' bars (the look's: tasks done's green, the AI's use working's blue), deeper the longer. */
  tone?: "done" | "working" | "muted" }) {
  const { t } = useTranslation("analysis");
  const all = useChoices(state => state.all);
  const [shown, setShown] = useState<Record<string, number>>({});
  const on = Math.min(shown[id] ?? 0, columns.length - 1);
  const narrow = useNarrow();
  const [box, width] = useClientWidth(rows.length > 0);
  if (!rows.length) return <p className="text-soft">{t("usage.none")}</p>;
  const one = narrow || width > 0 && !holdsAll(width, columns.length);
  const sorted = [...rows].sort((a, b) => b.bar - a.bar);
  const most = Math.max(1, ...sorted.map(row => row.bar));
  const visible = all ? sorted : sorted.slice(0, limit);
  const shows = (at: number) => !one || at === on;
  return <div ref={box}>
    <table className="w-full table-fixed border-collapse">
      <colgroup>
        <col style={{ width: one ? "auto" : "25%" }} />
        {columns.map((name, at) => shows(at) && <col key={name} style={one ? { width: "45%" } : undefined} />)}
      </colgroup>
      <thead><tr className="text-xs text-soft">
        <th className="pb-1.5 text-start align-bottom font-normal">{head}</th>
        {columns.map((name, at) => shows(at) && <th key={name} className="px-2 pb-1.5 text-end align-bottom font-normal hyphens-auto [overflow-wrap:break-word] [word-break:auto-phrase]">
          {one
            // The column's name chooses which column shows: the arrow says it opens a choice.
            ? <TableColumnPicker columns={columns} selected={on} onChange={column => setShown({ ...shown, [id]: column })} />
            : name}
        </th>)}
      </tr></thead>
      <tbody className="border-t border-rule">{visible.map(row => <tr key={row.key} className="h-10 border-b border-rule text-base">
        <td dir="auto" className="py-1.5 pe-3 [overflow-wrap:anywhere]">{row.name}{row.tag && <small className="ms-1.5 text-soft">{row.tag}</small>}</td>
        {row.cells.map((cell, at) => {
          if (!shows(at)) return null;
          const body = <>{cell.split && <Split parts={cell.split} />}<span className="tabular-nums">{cell.text}</span></>;
          return <td key={at} className="text-end">
            <span className="flex h-9.75 items-center justify-end gap-2 px-2">
              {/* The first number's column draws how many before it: the rows compared at a glance. */}
              {at === 0 && !one && <i style={{ width: `${row.bar / most * 100}%`, background: `color-mix(in oklab, var(--${tone}) ${Math.round(45 + 55 * row.bar / most)}%, var(--bg))` }}
                className="me-auto block h-1.5 max-w-[60%] min-w-0.5 rounded-full" />}
              {cell.open
                ? <button type="button" onClick={cell.open} {...(cell.tip ? tip(cell.tip) : {})} className={cn(OPEN, "items-center")}>{body}<OpenMark /></button>
                : <span className="inline-flex items-center" {...(cell.tip ? tip(cell.tip) : {})}>{body}<i aria-hidden className="ms-0.5 inline-block size-3 flex-none" /></span>}
            </span>
          </td>;
        })}
      </tr>)}</tbody>
    </table>
    {rows.length > limit && <button type="button" onClick={() => useChoices.getState().choose({ all: !all })}
      className="-mx-1 mt-2.5 rounded-sm px-1 text-base text-muted decoration-ink underline-offset-4 hover:bg-hover hover:text-ink hover:underline">
      {all ? t("breakdown.top") : t("breakdown.all", { count: rows.length })}</button>}
  </div>;
}

/** A share as a small strip (40px) of its two parts: without fixes in green, with fixes in orange. */
function Split({ parts: [passed, reworked] }: { parts: [number, number] }) {
  return <span aria-hidden className="me-2 inline-flex h-1.5 w-10 gap-px overflow-hidden rounded-full">
    <i style={{ flex: passed }} className="block bg-done" /><i style={{ flex: reworked }} className="block bg-reworked" />
  </span>;
}
