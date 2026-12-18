import type { DatabaseSync } from 'node:sqlite';
import { Problem, PROBLEM_CODE } from '@alpacawork/core';

/** The original lender's seat and both direct children must still form the same relationship. */
export function loanFor(db: DatabaseSync, borrower: string, target: string): string | undefined {
  const row = db.prepare(`SELECT q.id FROM requests q JOIN wait_cycles c ON c.id=q.wait_cycle_id
    JOIN tasks lender ON lender.external_id=c.task_id
    JOIN tasks a ON a.external_id=q.task_id JOIN tasks b ON b.external_id=q.lent_task_id
    WHERE q.task_id=? AND q.lent_task_id=? AND q.loan_ended_at IS NULL
      AND q.delivery_state NOT IN ('aborted','recorded_unconfirmed')
      AND NOT EXISTS (SELECT 1 FROM returns r WHERE r.request_id=q.id)
      AND a.parent_id=lender.id AND b.parent_id=lender.id
      AND a.lifecycle='active' AND b.lifecycle='active' AND lender.lifecycle='active'
    ORDER BY q.submitted_at DESC,q.id DESC LIMIT 1`).get(borrower, target);
  return row ? String(row.id) : undefined;
}

/**
 * What a change of these Tasks can settle: the open loans they borrow with or are lent by, and the borrowed Requests
 * to them that have no closing return yet. Each side reads its own index; a change of most Tasks finds none.
 */
export function loanWork(db: DatabaseSync, tasks: readonly string[]): { loans: { id: string; lendable: boolean }[]; borrowed: string[] } {
  const selected = JSON.stringify(tasks);
  const open = (side: 'task_id' | 'lent_task_id') => `SELECT q.id,
      EXISTS (SELECT 1 FROM tasks lent JOIN tasks parent ON parent.id=lent.parent_id
        WHERE lent.external_id=q.lent_task_id AND lent.lifecycle='active' AND parent.external_id=c.task_id) AS lendable
    FROM requests q JOIN wait_cycles c ON c.id=q.wait_cycle_id
    WHERE q.lent_task_id IS NOT NULL AND q.loan_ended_at IS NULL AND q.${side} IN (SELECT value FROM json_each(?1))`;
  const loans = db.prepare(`${open('task_id')} UNION ${open('lent_task_id')}`).all(selected)
    .map(row => ({ id: String(row.id), lendable: Number(row.lendable) === 1 }));
  const borrowed = db.prepare(`SELECT q.id FROM requests q
    WHERE q.task_id IN (SELECT value FROM json_each(?)) AND q.loan_request_id IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM returns r WHERE r.request_id=q.id)`).all(selected).map(row => String(row.id));
  return { loans, borrowed };
}

export function assertLendableSibling(db: DatabaseSync, lender: string, borrower: string, target: string): void {
  const siblings = borrower !== target && db.prepare(`SELECT 1 FROM tasks p
    JOIN tasks a ON a.parent_id=p.id JOIN tasks b ON b.parent_id=p.id
    WHERE p.external_id=? AND a.external_id=? AND b.external_id=?
      AND a.kind='task' AND b.kind='task' AND b.lifecycle='active'`).get(lender, borrower, target);
  if (!siblings) throw new Problem(PROBLEM_CODE.invalidInput, 'Lend a different active direct child of the same responsible', undefined,
    { reason: { kind: 'loan_requires_sibling' } });
}

export function userRequestedLoanTarget(task: string): never {
  throw new Problem(PROBLEM_CODE.forbidden, `Cannot lend or borrow ${task}: the user requested it`, { task },
    { reason: { kind: 'loan_target_requested_by_user', task } });
}
