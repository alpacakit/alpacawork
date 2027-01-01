import { isDeepStrictEqual } from 'node:util';
import { platform } from '@alpacawork/core';
import type { BuiltinAdapterId } from '@alpacawork/contract/agent-adapters';
/**
 * The settings screen's part of config.yaml: this PC's limits and `agents:` block as written. A save checks the same
 * rules as every read (`@alpacawork/contract`), so no writer can leave a config that runs break on. A project's title,
 * body and extracts are its Task's own (task update); its code location is project-settings'.
 */
import { randomUUID } from 'node:crypto';
import { ControlStore, readControlDatabase } from '@alpacawork/db';
import { CONFIG_FILE, digest, type TaskActor } from '@alpacawork/raw';
import { PROBLEM_CODE, Problem, errorBody } from '@alpacawork/core';
import { adapterCatalog, agentSettingSchemaFor, agentsSchema, ABSOLUTE_COMMAND_MESSAGE, modelRuleOrderSchema,
  selectableAgentOffer,
  type ServerAgentChoices, type ServerSettings, type ServerInspection } from '@alpacawork/contract';
import type { ConfigSetValues } from '@alpacawork/contract/config-yaml';
import { parseConfig, requireConfigBytes } from './config.js';
import { compileProfile, parseAgentsSettings, readAgentsSettings, type AgentsSettings } from './agents-settings.js';
import { inspectAgents, inspectAgent, type InspectionEnvironment } from './agents/availability.js';
import { modelListsForAgents, readMissingModelLists, refreshModelLists } from './agents/model-lists.js';
import { pricingForAgents } from './agents/vercel-pricing.js';
import { FileWriter } from './raw/storage.js';
import { readReportedContexts } from './agents/context-reported.js';
import { ModelRules, modelRootKey } from './control/model-rules.js';
import { requirePublished, FileJournal, type ConfigArea } from './control/file-journal.js';

const decode = (bytes: Uint8Array) => new TextDecoder('utf-8', { fatal: true }).decode(bytes);

/** Where the `agents:` block is written in the file: its key through its value and the comments it carries. */
function agentsBlock(text: string): { start: number; end: number } {
  const { document } = parseConfig(text);
  const contents = document.contents as { items?: { key: { value?: unknown; range?: number[] }; value?: { range?: number[] } }[] } | null;
  const pair = contents?.items?.find(item => item.key.value === 'agents');
  if (!pair?.key.range || !pair.value?.range) throw new Problem(PROBLEM_CODE.invalidSettings, `${CONFIG_FILE} has no agents`, undefined,
    { reason: { kind: 'config_section_missing', path: CONFIG_FILE, section: 'agents' } });
  return { start: pair.key.range[0]!, end: pair.value.range[2]! };
}
const emptyStamp = { latestVersion: 0, activeVersion: null };
function roots(root: string, config: ReturnType<typeof parseAgentsSettings>) {
  return readControlDatabase(root, db => {
    const rules = new ModelRules(db, config);
    const tasks = rules.view(modelRootKey());
    const coordinator = rules.view(modelRootKey(true));
    const stamp = ({ latestVersion, activeVersion }: typeof tasks) => ({ latestVersion, activeVersion });
    const prefix = (view: typeof tasks) => view.active ? modelRuleOrderSchema.parse(view.active.content).prefix : [];
    return { aiStack: prefix(tasks), coordinatorAiStack: prefix(coordinator),
      modelRoots: { tasks: stamp(tasks), coordinator: stamp(coordinator) } };
  });
}

/** The screen's hash is the digest of config.yaml's bytes, so any change to the file refuses a stale save. */
type SettingsReceipt = Omit<ServerSettings, 'modelLists' | 'offers'>;
function view(bytes: Buffer, root: string): SettingsReceipt {
  const text = decode(bytes);
  const config = parseAgentsSettings(text);
  const block = agentsBlock(text);
  const agentsText = text.slice(block.start, block.end);
  return { hash: digest(bytes), limits: config.limits, agentsText, agents: config.agents,
    ...(!platform.run.supportsCommandTimeout && { commandTimeoutUnavailable: true }),
    ...roots(root, config), catalog: adapterCatalog(),
    reportedContext: readReportedContexts(root) };
}
function agentChoices(root: string, receipt: SettingsReceipt, readable = receipt.agents): ServerAgentChoices {
  const modelLists = modelListsForAgents(root, readable);
  if (receipt.error) return { modelLists, offers: {} };
  const config = { limits: receipt.limits, agents: receipt.agents, modelLists };
  const offers = Object.fromEntries(Object.keys(config.agents).flatMap(key => {
    const offer = selectableAgentOffer(compileProfile(config, key));
    return offer ? [[key, offer]] : [];
  }));
  return { modelLists, offers };
}

