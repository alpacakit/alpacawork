type Width = {
  /** The column its words stand in. */
  column: string;
  /** The band over it, whose fields' frames stand where a row's ground does: --hang outside the words' line. */
  band: string;
};
/** A list of the change history: its titles take what room there is. */
export const LIST_WIDTH: Width = { column: "max-w-6xl", band: "max-w-[calc(var(--container-6xl)+2*var(--hang))]" };
/** An opened change, which is read line by line, and a list of short rows. */
export const DETAIL_WIDTH: Width = { column: "max-w-4xl", band: "max-w-[calc(var(--container-4xl)+2*var(--hang))]" };
