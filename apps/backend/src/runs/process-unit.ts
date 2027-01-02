import { createHash, randomBytes } from 'node:crypto';

/**
 * The unit name a Run's manager gets apart from serve (platform manager launch). A Run's own agent, a coordinator
 * turn's included, is launched without one and stays in its manager's unit.
 */
const unitPrefix = (root: string, id: string) => `alpacawork-run-${createHash('sha256').update(root).digest('hex').slice(0, 8)}-${id}-`;
export const processUnit = (root: string, id: string) => `${unitPrefix(root, id)}${randomBytes(3).toString('hex')}`;
/** Whether `unit` is a name `processUnit` gives Run `id`'s manager, so recovery stops that unit and no other. */
export const isProcessUnit = (root: string, id: string, unit: string) =>
  unit.startsWith(unitPrefix(root, id)) && /^[0-9a-f]{6}$/.test(unit.slice(unitPrefix(root, id).length));

/** Whether `unit` is a name `processUnit` gives the manager of any Run. */
export const isRunUnit = (unit: string) => /^alpacawork-run-[0-9a-f]{8}-.+-[0-9a-f]{6}$/.test(unit);
