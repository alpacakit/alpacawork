/** The setup screen's state and offered skills with their installation. */
import { codecs, defineEntry, defineEntryEndpoint, defineEntryNode, defineParameter, optional, required } from '@alpacakit/channels';
import { bindHttpEntry } from '@alpacakit/channels/http';
import { firstRunRequestSchema, firstRunResponseSchema, jsonInput, skillsResponseSchema, skillsLatestResponseSchema, skillInstallResponseSchema } from '@alpacawork/contract';
import { Problem, PROBLEM_CODE, parseInput } from '@alpacawork/core';
import { SCREEN, withAct } from '../entries.js';
import type { Context } from './entries.js';

function screenEndpoint(name: string, method: 'GET' | 'POST', fields: Record<string, 'required' | 'optional'>, work: (input: unknown, context: Context) => unknown) {
  const entry = defineEntry({ name, parameters: Object.entries(fields).map(([name, need]) => defineParameter({ name, description: name,
    requirement: need === 'required' ? required() : optional(), codec: codecs.define({ schema: jsonInput, shape: { kind: 'string' } }) })), project: ({ values }) => values });
  return withAct(defineEntryEndpoint(entry, { handler: work, channels: [bindHttpEntry({ method })] }), SCREEN);
}
function need<T>(value: T | undefined): T {
  if (value === undefined) throw new Problem(PROBLEM_CODE.unavailable, 'Setup is not available here', undefined,
    { reason: { kind: 'setup_unavailable' } });
  return value;
}
export const firstRunNodes = [
  defineEntryNode({ name: 'first-run', description: 'Setup of a new workspace', endpoints: [
    screenEndpoint('first-run', 'GET', {}, (_input, context) => firstRunResponseSchema.parse(need(context.firstRun).get())),
    screenEndpoint('first-run', 'POST', { change: 'required' }, async (input, context) => {
      const { state } = await need(context.firstRun).change(parseInput(firstRunRequestSchema, input).change);
      context.personChanged?.('practice', state?.project ?? null);
      return firstRunResponseSchema.parse({ state });
    }),
  ] }),
  defineEntryNode({ name: 'skills', description: 'Offered skills and installation progress', endpoints: [
    screenEndpoint('skills', 'GET', {}, async (_input, context) => skillsResponseSchema.parse(await need(context.skills).status())),
  ], children: [
    defineEntryNode({ name: 'install', description: 'Install selected offered skills', endpoints: [
      screenEndpoint('install', 'POST', { press: 'required', names: 'required' }, (input, context) => skillInstallResponseSchema.parse(need(context.skills).install(input, context.opId))),
    ] }),
    defineEntryNode({ name: 'latest', description: 'Latest versions of offered repository skills', endpoints: [
      screenEndpoint('latest', 'GET', {}, async (_input, context) => skillsLatestResponseSchema.parse(await need(context.skills).latest())),
    ] }),
  ] }),
];
