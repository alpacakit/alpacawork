#!/usr/bin/env node
/** A single CLI entry point. Add an agent by registering its runtime here. */
import { AGENT_ADAPTERS, type BridgeAdapterId } from '@alpacawork/contract/agent-adapters';
import { run, type Runtime, type RuntimeIO } from './run.js';
import { CodexRuntime, codexLimits } from './codex.js';
import { platform, resolveExecutable } from '@alpacawork/core';
import type { LimitsReport } from '@alpacawork/contract/agent-limits';
import { CopilotRuntime, copilotLimits, inspectCopilotArgs } from './copilot.js';
import { AgyRuntime, agyLimits } from './agy.js';
import { GrokRuntime, grokLimits } from './grok.js';
import { PiRuntime } from './pi.js';
import { OpenCodeRuntime, openCodeLimits } from './opencode.js';

type AgentModule = { create(args: string[], io: RuntimeIO, command: string): Runtime; inspect?(args: string[]): Promise<boolean>;
  /** The account's plan limits and who it is, read without a conversation or a model call (`--limits`). */
  limits?(command: string): Promise<LimitsReport> };
const agents: Record<BridgeAdapterId, AgentModule> = {
  codex: { create: (args, io, command) => new CodexRuntime(args, io, command), limits: codexLimits },
  copilot: { create: (args, io) => new CopilotRuntime(args, io), inspect: inspectCopilotArgs, limits: copilotLimits },
  grok: { create: (args, io, command) => new GrokRuntime(args, io, command), limits: grokLimits },
  agy: { create: (args, io, command) => new AgyRuntime(args, io, command), limits: agyLimits },
  pi: { create: (args, io, command) => new PiRuntime(args, io, command) },
  opencode: { create: (args, io, command) => new OpenCodeRuntime(args, io, command), limits: openCodeLimits },
};

const stopping = new AbortController();
platform.run.enterGroup(() => stopping.abort());
const [agent, ...args] = process.argv.slice(2);
const module = agent && Object.hasOwn(agents, agent) ? agents[agent as BridgeAdapterId] : undefined;
if (!module) {
  process.stderr.write(`alpacawork-agent: ${agent ? `unknown agent: ${agent}` : 'agent name is required'}\nUsage: alpacawork-agent <agent> [agent options]\n`);
  process.exitCode = 1;
} else {
  try {
    const definition = AGENT_ADAPTERS[agent as BridgeAdapterId];
    if (!await module.inspect?.(args)) {
      let explicit: string | undefined;
      if (args[0] === '--command') {
        explicit = args[1];
        if (!explicit || !definition.command) throw new Error('--command requires an external executable path');
        args.splice(0, 2);
      }
      const command = definition.command ? resolveExecutable(definition.command, explicit, platform.commands.path(process.env)) : '';
      if (args.length === 1 && args[0] === '--limits') {
        if (!definition.limits || !module.limits) throw new Error(`${agent} reports no limits`);
        // One JSON line (limitsReportSchema); a failure exits 2, as the other model-free checks do.
        try { process.stdout.write(`${JSON.stringify(await module.limits(command))}\n`); }
        catch (error) {
          process.stderr.write(`alpacawork-agent: limits unavailable: ${error instanceof Error ? error.message : String(error)}\n`);
          process.exitCode = 2;
        }
      } else run(io => module.create(args, io, command), stopping.signal);
    }
  }
  catch (error) {
    process.stderr.write(`alpacawork-agent: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  }
}
