import type { ReactNode } from "react";
import { OPEN, OpenMark } from "./parts";

type Cell = { text: string; open?: () => void };
export type AnalysisTableRow = { key: string; label: string; name?: ReactNode; cells: Cell[] };

export function AnalysisTable({ title, heading, columns, rows }: {
  title: string; heading: string; columns: readonly string[]; rows: readonly AnalysisTableRow[];
}) {
  if (!rows.length) return null;
  return <table className="mt-3 w-full table-fixed text-sm narrow:block" aria-label={title}>
    <thead className="text-xs text-muted narrow:sr-only">
      <tr>
        <th scope="col" className="w-1/4 pe-2 pb-1 text-start font-medium">{heading}</th>
        {columns.map(column => <th key={column} scope="col" className="px-1 pb-1 text-end font-medium">{column}</th>)}
      </tr>
    </thead>
    <tbody className="narrow:block">
      {rows.map(({ key, label, name, cells }) => <tr key={key} className="border-t border-rule narrow:grid narrow:grid-cols-2 narrow:gap-x-3 narrow:py-2">
        <th scope="row" className="break-words pe-2 py-2 text-start align-top font-semibold narrow:col-span-2 narrow:py-0">
          {name ?? label}
        </th>
        {cells.map(({ text, open }, at) => {
          const column = columns[at]!;
          return <td key={column} className="px-1 py-2 text-end align-top tabular-nums narrow:px-0 narrow:py-0">
            <span className="sr-only narrow:not-sr-only narrow:me-2 narrow:text-muted">{column}</span>
            {open ? <button type="button" aria-label={`${label} · ${column} ${text}`} onClick={open}
              className={OPEN}>{text}<OpenMark /></button> : text}
          </td>;
        })}
      </tr>)}
    </tbody>
  </table>;
}
