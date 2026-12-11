/** Both tabs share the draft and the controls for saving it, including while either tab awaits a read. */
export function serverDraftActions({ dirty, writeDisabled, awaited, writes }: {
  dirty: boolean; writeDisabled: boolean; awaited: boolean;
  // `busy` includes unconfirmed writes. `blocked` is a write from elsewhere on the same subject.
  writes: { pending: boolean; busy: boolean; blocked: boolean };
}) {
  const edit = !writeDisabled && !writes.busy && !writes.blocked;
  const reread = !writes.pending && !awaited;
  return { edit, discard: dirty && reread, save: dirty && edit && reread, reread };
}