function withAgentChoices(root: string, receipt: SettingsReceipt, readable?: AgentsSettings['agents']): ServerSettings {
  return { ...receipt, ...agentChoices(root, receipt, readable) };
}

/** Keep effective lists for readable profiles when the config cannot admit requests. */
function readableProfiles(bytes: Buffer): AgentsSettings['agents'] {
  try {
    const { values: { agents } } = parseConfig(decode(bytes));
    if (!agents || typeof agents !== 'object' || Array.isArray(agents)) return {};
    return Object.fromEntries(Object.entries(agents).flatMap(([key, setting]) => {
      const parsed = agentsSchema.safeParse({ [key]: setting });
      const profile = parsed.success ? parsed.data[key] : undefined;
      return profile && (profile.command === undefined || platform.paths.isAbsolute(profile.command)) ? [[key, profile]] : [];
    }));
  } catch { return {}; }
}

export async function readServerSettings(root: string): Promise<ServerSettings> {
  const { receipt, readable } = readSettingsReceipt(root);
  const settings = withAgentChoices(root, receipt, readable);
  return { ...settings, modelPricing: pricingForAgents(root, settings.agents, settings.modelLists) };
}
function readSettingsReceipt(root: string): { receipt: SettingsReceipt; readable?: AgentsSettings['agents'] } {
  let writer: FileWriter | undefined;
  let bytes: Buffer | undefined;
  try {
    new FileJournal(root).assertAvailable(CONFIG_FILE);
    writer = new FileWriter(root);
    bytes = requireConfigBytes(writer);
    return { receipt: view(bytes, root) };
  } catch (error) {
    return { receipt: { hash: null, limits: parseAgentsSettings('agents: {}').limits, agentsText: '', agents: {}, aiStack: [], coordinatorAiStack: [],
      modelRoots: { tasks: emptyStamp, coordinator: emptyStamp }, catalog: adapterCatalog(), error: errorBody(error).error },
      readable: bytes && error instanceof Problem && error.code === PROBLEM_CODE.invalidSettings ? readableProfiles(bytes) : undefined };
  } finally { writer?.close(); }
}

/**
 * Saves the limits and the agents block at once against the screen's hash. The agents block replaces its own lines as
 * typed; limits are written only where they changed. The publication receipt retains the authorized actor and time;
 * its old/new digests and saved view identify what changed. Retries retain that first receipt.
 */
