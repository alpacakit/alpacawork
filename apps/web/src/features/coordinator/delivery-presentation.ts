/** The queue's one ordered control table, shared by both queue surfaces and local/server rows. */
export function rowControl(input: { closing: boolean; withdrawal?: 'live' | 'unknown'; deliveryError?: boolean; sending: boolean; requested: boolean; server: boolean; takesInput: boolean }) {
  if (input.closing) return 'closing';
  if (input.withdrawal === 'live') return 'withdrawing';
  if (input.sending) return 'handing';
  if (input.withdrawal === 'unknown') return 'cancel';
  if (input.deliveryError) return 'cancel';
  if (input.requested) return 'requested';
  return input.server && input.takesInput ? 'send-now' : 'cancel';
}


/** A worded action on a message's delivery line (take back, send again, retry): quiet as the line's words, underlined as the
 * conversation's other worded actions (its "Fold"), brought up to the ink under the pointer. Only how it looks; its box is its words. */
export const LINE_ACTION = "ml-3 text-muted underline decoration-line underline-offset-3 hover:text-ink hover:decoration-ink disabled:no-underline disabled:opacity-38";

/**
 * Where the one line under a message stands: its delivery state, then the work on it and the answered line. All of them
 * take their place from here, so the words stay where they are as one takes over from the other.
 *
 * STATE_ROOM is around the line: its small type, and half the answer's size under it. STATE_LINE is the line itself. On a
 * phone it is a finger's height and takes no more room for it: it reaches over that room and the reply's type-block over
 * it (so whatever stands over it keeps type-block under itself), its words one answer half-leading under the middle so
 * they stand equally far from the two. Words that run to more lines grow it downward.
 */
export const STATE_ROOM = "mb-[calc(var(--text-base)/2)] text-xs";
export const STATE_LINE = "box-content min-h-lh narrow:[--half-leading:calc((var(--answer-line)-var(--text-base))/2)] narrow:[--press-up:calc((--spacing(11)-1lh+var(--half-leading))/2)] narrow:[--press-down:calc((--spacing(11)-1lh-var(--half-leading))/2)] narrow:-mt-[calc(var(--answer-line)/2)] narrow:-mb-[calc(var(--text-base)/2)] narrow:pt-(--press-up) narrow:pb-(--press-down)";
