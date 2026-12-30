import { useState } from 'react';

/** Whether a fold is open: a problem arriving inside opens it, and it stays as the person leaves it, not closing under them once solved. */
export function useOpenOnIssue(issue: boolean) {
  const [open, setOpen] = useState(issue);
  const [had, setHad] = useState(issue);
  if (issue !== had) { setHad(issue); if (issue) setOpen(true); }
  return [open, setOpen] as const;
}
