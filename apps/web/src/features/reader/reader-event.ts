/** The URL's event in the reading column, including a folded report and a record told on a reply's slip. */
export function readerEventElement(area: ParentNode, key: string, rowKey = key): HTMLElement | null {
  const escaped = CSS.escape(key);
  return area.querySelector<HTMLElement>(`[data-folded-report="${escaped}"]`)
    ?? area.querySelector<HTMLElement>(`[data-slip-records~="${escaped}"]`)
    ?? area.querySelector<HTMLElement>(`li[data-report-key="${CSS.escape(rowKey)}"]`);
}
