import { beforeAll, expect, test } from 'vitest';
import { i18n, startI18n } from '@alpacawork/i18n';
import { undoOfferCopy, type OperationFacts } from '../src/data/write-operation';
import { intentKey } from '../src/data/write-intent';

beforeAll(startI18n);
// The approved words (English; i18n:check keeps the other catalogs complete), through the producer used by local admission. No keys are built from action names.
const cases = [
  ['message', 'coordinator/messages', 'Sent', 'Message cancelled'],
  ['report:approve', 'task/report', 'Marked T416 as done', 'Completion undone'],
  ['report:hold', 'task/report', 'Put T416 on hold', 'Hold undone'],
  ['report:unhold', 'task/report', 'Removed hold on T416', 'Back on hold'],
  ['write', 'move', 'Moved T416', 'Move undone'],
  ['write', 'responsible', 'Replaced the owner of T416', 'Owner replacement undone'],
  ['write', 'task/archive', 'Archived T416', 'Archive undone'],
  ['write', 'task/delete', 'Deleted T416', 'Deletion undone'],
  ['write', 'task/restore', 'Restored T416', 'Restoration undone'],
  ['write', 'project/new', 'Created a project', 'Project creation undone'],
] as const;
test.each(cases)('%s / %s names the completed press in one line and what was undone', async (action, path, text, undone) => {
  await i18n.changeLanguage('en');
  const row = { key: intentKey('/fixture', path, 'T416'), subject: { action, taskId: 'T416', label: 'Original title\nMore' } } as OperationFacts;
  const copy = undoOfferCopy(row);
  expect(copy).toMatchObject({ text, undone });
  // One line: what was typed or pressed on is not said back.
  expect(copy).not.toHaveProperty('detail');
});
test('unknown operations use the default cancellation', async () => {
  await i18n.changeLanguage('en');
  const row = { key: intentKey('/fixture', 'unknown', 'T416'), subject: { action: 'write', taskId: 'T416', label: '' } } as OperationFacts;
  expect(undoOfferCopy(row).undone).toBe('Undone');
});
