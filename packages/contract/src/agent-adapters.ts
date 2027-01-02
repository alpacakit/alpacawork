/** Browser-safe descriptions. Runtime protocol interpretation belongs to backend/agent-cli.
 * Defaults apply when a profile omits the corresponding setting.
 * Bridge flags: agent-cli/src/<id>.ts.
 */
import { deepFreeze } from '@alpacawork/core/freeze';
import { z } from 'zod';
import type { SystemVariableName } from './agent-variables.js';
import { fingerprintOptions } from './options-base.js';
import type { ModelContext } from './agent-context.js';
import type { RunAvailability } from './run-failure.js';

export const BUILTIN_ADAPTER_IDS = ['claude', 'codex', 'agy', 'grok', 'copilot', 'pi', 'opencode'] as const;

/** Keep the standard profiles first; aliases and other profiles follow their configured order. */
export function defaultAgentOrder<T>(items: readonly T[], name: (item: T) => string): T[] {
  const rank = (item: T) => {
    const index = BUILTIN_ADAPTER_IDS.findIndex(profile => profile === name(item));
    return index < 0 ? BUILTIN_ADAPTER_IDS.length : index;
  };
  return [...items].sort((left, right) => rank(left) - rank(right));
}
export const unavailableAgentKind = (id: unknown) => `Agent kind "${String(id)}" is unavailable in this version; select a supported adapter or remove this profile from config.yaml`;
export const builtinAdapterIdSchema = z.enum(BUILTIN_ADAPTER_IDS, { error: issue => unavailableAgentKind(issue.input) });
export type BuiltinAdapterId = z.infer<typeof builtinAdapterIdSchema>;
export type BridgeAdapterId = Exclude<BuiltinAdapterId, 'claude'>;
export const LAUNCH_MODES = ['start', 'resume'] as const;
export type LaunchMode = (typeof LAUNCH_MODES)[number];
type LaunchValues = Readonly<Record<string, unknown>>;
type LaunchModel = { modelId: string | null; effort: string | null };
export type AdapterDescription = {
  id: BuiltinAdapterId;
  /** The service's own names, untranslated: the product's full name and the short one a bar has room for. */
  names: { product: string; short: string };
  defaultParams: Readonly<Record<string, readonly string[]>>;
  modelDiscovery?: {
    keys: readonly string[];
    recommendedEffort: string | null;
  };
  prefix: readonly string[];
  options: Readonly<Record<LaunchMode, string>>;
  /** Decode a model or effort that is not stored in the standard selection fields. */
  readLaunchModel?: (values: LaunchValues) => LaunchModel;
  /** Values supplied by the adapter/session policy, independent of edited options.
   * Claude owns an assigned session; bridges discover it on start and receive it on resume.
   * All use stdin for instructions, so prompt/prompt_file are never option variables here.
   */
  system: Readonly<Record<LaunchMode, readonly SystemVariableName[]>>;
  fixedEnv: readonly string[];
  defaultEnv: readonly string[];
  /** Executable on the server PATH; null means the runtime is bundled. */
  command: string | null;
  /** How to ask its CLI, without a conversation, whether it is signed in, and the command that signs it in. `signedOut` is
   * the exit code or the words that say it is not; exit code 0 otherwise means it is. Null: it has no sign-in to ask about. */
  auth: { args: readonly string[]; signedOut: number | string; nextAction: string;
    /** Set when those arguments start the CLI itself rather than a sign-in command of its own. A program the user wrote
     * around the CLI would then get everything ready for work (a local model server, say), so the CLI on the PATH is asked. */
    startsCli?: true } | null;
  /** Whether it reports its account's plan limits without a conversation (the backend adapter's `limits`; a bridge's `--limits`). */
  limits: boolean;
  /** The model prefix of the plan those limits belong to, when they cover only its models: they hold no stack row that
   * names another model. Absent: they cover every model. */
  limitsModelPrefix?: string;
  /** Whether it compacts a conversation on request (with the conversation's own model), whether it takes words on what
   * the summary should keep in focus, and whether it needs a chosen model (not its automatic choice) to compact. Null: it
   * cannot, and a request to compact one of its conversations is refused. */
  compaction: { instructions: boolean; needsModel: boolean } | null;
  /** Each model's context window as shipped, by model candidate (or `-`): used until the agent itself says it, and
   * for an agent that never does (agent-context resolveContextLimits). */
  contextDefaults: Readonly<Record<string, ModelContext>>;
  referenceUrl: string;
};
const bridge = <Id extends BridgeAdapterId>(id: Id, names: AdapterDescription['names'], defaultParams: AdapterDescription['defaultParams'], start: string, resume: string,
  referenceUrl: string, defaultEnv: readonly string[] = [], fixedEnv: readonly string[] = [],
  overrides: Partial<Pick<AdapterDescription, 'command' | 'auth' | 'limits' | 'limitsModelPrefix' | 'compaction' | 'contextDefaults' | 'readLaunchModel' | 'modelDiscovery'>> = {}): AdapterDescription & { id: Id } =>
  ({ id, names, command: id, auth: null, limits: false, compaction: { instructions: true, needsModel: false }, contextDefaults: {}, ...overrides, defaultParams, prefix: ['alpacawork-agent', id], options: { start, resume },
    system: { start: ['result'], resume: ['result', 'session'] }, fixedEnv, defaultEnv, referenceUrl });
