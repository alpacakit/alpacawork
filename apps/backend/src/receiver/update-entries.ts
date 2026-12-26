/** Human-only HTTP authorization. Accepted work proceeds outside the receiver lifetime. */
import { codecs, defineEntry, defineEntryEndpoint, defineEntryNode, defineParameter, optional, required } from '@alpacakit/channels';
import { bindHttpEntry } from '@alpacakit/channels/http';
import { z } from 'zod';
import { updateReviewSchema } from '@alpacawork/contract';
import { parseInput, Problem, PROBLEM_CODE } from '@alpacawork/core';
import { requireRoot, withAct, type Context } from '../entries.js';
import { reviewUpdate, confirmAndStartUpdate, cancelUpdate, setAutomaticUpdates } from '../release/update-operation.js';
import { idSchema } from '../release/npm-records.js';
import { updateStatus } from '../release/update-status.js';
import { requireOperationId } from './request-scope.js';
const inputs = {
  status: z.object({}).strict(),
  review: z.object({ candidateId: idSchema.optional() }).strict(),
  confirm: z.object({ opId: z.uuid(), candidateId: idSchema, reviewDigest: z.string().regex(/^[a-f0-9]{64}$/) }).strict(),
  automatic: z.object({ enabled: z.boolean() }).strict(),
  check: z.object({}).strict(),
  cancel: z.object({ opId: z.uuid() }).strict(),
};
const parameter = (name: string, optionalValue = false) => defineParameter({ name, description: name,
  codec: codecs.string(), requirement: optionalValue ? optional() : required() });
/** Each entry's act is its own name, except the status read: the screen's side of reviewing an update (update.review). */
function entry<Name extends keyof typeof inputs>(name: Name, parameters: ReturnType<typeof defineParameter>[],
  method: 'GET' | 'POST', work: (workspace: string, input: z.output<typeof inputs[Name]>, context: Context) => unknown,
  act: `update.${'review' | 'confirm' | 'cancel' | 'automatic' | 'check'}` = `update.${name as Exclude<Name, 'status'>}`, execution?: 'lifecycle') {
  return defineEntryNode({ name, description: name, endpoints: [withAct(defineEntryEndpoint(defineEntry({ name, parameters,
    project: ({ values }) => values }), {
    handler: (raw: unknown, context: Context) => work(requireRoot(context), parseInput(inputs[name], raw) as z.output<typeof inputs[Name]>, context),
    channels: [bindHttpEntry({ method })],
  }), { name: act }, execution)] });
}
const status = (workspace: string, context: Context) => updateStatus(workspace, Date.now(), context.webBuild ?? null);
export const updateNode = defineEntryNode({ name: 'update', description: 'Check, configure, and apply server updates', children: [
  entry('status', [], 'GET', (workspace, _input, context) => status(workspace, context), 'update.review'),
  entry('review', [parameter('candidateId', true)], 'GET', async (workspace, input) => updateReviewSchema.parse(await reviewUpdate(workspace, input.candidateId))),
  entry('confirm', [parameter('opId'), parameter('candidateId'), parameter('reviewDigest')], 'POST', confirmAndStartUpdate),
  entry('automatic', [defineParameter({ name: 'enabled', description: 'Enable automatic updates',
    codec: codecs.boolean(), requirement: required() })], 'POST', async (workspace, input, context) => {
    await setAutomaticUpdates(workspace, input.enabled, requireOperationId(context.opId));
    context.reconcileUpdates?.();
    return status(workspace, context);
  }),
  entry('check', [], 'POST', async (workspace, _input, context) => {
    if (!await context.checkForUpdates!()) throw new Problem(PROBLEM_CODE.unstable, 'Could not check for a newer version', undefined,
      { reason: { kind: 'update_refused', reason: 'check_unanswered' } });
    return status(workspace, context);
  }, 'update.check', 'lifecycle'),
  entry('cancel', [parameter('opId')], 'POST', (workspace, input) => cancelUpdate(workspace, input.opId)),
] });
