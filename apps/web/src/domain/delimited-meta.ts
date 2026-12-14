/** Bounds for the byte transfer, retained records/cells and a single page, respectively. */
export const DELIMITED_MAX_BYTES = 2 * 1024 * 1024;
export const DELIMITED_MAX_ROWS = 1_000;
export const DELIMITED_MAX_CELLS = 20_000;
export const DELIMITED_PAGE_ROWS = 100;

export const isDelimitedFile = (name: string) => /\.(csv|tsv)$/i.test(name);
