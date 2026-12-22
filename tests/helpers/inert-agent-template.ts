/** Domain fixtures keep built-in settings and route any accidental launch to an inert local executable. */
import { AGENTS_TEMPLATE } from './agents-template.ts';
import { installAgentStub } from './agent-stub.ts';
export function inertAgentTemplate(root: string) {
  process.env.PATH = installAgentStub(root, 'claude');
  return AGENTS_TEMPLATE;
}
