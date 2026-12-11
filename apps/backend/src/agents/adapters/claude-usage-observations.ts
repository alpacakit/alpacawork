import { closeSync, constants, fstatSync, realpathSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { platform } from '@alpacawork/core';
import { RUN_TOOL_ID_LIMIT } from '@alpacawork/contract/run';
import { partialTokenCounters, usageObservationId, usageTimestamp,
  type UsageObservation } from '@alpacawork/contract/usage-observations';
import { JsonlReader } from '../../runs/readers/jsonl.js';
import { object, type Rejection } from './output.js';
import { UsageEvidence } from './usage-evidence.js';

type Raw = Record<string, unknown>;
type Call = { id: string; parentId: string | null; initial: Raw; delta: Raw | null };
const counters = (usage: Raw) => partialTokenCounters({ input: usage.input_tokens, cacheRead: usage.cache_read_input_tokens,
  cacheWrite: usage.cache_creation_input_tokens, output: usage.output_tokens });
const MAX_CHILD_BYTES = 64 * 1024 * 1024;
const assistantMarker = Buffer.from('"type":"assistant"');

/** Claude's stdout assistant blocks can precede the final delta. The closed stream owns usage,
 * its assistant blocks own tool IDs and reported time, and completed child transcripts own their finalized calls. */
export class ClaudeUsageObservations {
  private readonly evidence = new UsageEvidence();
  private readonly streams = new Map<string, Call>();
  private readonly backgroundTasks = new Map<string, { agent: boolean; terminal: boolean }>();

  constructor(private readonly session: string, private readonly run: { cwd: string; startedAt: string }) {}

  observe(value: unknown): void {
    const row = object(value);
    if (row.session_id !== this.session) return;
    const parentId = usageObservationId(row.parent_tool_use_id);
    if (row.type === 'assistant') this.assistant(row, parentId, false);
    if (row.type === 'stream_event') this.stream(row, parentId);
    if (row.type === 'system' && row.subtype === 'task_started' && typeof row.task_id === 'string') {
      if (!this.backgroundTasks.has(row.task_id)) {
        this.backgroundTasks.set(row.task_id, { agent: row.task_type === 'local_agent', terminal: false });
      }
    }
    if (row.type === 'system' && row.subtype === 'task_notification') {
      const parent = usageObservationId(row.tool_use_id);
      const task = typeof row.task_id === 'string' ? this.backgroundTasks.get(row.task_id) : undefined;
      if (task && !task.agent) return;
      if (!task || !parent) this.evidence.issue('transcript_unavailable');
      else if (!task.terminal) {
        task.terminal = true;
        this.child(row, parent);
      }
    }
  }

  private assistant(row: Raw, parentId: string | null, transcript: boolean): void {
    const message = object(row.message), id = usageObservationId(message.id);
    if (!id || message.model === '<synthetic>' || row.is_api_error_message === true) return;
    const key = { unit: 'call', id, parentId } as const;
    const previous = this.evidence.get(key);
    const content = Array.isArray(message.content) ? message.content.map(object) : [];
    const steps = content.flatMap(block => block.type === 'tool_use' && typeof block.id === 'string' &&
      block.id.length > 0 && block.id.length <= RUN_TOOL_ID_LIMIT ? [block.id] : []);
    const at = usageTimestamp(row.timestamp);
    const finalized = transcript && typeof message.stop_reason === 'string';
    this.keep(key, {
      time: previous?.time ?? (at ? { at, source: 'provider', since: null } : null),
      stepIds: [...new Set([...(previous?.stepIds ?? []), ...steps])],
      counters: previous?.final && !finalized ? previous.counters : counters(object(message.usage)),
      final: finalized || previous?.final === true,
    });
  }

  private stream(row: Raw, parentId: string | null): void {
    const event = object(row.event);
    const lane = JSON.stringify([parentId, usageObservationId(row.api_message_id)]);
    if (event.type === 'message_start') {
      const message = object(event.message), id = usageObservationId(message.id);
      if (!id || message.model === '<synthetic>') return;
      const initial = object(message.usage);
      this.streams.set(lane, { id, parentId, initial, delta: null });
      const key = { unit: 'call', id, parentId } as const;
      const previous = this.evidence.get(key);
      const at = usageTimestamp(row.timestamp);
      if (!previous) this.keep(key, { time: at ? { at, source: 'provider', since: null } : null,
        stepIds: [], counters: counters(initial), final: false });
      return;
    }
    const call = this.streams.get(lane);
    if (!call) return;
    if (event.type === 'message_delta') call.delta = { ...call.delta, ...object(event.usage) };
    if (event.type !== 'message_stop') return;
    this.streams.delete(lane);
    if (!call.delta) return;
    const key = { unit: 'call', id: call.id, parentId: call.parentId } as const;
    const previous = this.evidence.get(key);
    this.keep(key, { time: previous?.time ?? null, stepIds: previous?.stepIds ?? [], final: true,
      counters: counters({ ...call.initial, output_tokens: null, ...call.delta }) });
  }

  private keep(key: Pick<UsageObservation, 'unit' | 'id' | 'parentId'>,
    facts: Pick<UsageObservation, 'time' | 'counters' | 'final' | 'stepIds'>): void {
    this.evidence.add({ ...key, ...facts, scope: 'run', reason: !facts.final ? 'incomplete_call'
      : Object.values(facts.counters).includes(null) ? 'missing_counters' : facts.time === null ? 'missing_time' : null });
  }

  private child(row: Raw, parentId: string): void {
    const task = row.task_id;
    if (typeof task !== 'string' || !/^[a-z0-9_-]{1,100}$/i.test(task) ||
      typeof row.output_file !== 'string' || !platform.paths.isAbsolute(row.output_file)) {
      this.evidence.issue('transcript_unavailable');
      return;
    }
    // The notification's file can be a symlink. Only the matching transcript inside Claude's configured
    // projects directory is eligible, and the transcript rows must belong to this session's sidechain.
    let fd: number | undefined;
    try {
      const config = resolve(this.run.cwd, process.env.CLAUDE_CONFIG_DIR || join(platform.user.home(), '.claude'));
      const projects = realpathSync(join(config, 'projects')), file = realpathSync(row.output_file);
      if (!platform.paths.contains(projects, file)) throw new Error('Unexpected child transcript path');
      const path = relative(projects, file).split(sep);
      if (path.length !== 4 || path[0] === '..' || path[1] !== this.session ||
        path[2] !== 'subagents' || path[3] !== `agent-${task}.jsonl`) throw new Error('Unexpected child transcript path');
      fd = platform.files.openNoFollow(file, constants.O_RDONLY);
      const stat = fstatSync(fd);
      if (!stat.isFile() || stat.size > MAX_CHILD_BYTES) throw new Error('Child transcript is unavailable or too large');
      const lines = new JsonlReader(undefined, undefined, line => !line.includes(assistantMarker));
      const started = Date.parse(this.run.startedAt);
      const observe = (value: unknown) => {
        const child = object(value);
        if (child.type !== 'assistant' || child.sessionId !== this.session || child.isSidechain !== true) return;
        const at = usageTimestamp(child.timestamp);
        if (!at) this.evidence.issue('transcript_unavailable');
        else if (Date.parse(at) >= started) this.assistant(child, parentId, true);
      };
      lines.readFd(fd, observe, MAX_CHILD_BYTES);
      lines.finish(observe);
      if (lines.rejection) this.evidence.issue('transcript_unavailable');
    } catch {
      this.evidence.issue('transcript_unavailable');
    } finally {
      if (fd !== undefined) closeSync(fd);
    }
  }

  finish(rejection: Rejection | null) {
    if ([...this.backgroundTasks.values()].some(task => task.agent && !task.terminal)) this.evidence.issue('transcript_unavailable');
    return this.evidence.finish(rejection);
  }
}
