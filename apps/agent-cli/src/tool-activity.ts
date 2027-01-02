import { jsonText, type BridgeToolEvent } from '@alpacawork/contract/agent-bridge';
import { RUN_TOOL_ID_LIMIT, RUN_TOOL_NAME_LIMIT, clipRunText, fullRunText, previewRunLine, previewToolInput, toolInputDocument, toolKind } from '@alpacawork/contract/run';
import type { RuntimeIO } from './run.js';

type StartedTool = Extract<BridgeToolEvent, { type: 'tool.started' }>;
/** How much of a call's arguments goes with its start: room for a long script, not for a file's whole text. */
const ARGUMENTS_LIMIT = 32 * 1024;

const carried = (id: unknown): id is string => typeof id === 'string' && id.length > 0 && id.length <= RUN_TOOL_ID_LIMIT;

/** The arguments whole when they fit; else the fields that do, in the order given, and the length of each left out. */
function callArguments(args: unknown): Pick<StartedTool, 'arguments' | 'omitted'> {
  if (args === null || args === undefined) return {};
  const length = jsonText(args, 0).length;
  if (length <= ARGUMENTS_LIMIT) return { arguments: args };
  if (typeof args !== 'object' || Array.isArray(args)) return { omitted: { '': length } };
  const kept: [string, unknown][] = [], omitted: Record<string, number> = {};
  let room = ARGUMENTS_LIMIT;
  for (const [name, value] of Object.entries(args)) {
    const size = jsonText(value, 0).length;
    if (size > room) omitted[name] = size;
    else { room -= size; kept.push([name, value]); }
  }
  return { arguments: Object.fromEntries(kept), omitted };
}

/** `name` is the agent's own for the tool, or `mcp__<server>__<tool>` for an MCP server's. */
export function emitToolStart(io: Pick<RuntimeIO, 'emit'>, id: unknown, name: unknown, args: unknown): void {
  if (!carried(id)) { io.emit({ type: 'tool.started', id: null }); return; }
  const called = typeof name === 'string' ? clipRunText(name, RUN_TOOL_NAME_LIMIT) : '';
  const tool = called.startsWith('mcp__') ? 'mcp_tool_call' : toolKind(called) === 'command' ? 'command_execution' : 'dynamic_tool_call';
  // The whole input goes with its preview, bounded as a step's opened text is, so opening the step reads all of it.
  const input = toolInputDocument(name, args);
  io.emit({ type: 'tool.started', id, tool, name: called || null, ...previewToolInput(name, args),
    ...input === undefined ? {} : { input: fullRunText(input) }, ...callArguments(args) });
}

export function emitToolEnd(io: Pick<RuntimeIO, 'emit'>, id: unknown, result: unknown, failed: boolean): void {
  if (!carried(id)) { io.emit({ type: 'tool.completed', id: null }); return; }
  io.emit({ type: 'tool.completed', id, result: previewRunLine(result), failed,
    ...typeof result === 'string' ? { output: fullRunText(result) } : {} });
}
