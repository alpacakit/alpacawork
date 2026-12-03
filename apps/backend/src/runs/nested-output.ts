import { closeSync, constants, fstatSync, openSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import type { AgentAdapter, ModelOutputEvent } from '../agents/adapters/types.js';
import { JsonlReader, MAX_LINE } from './readers/jsonl.js';

type Nested = NonNullable<AgentAdapter['nestedOutput']>;
type Reader = ReturnType<Nested['reader']>;
const READ_BYTES = 8 * 1024 * 1024;
/** Calls whose largest count is kept: a call's rows can stand apart, and a forked record copies earlier calls. */
const KNOWN_CALLS = 4096;
/** How often the folder is looked for until found: a session that keeps no record never has one. */
const FIND_SECONDS = 5;

/**
 * Follows the JSONL files in the folder an agent's stdout pointed to. A file last written before the Run began belongs to
 * an earlier Run of the same session and is followed from its end; any other, from its start, its reader leaving out rows
 * written before the Run. Within the Run a call is passed on only when its count grows, whichever file says it.
 */
export class NestedOutput {
  private folder: string | null = null;
  private readonly files = new Map<string, { lines: JsonlReader; read: Reader }>();
  private readonly known = new Map<string, number>();
  private nextFind = 0;
  constructor(readonly key: string, private readonly find: () => string | null, private readonly nested: Nested,
    private readonly since: number) {}

  read(second: number, onEvent: (event: ModelOutputEvent) => void): void {
    if (this.folder === null) {
      if (second < this.nextFind) return;
      this.nextFind = second + FIND_SECONDS;
      if ((this.folder = this.find()) === null) return;
    }
    let names: string[] = [];
    // The folder appears with the first subagent.
    try { names = readdirSync(this.folder).filter(name => name.endsWith('.jsonl')); } catch { /* not yet */ }
    for (const name of names) {
      let fd: number;
      try { fd = openSync(join(this.folder, name), constants.O_RDONLY | constants.O_NOFOLLOW); } catch { continue; }
      try {
        const stat = fstatSync(fd);
        if (!stat.isFile()) continue;
        let file = this.files.get(name);
        if (!file) {
          file = { lines: new JsonlReader(undefined, MAX_LINE, undefined, stat.mtimeMs < this.since * 1000 ? stat.size : 0), read: this.nested.reader(this.since) };
          this.files.set(name, file);
        }
        const { read } = file;
        file.lines.readFd(fd, value => { const event = read(value, second); if (event && this.grows(event)) onEvent(event); }, READ_BYTES);
      } finally { closeSync(fd); }
    }
  }

  private grows(event: ModelOutputEvent): boolean {
    if (event.kind !== 'call' || event.id === undefined) return true;
    const known = this.known.get(event.id);
    if (known !== undefined && event.tokens <= known) return false;
    this.known.delete(event.id);
    this.known.set(event.id, event.tokens);
    if (this.known.size > KNOWN_CALLS) this.known.delete(this.known.keys().next().value!);
    return true;
  }
}
