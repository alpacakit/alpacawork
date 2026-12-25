/**
 * The screen performance samples a diagnostic release records (diagnostics/writer.ts) and any release reads back:
 * after a switch to an ordinary release, what was recorded before it is still there.
 */
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { HostMeasurements } from '@alpacawork/contract';

export const screenSamplesDirectory = (root: string) => join(root, '.alpacawork/diagnostics/performance');
/** The file being written, and the full one it replaced. */
export const screenSampleFiles = (directory: string) => ({ current: join(directory, 'current.jsonl'), previous: join(directory, 'previous.jsonl') });

type Sample = HostMeasurements['screen']['samples'][number];

async function readSamples(path: string) {
  const text = await readFile(path, 'utf8').catch((error: NodeJS.ErrnoException) => { if (error.code === 'ENOENT') return ''; throw error; });
  const samples: Sample[] = [];
  let unreadableLines = 0;
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    // A line cut off by a full disk or a crash loses only itself.
    try {
      const sample = JSON.parse(line) as Sample;
      if (Number.isNaN(Date.parse(sample.at))) unreadableLines++; else samples.push(sample);
    } catch { unreadableLines++; }
  }
  return { samples, unreadableLines };
}

/** Samples of [from, to] (milliseconds), oldest first, and the oldest one still kept. */
export async function readScreenSamples(root: string, from: number, to: number): Promise<Omit<HostMeasurements['screen'], 'sampling'>> {
  const files = screenSampleFiles(screenSamplesDirectory(root));
  // A full file moves from current to previous. Read in this order, the move repeats samples and loses none that are kept.
  const current = await readSamples(files.current), previous = await readSamples(files.previous);
  const first = current.samples[0]?.at;
  const all = [...first === undefined ? previous.samples : previous.samples.filter(sample => sample.at < first), ...current.samples];
  return { oldestAt: all[0]?.at ?? null, unreadableLines: current.unreadableLines + previous.unreadableLines,
    samples: all.filter(({ at }) => { const time = Date.parse(at); return time >= from && time <= to; }) };
}
