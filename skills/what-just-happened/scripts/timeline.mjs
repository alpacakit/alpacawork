// Prints an `alpacawork host measurements` answer as one line per screen sample. Columns: references/performance.md
import { readFileSync } from 'node:fs';

const { from, to, minutes, screen } = JSON.parse(readFileSync(process.argv[2], 'utf8'));
const whole = value => value === null || value === undefined ? '-' : String(Math.round(value));
const machine = new Map((minutes ?? []).map(row => [row.at.slice(0, 16), row]));
const pc = at => {
  const row = machine.get(at.slice(0, 16));
  return row ? [`${whole(row.cpuAverage)}/${whole(row.cpuMax)}`, whole(row.memoryFreeMin)] : ['-', '-'];
};

console.log(`${from} to ${to}. Screen performance: sampling ${screen.sampling}, ${screen.samples.length} samples, oldest kept ${screen.oldestAt ?? 'none'}, ${screen.unreadableLines} unreadable lines. PC: ${minutes ? `${minutes.length} minutes` : 'no record'}.`);
// The times come in the workspace's time zone, with its offset.
const time = `time(${from.endsWith('Z') ? 'UTC' : from.slice(-6)})`;
// An operation's time counts from the start of its sample, which ends at `at`.
const second = (at, ms) => new Date(Date.parse(at) + ms).toISOString().slice(17, 21);
const rows = screen.samples.map(({ at, tab, metrics, details, context, supported }) => {
  const api = details.resources?.api;
  return [at.slice(11, 19), tab.slice(-4), whole(details.dom.viewportWidth), context.atSample.join('+'),
    context.events.map(event => `${event.kind.replace('intent-', '')}@${second(at, event.atMs - metrics.visibleMs)}`).join(',') || '-',
    metrics.frames ? whole(metrics.fps) : '-', metrics.frames ? whole(metrics.maxFrameMs) : '-',
    supported.longtask ? `${metrics.longTasks}/${whole(metrics.maxLongTaskMs)}` : '-',
    details.input ? whole(details.input.maxDurationMs) : '-',
    api?.ttfbCount ? `${api.count}/${whole(api.ttfbMs / api.ttfbCount)}/${api.serverMs === undefined ? '-' : whole(api.serverMs / api.ttfbCount)}/${whole(api.maxDurationMs)}` : '-',
    whole(metrics.domElements), ...pc(at)];
});
// Without samples, the PC's own minutes are what is left to read.
const table = rows.length ? [[time, 'page', 'width', 'screen', 'did', 'fps', 'worst', 'long', 'input', 'api', 'dom', 'cpu', 'free'], ...rows]
  : [[time, 'cpu', 'free'], ...(minutes ?? []).map(row => [row.at.slice(11, 16), ...pc(row.at)])];
const widths = table[0].map((_, column) => Math.max(...table.map(row => row[column].length)));
for (const row of table) console.log(row.map((cell, column) => cell.padEnd(widths[column])).join('  ').trimEnd());
