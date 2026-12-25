/**
 * Work in a task of its own, which lets whatever is waiting go first, the person's keys above all. What the screen draws
 * goes at the screen's own priority: at `background` it waits for as long as anything else is being drawn, and what was
 * read stood undrawn for seconds. Only work nobody waits for (a save, code fetched ahead) is `background`.
 * `scheduler.postTask` is not in every browser (https://developer.mozilla.org/docs/Web/API/Scheduler/postTask):
 * without it the work takes the next timer, or with `orNow` (a caller already in a task of its own) runs at once.
 */
type Priority = 'user-visible' | 'background';
type PostTask = (work: () => void, options: { priority: Priority }) => Promise<void>;
const postTask = () => (globalThis as { scheduler?: { postTask?: PostTask } }).scheduler;
export function later(work: () => void, { priority = 'user-visible' as Priority, orNow = false } = {}) {
  const scheduler = postTask();
  if (scheduler?.postTask) void scheduler.postTask(work, { priority }).catch(error => reportError(error));
  else if (orNow) work();
  else setTimeout(work, 0);
}
/**
 * Work nobody waits for, kept out of what is being done now: at an idle moment, within `limit` ms. A browser without
 * `requestIdleCallback` takes it as a background task.
 */
export function whenIdle(work: () => void, limit: number) {
  if (typeof requestIdleCallback === 'function') requestIdleCallback(() => work(), { timeout: limit });
  else later(work, { priority: 'background' });
}
/** Once what was just committed has been painted: what it opened can then be measured, scrolled to and focused. */
export const afterPaint = (then: () => void) => requestAnimationFrame(() => requestAnimationFrame(then));