export async function saveServerSettings(root: string, input: ConfigSetValues, opId: string = randomUUID(),
  actor: TaskActor = { kind: 'human' }): Promise<ServerSettings> {
  const edit = input.edit;
  const key = [input.expectedConfigHash, input.agents, edit, actor];
  const journal = new FileJournal(root);
  const replay = journal.replayConfig<SettingsReceipt>(opId, key);
  if (replay) {
    requirePublished(replay);
    return withAgentChoices(root, replay.body);
  }
  journal.assertAvailable(CONFIG_FILE);
  const agentsText = input.agents.endsWith('\n') ? input.agents : `${input.agents}\n`;
  let writer: FileWriter | undefined;
  try {
    writer = new FileWriter(root);
    const receipt = await writer.locked(async () => {
      const beforeBytes = writer!.read(CONFIG_FILE) ?? Buffer.alloc(0);
      // A config.yaml the screen cannot read is refused as such, before any staleness.
      const before = decode(beforeBytes);
      const current = parseAgentsSettings(before);
      const { document } = parseConfig(before);
      if (digest(beforeBytes) !== input.expectedConfigHash)
        throw new Problem(PROBLEM_CODE.conflict, 'Settings changed; reload before retrying', { path: CONFIG_FILE }, { reason: { kind: 'settings_changed' } });
      let rewrite = false;
      for (const [key, value] of Object.entries(edit.limits))
        if (value !== current.limits[key as keyof typeof current.limits]) { document.setIn(['limits', key], value); rewrite = true; }
      /* Initial release: Jev settings are not editable.
      if (edit.jev !== undefined && JSON.stringify(edit.jev) !== JSON.stringify(parseJevSettings(parseConfig(before).values.jev))) {
        document.set('jev', edit.jev);
        rewrite = true;
      }
      */
      // The agents block goes in as typed, even when serializing the other edits.
      const base = rewrite ? document.toString({ lineWidth: 0 }) : before;
      const block = agentsBlock(base);
      const edited = base.slice(0, block.start) + agentsText + base.slice(block.end);
      const output = Buffer.from(edited);
      const saved = view(output, root);
      // An unchanged file still answers this operation once, by a receipt that changes nothing else.
      if (output.equals(Buffer.from(before))) {
        const store = new ControlStore(root, { busyTimeoutMs: 10_000 });
        try { return store.writeOperation({ opId, operation: 'config.set',
          fingerprint: digest(Buffer.from(JSON.stringify(['config.set', key]))) }, db => {
          if (db.prepare('SELECT 1 FROM file_path_reservations WHERE path=?').get(CONFIG_FILE))
            throw new Problem(PROBLEM_CODE.conflict, 'Config file is reserved', undefined, { reason: { kind: 'config_file_reserved' } });
          return { status: 200, body: saved };
        }).body; } finally { store.close(); }
      }
      const areas: ConfigArea[] = [];
      if (actor.kind === 'main' && actor.message) {
        if (!isDeepStrictEqual(current.agents, saved.agents)) areas.push('ai');
        if (!isDeepStrictEqual(current.limits, saved.limits)) areas.push('general');
      }
      const outcome = journal.putConfig({ opId, bytes: output,
        expectedDigest: digest(beforeBytes), result: saved, fingerprintKey: key,
        audit: { actor, areas, at: new Date().toISOString() } });
      requirePublished(outcome);
      return outcome.body;
    });
    return withAgentChoices(root, receipt);
  } catch (error) {
    if (error instanceof Problem) throw error;
    throw new Problem(PROBLEM_CODE.ioFailure, 'Cannot confirm the settings were saved; reload and check the saved content', undefined,
      { reason: { kind: 'cannot_confirm_settings_were_saved_reload_and_check_saved_content' }, cause: error });
  } finally { writer?.close(); }
}

/** A configured or inspected command must be absolute in this host's syntax; the contract shape only rules out arguments,
 * control characters and trailing whitespace, so the screen can check a draft without knowing the server's OS. */
function absoluteCommand(command: string): string {
  if (!platform.paths.isAbsolute(command))
    throw new Problem(PROBLEM_CODE.invalidInput, ABSOLUTE_COMMAND_MESSAGE, undefined,
      { reason: { kind: 'agent_command_unavailable', path: command, detail: 'not_absolute' } });
  return command;
}

/** Fresh host observations for the explicit inspection command. */
export async function inspectServerSettings(root: string, input: { adapter?: BuiltinAdapterId; command?: string } = {}, environment?: InspectionEnvironment): Promise<ServerInspection> {
  const { receipt: settings } = readSettingsReceipt(root);
  const observations = input.adapter ? undefined : await inspectAgents(settings.agents, environment);
  if (observations) {
    const usable = Object.entries(observations.availability).flatMap(([key, { status }]) =>
      status === 'not_found' || status === 'signed_out' ? [] : [key]);
    void readMissingModelLists(root, settings.agents, new Set(usable), () => configuredAgents(root))
      .catch(error => console.error('Cannot refresh agent model lists', error));
  }
  const inspected = input.adapter && input.command !== undefined ? await inspectAgent(input.adapter,
    agentSettingSchemaFor(input.adapter).parse({ command: absoluteCommand(input.command) }), environment, true) : undefined;
  return { ...settings, ...observations, ...(inspected ? { inspected } : {}) };
}

function configuredAgents(root: string) {
  const settings = readAgentsSettings(root);
  if (!settings.ok) throw settings.error;
  return settings.config.agents;
}
export async function refreshConfiguredModelLists(root: string, environment?: InspectionEnvironment) {
  await refreshModelLists(root, configuredAgents(root), environment, () => configuredAgents(root));
  const { receipt, readable } = readSettingsReceipt(root);
  return agentChoices(root, receipt, readable);
}