const me = '[--model {model}] [--effort {effort}]';
const result = '-o {result}';
const text = (value: unknown) => typeof value === 'string' ? value.trim() || null : null;
const selectedModel = (values: LaunchValues): LaunchModel => ({ modelId: text(values.model), effort: text(values.effort) });

export const AGENT_ADAPTERS: Readonly<{ [Id in BuiltinAdapterId]: AdapterDescription & { id: Id } }> = {
  claude: {
    id: 'claude', names: { product: 'Claude Code', short: 'Claude' }, command: 'claude', limits: true, compaction: { instructions: true, needsModel: false },
    // Claude Code's default windows. A turn's `modelUsage.contextWindow` can report a different window.
    contextDefaults: {
      opus: { window: 1_000_000 }, fable: { window: 1_000_000 },
      sonnet: { window: 1_000_000 }, haiku: { window: 1_000_000 },
    },
    auth: { args: ['auth', 'status'], signedOut: 1, nextAction: 'claude auth login' },
    defaultParams: {}, modelDiscovery: { keys: ['model', 'effort'], recommendedEffort: 'medium' },
    prefix: ['claude'], fixedEnv: ['CLAUDE_CONFIG_DIR'], defaultEnv: ['ANTHROPIC_API_KEY'],
    system: { start: ['session'], resume: ['session'] },
    // The agent's own subagents run outside alpacawork's placements, so the defaults leave them out.
    options: {
      start: '[--model {model}] [--effort {effort}] -p --session-id {session} --input-format stream-json --output-format stream-json --verbose --include-partial-messages --permission-mode bypassPermissions --permission-prompts none --disallowedTools Agent,Workflow',
      resume: '[--model {model}] [--effort {effort}] -p --resume {session} --input-format stream-json --output-format stream-json --verbose --include-partial-messages --permission-mode bypassPermissions --permission-prompts none --disallowedTools Agent,Workflow',
    }, referenceUrl: 'https://code.claude.com/docs/en/cli-reference',
  },
  // `agents.enabled=false` leaves out Codex's own subagents, as `--disallowedTools` does for Claude, and the bridge's
  // `--no-subagents` for Grok, Copilot and OpenCode. Antigravity has no option for it, and Pi has no subagents.
  codex: bridge('codex', { product: 'Codex', short: 'Codex' }, {}, '[-m {model}] [-c model_reasoning_effort={effort}] [-c service_tier={fast}] -c agents.enabled=false -s danger-full-access -o {result}',
  '[-m {model}] [-c model_reasoning_effort={effort}] [-c service_tier={fast}] -c agents.enabled=false -s danger-full-access resume -o {result} -- {session}',
  'https://learn.chatgpt.com/docs/cli/reference', ['OPENAI_API_KEY'], ['CODEX_HOME'],
  { modelDiscovery: { keys: ['model', 'effort', 'fast'], recommendedEffort: 'high' },
    auth: { args: ['login', 'status'], signedOut: 1, nextAction: 'codex login' }, limits: true,
    compaction: { instructions: false, needsModel: false },
    // The usable context windows in Codex 0.177.3, after reserved headroom (`modelContextWindow`).
    contextDefaults: {
      'gpt-6.2-sol': { window: 475_000 }, 'gpt-6.3-astra': { window: 258_400 },
      'gpt-6.1-terra': { window: 475_000 }, 'gpt-6-luna': { window: 258_400 },
    } }),
  // Grok 4.7 defaults to high; leave room for the CLI's configured effort.
  grok: bridge('grok', { product: 'Grok Build', short: 'Grok' }, {},
    `${me} --no-subagents ${result}`, `${me} --no-subagents ${result} --session {session}`, 'https://docs.x.ai/build/cli/reference', ['XAI_API_KEY'], ['GROK_HOME'],
    { modelDiscovery: { keys: ['model', 'effort'], recommendedEffort: null },
      auth: { args: ['models'], signedOut: 'You are not authenticated', nextAction: 'grok login' },
      limits: true, compaction: { instructions: false, needsModel: false } }),
  agy: bridge('agy', { product: 'Antigravity', short: 'Antigravity' }, {}, `${me} ${result}`, `${me} ${result} --conversation {session}`, 'https://antigravity.google/docs/cli/headless', [], [],
  { modelDiscovery: { keys: ['model', 'effort'], recommendedEffort: 'medium' },
    auth: { args: ['login', '--status'], signedOut: 'not signed in', nextAction: 'agy login' },
    limits: true, compaction: { instructions: false, needsModel: false },
    contextDefaults: { 'gemini-4-neon': { window: 512_000 }, 'gemini-helium': { window: 512_000 } } }),
  // Leave model and reasoning effort to the SDK so account and organization settings apply.
  copilot: bridge('copilot', { product: 'GitHub Copilot', short: 'Copilot' }, { model: [] },
    `[-m {model}] --no-subagents ${result}`, `[-m {model}] --no-subagents ${result} resume {session}`,
    'https://docs.github.com/en/copilot/reference/copilot-cli-reference', [], [],
    // On Auto, Copilot has no model to compact with until a turn of the process picks one, and compaction comes first.
    { command: null, auth: { args: ['--auth-status'], signedOut: 1, nextAction: 'gh auth login' }, limits: true,
      compaction: { instructions: true, needsModel: true } }),
  // Pi resolves a model from the user's providers and defaults to medium thinking when supported.
  pi: bridge('pi', { product: 'pi', short: 'pi' }, { model: [], effort: ['-', 'high', 'low', 'medium', 'xhigh', 'max', 'minimal', 'off'] },
    '[--model {model}] [--thinking {effort}] -o {result}',
    '[--model {model}] [--thinking {effort}] -o {result} --session {session}',
    'https://docs.pi.dev/latest/cli', [], ['PI_CODING_AGENT_DIR', 'PI_CODING_AGENT_SESSION_DIR'],
    // Pi signs in from inside: started without a usable model, it says to use `/login`.
    { auth: { args: ['--list-models'], signedOut: 'No models available', nextAction: 'pi', startsCli: true } }),
  // OpenCode resolves the model and its variants from its providers and project configuration.
  opencode: bridge('opencode', { product: 'OpenCode', short: 'OpenCode' }, { model: [] },
    `[--model {model}] --no-subagents ${result}`, `[--model {model}] --no-subagents ${result} --session {session}`,
    'https://opencode.ai/docs/cli/commands/#run', [],
    ['XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'XDG_CACHE_HOME', 'XDG_STATE_HOME'],
    { limits: true, limitsModelPrefix: 'opencode-go/', compaction: null,
      readLaunchModel: values => {
        const [model, variant] = text(values.model)?.split('#', 2) ?? [];
        return { modelId: text(model), effort: text(variant) };
      } }),
};
// Keep descriptors immutable even when imported by a mutable form draft.
deepFreeze(AGENT_ADAPTERS);
/** The failure of an agent that is not signed in, or whose sign-in its provider refused. */
export const signedOutAvailability = (id: BuiltinAdapterId): RunAvailability => {
  const signIn = AGENT_ADAPTERS[id].auth?.nextAction;
  return { cause: 'signed_out', ...(signIn ? { signIn } : {}) };
};
const adapterNames = (name: string) => Object.hasOwn(AGENT_ADAPTERS, name) ? AGENT_ADAPTERS[name as BuiltinAdapterId].names : null;
/** An agent's name as people see it: the service's for one named after its kind, else the name as configured. */
export const agentProductName = (name: string): string => adapterNames(name)?.product ?? name;
export const agentShortName = (name: string): string => adapterNames(name)?.short ?? name;
export const defaultParamKeys = (id: BuiltinAdapterId): string[] => [...(AGENT_ADAPTERS[id].modelDiscovery?.keys ?? Object.keys(AGENT_ADAPTERS[id].defaultParams))];

/** Display facts derived from a launch snapshot, without changing the choices sent to the agent. */
export function launchModelAndEffort({ adapter, values }: { adapter: string | null; values: LaunchValues }): LaunchModel {
  const read = adapter !== null && Object.hasOwn(AGENT_ADAPTERS, adapter)
    ? AGENT_ADAPTERS[adapter as BuiltinAdapterId].readLaunchModel : undefined;
  return (read ?? selectedModel)(values);
}

/** SHA-256 lowercase hex of UTF-8 JSON.stringify([default start, default resume]).
 * A content fingerprint, not a runtime protocol or trust version.
 */
export const optionsBase = (id: BuiltinAdapterId): string => fingerprintOptions(AGENT_ADAPTERS[id].options);
