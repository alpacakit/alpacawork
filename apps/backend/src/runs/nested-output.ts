import { closeSync, constants, fstatSync, openSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import type { AgentAdapter, ModelOutputEvent } from '../agents/adapters/types.js';
import { JsonlReader, MAX_LINE } from './readers/jsonl.js';

type Nested = NonNullable<AgentAdapter['nestedOutput']>;
type Reader = ReturnType<Nested['reader']>;
const READ_BYTES = 8 * 1024 * 1024;

/**
 * Follows the JSONL files in a folder an agent's stdout named. A file already there when the folder was first read is
 * followed from its end, as it belongs to an earlier Run of the same session; a file that appears later from its start.
 */
export class NestedOutput {
  private readonly files = new Map<string, { lines: JsonlReader; read: Reader }>();
  private seen = false;
  constructor(readonly folder: string, private readonly nested: Nested) {}

  read(second: number, onEvent: (event: ModelOutputEvent) => void): void {
    let names: string[] = [];
    // The folder appears with the first subagent.
    try { names = readdirSync(this.folder).filter(name => name.endsWith('.jsonl')); } catch { /* not yet */ }
    const existing = !this.seen;
    this.seen = true;
    for (const name of names) {
      let fd: number;
      try { fd = openSync(join(this.folder, name), constants.O_RDONLY | constants.O_NOFOLLOW); } catch { continue; }
      try {
        const stat = fstatSync(fd);
        if (!stat.isFile()) continue;
        let file = this.files.get(name);
        if (!file) this.files.set(name, file = { lines: new JsonlReader(undefined, MAX_LINE, undefined, existing ? stat.size : 0), read: this.nested.reader() });
        const { read } = file;
        file.lines.readFd(fd, value => { const event = read(value, second); if (event) onEvent(event); }, READ_BYTES);
      } finally { closeSync(fd); }
    }
  }
}
