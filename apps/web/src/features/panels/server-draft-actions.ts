/**
 * Both tabs share the draft and the controls for saving it, including while either tab awaits a read. The draft is the
 * device's own: it is edited while serve is out of reach, and only its Save waits for serve (ServerDraftFooter).
 */
export function serverDraftActions({ dirty, writable, awaited, writes }: {
  dirty: boolean; writable: boolean; awaited: boolean;
  // `busy` includes unconfirmed writes. `blocked` is a write from elsewhere on the same subject.
  writes: { pending: boolean; busy: boolean; blocked: boolean };
}) {
  const edit = writable && !writes.busy && !writes.blocked;
  const reread = !writes.pending && !awaited;
  return { edit, discard: dirty && reread, save: dirty && edit && reread, reread };
}
