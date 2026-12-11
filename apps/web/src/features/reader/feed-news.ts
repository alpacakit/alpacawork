/**
 * Whether a row arriving in History is news, and so fades in where it lands: a row drawn above some report drawn before
 * it, in History's own order, whether written just now or while the saved History stood here, and wherever it lands
 * among them: above them all, or inside a turn under a newer row (a reply that came after the owner's report). Only
 * reports are counted: neither a day's divider nor the rows standing above the reports. What fills an empty feed, older
 * pages (under every report) and a report folding into another are not news; a group of reports answers to every report
 * it holds, so one joining it is no new row.
 */
export function feedNews(item: Element, stayed: readonly Element[]): boolean {
  // The retained nodes are already in document order, so the last report bounds the new ones.
  const last = stayed.filter(other => other.hasAttribute("data-report-key")).at(-1);
  return !!last && !!(item.compareDocumentPosition(last) & Node.DOCUMENT_POSITION_FOLLOWING);
}
