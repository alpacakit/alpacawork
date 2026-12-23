/**
 * Medians per width and operation of ui-survey.ts results (rounds folded together), as one Markdown table per file.
 *
 *   node e2e/perf/ui-survey-summary.ts /abs/out.json [/abs/other.json ...]
 */
import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import type { MotionRun } from './motion-probe.ts';

type Run = MotionRun & { loaf?: { totalMs: number }; commits: number; css?: Record<string, number>;
  restyled?: number; reads?: { count: number; same: number };
  cdp: { layouts: number; layoutMs: number; styleMs: number; taskMs: number } };
const median = (values: (number | undefined)[]) => {
  const sorted = values.filter((value): value is number => Number.isFinite(value)).sort((a, b) => a - b), at = sorted.length >> 1;
  if (!sorted.length) return '—';
  return String(Math.round(sorted.length % 2 ? sorted[at]! : (sorted[at - 1]! + sorted[at]!) / 2));
};
for (const file of process.argv.slice(2)) {
  const data = JSON.parse(readFileSync(file, 'utf8')) as { throttle: number; results: Run[]; errors?: string[] };
  const groups = new Map<string, Run[]>();
  for (const run of data.results) {
    const key = `${run.width} ${run.name.replace(/-\d+$/, '')}`;
    groups.set(key, [...groups.get(key) ?? [], run]);
  }
  console.log(`\n### ${basename(file)} (CPU ${data.throttle}x)\n`);
  console.log('| width | operation | n | valid | missed frames | max gap ms | LoAF ms | commits | layouts | layout ms | style ms | task ms | restyled | API reads | same answer | animated (WAAPI, CSS) |');
  console.log('|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|');
  for (const [key, runs] of groups) {
    const [width, name] = key.split(' ');
    const animated = new Set(runs.flatMap(run => [...run.animations.map(each => `${each.target.split(',')[0]}:${each.props.join('+')}`), ...Object.keys(run.css ?? {})]));
    console.log(`| ${width} | ${name} | ${runs.length} | ${runs.filter(run => run.valid).length} | ${median(runs.map(run => run.frames.missed))} | ${median(runs.map(run => run.frames.max))} | `
      + `${median(runs.map(run => run.loaf?.totalMs))} | ${median(runs.map(run => run.commits))} | ${median(runs.map(run => run.cdp.layouts))} | ${median(runs.map(run => run.cdp.layoutMs))} | `
      + `${median(runs.map(run => run.cdp.styleMs))} | ${median(runs.map(run => run.cdp.taskMs))} | `
      + `${median(runs.map(run => run.restyled))} | ${median(runs.map(run => run.reads?.count))} | ${median(runs.map(run => run.reads?.same))} | ${[...animated].sort().join(' ')} |`);
  }
  if (data.errors?.length) console.log(`\nErrors:\n${data.errors.map(each => `- ${each}`).join('\n')}`);
}
