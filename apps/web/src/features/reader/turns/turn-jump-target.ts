/** History can draw a turn before its result arrives, or draw its working card outside the turn's section. */
export function turnJumpTarget(feed: HTMLElement | null, turnKey: string, reportKey?: string) {
  const section = feed?.querySelector<HTMLElement>(`[data-turn="${CSS.escape(turnKey)}"]`);
  if (!section) return null;
  const record = reportKey && section.querySelector<HTMLElement>(`li[data-report-key="${CSS.escape(reportKey)}"]`);
  const working = section.hasAttribute("data-working-row") ? section
    : section.querySelector<HTMLElement>(":scope > ol > [data-working-row]:not([data-turn])");
  return { section, record: record || null, working };
}
