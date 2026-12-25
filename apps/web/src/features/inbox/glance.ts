/** A text at a glance runs its lines together: headings would read as stray words there, and the marks that open a line as stray signs. */
const HEADING_LINE = /^\s*#+\s.*$/gm;
const BLOCK_MARK = /^\s*(?:#+|[-*>])\s+/gm;
export const glanceOf = (text: string) => (text.replace(HEADING_LINE, "").trim() || text).replace(BLOCK_MARK, "");
