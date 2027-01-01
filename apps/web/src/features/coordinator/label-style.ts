/** A label's place in a line of text: `label-line` centres it on the surrounding text and its caret, including after a
 * wrap, and keeps a character's gap either side of the face it holds. */
export const labelPlaceClass = 'label-line h-5 min-w-0 max-w-full';
/** What holds a label's place in a sent message, whose folded preview is clamped to two lines (`line-clamp-2`).
 * WebKit (the desktop app's view) counts the lines inside an inline flex box, such as the place, as the paragraph's
 * own, so it clamped inside the first label: the label's number was cut short and the line was clipped through the
 * labels. The lines inside an inline block it does not count. The block stands on the place's baseline, so the label
 * is drawn where it was; it is never wider than the line, so a long label is cut short with its ellipsis. */
export const labelHoldClass = 'inline-block max-w-full';
/** The face drawn inside a label's place. */
export const badgeClass = 'inline-flex h-full min-w-0 items-center gap-1 rounded-control px-1.5 text-sm leading-none whitespace-nowrap';
export const taskTitleClass = 'max-w-[7em] truncate narrow:max-w-[4em]';
