/** CLI entries for `alpacawork migrate plan|copy|verify|switch|open|back|remove-old`. */
import { codecs, defineEntry, defineEntryEndpoint, defineEntryNode, defineParameter, optional } from '@alpacakit/channels';
import { bindCliOptions, CLI_EXIT_CODE, defaultPolicy, withCliOutput, type CliPolicy } from '@alpacawork/cli-kit';
import type { Context } from '../entries.js';
import { runMigrateBack, type MigrateBackResult } from './back.js';
import { runMigrateCopy, type MigrateCopyResult } from './copy.js';
import { runMigrateOpen, type MigrateOpenResult } from './open.js';
import { formatMigratePlan, runMigratePlan, type MigratePlan } from './plan.js';
import { runMigrateRemoveOld, type MigrateRemoveOldResult } from './remove-old.js';
import { formatBytes } from './resolve.js';
import { runMigrateSwitch, type MigrateSwitchResult } from './switch.js';
import { runMigrateVerify, type MigrateVerifyResult } from './verify.js';

const say = (line: string) => { process.stderr.write(`${line}\n`); };

const planEntry = defineEntry({
  name: 'plan',
  parameters: [],
  project: () => ({}),
});
const planEndpoint = withCliOutput(defineEntryEndpoint(planEntry, {
  channels: [bindCliOptions(planEntry.parameters)],
  handler: (_input: unknown, context: Context) =>
    runMigratePlan({ workspace: context.root, cwd: context.cli?.cwd, env: context.cli?.env }),
}), value => formatMigratePlan(value as MigratePlan));

const copyEntry = defineEntry({
  name: 'copy',
  parameters: [],
  project: () => ({}),
});
const copyEndpoint = withCliOutput(defineEntryEndpoint(copyEntry, {
  channels: [bindCliOptions(copyEntry.parameters)],
  handler: (_input: unknown, context: Context) =>
    runMigrateCopy({ workspace: context.root, cwd: context.cli?.cwd, env: context.cli?.env, say }),
}), value => {
  const r = value as MigrateCopyResult;
  return [
    `Copied workspace to: ${r.nextWorkspace}`,
    `Manifest:            ${r.manifestPath}`,
    `Transform:           ${r.manifest.transformId}`,
    `Target release:      ${r.targetRelease ?? 'none'}`,
    'Next step: run `alpacawork migrate verify`.',
  ].join('\n');
});

const verifyEntry = defineEntry({
  name: 'verify',
  parameters: [],
  project: () => ({}),
});
const verifyEndpoint = withCliOutput(defineEntryEndpoint(verifyEntry, {
  channels: [bindCliOptions(verifyEntry.parameters)],
  handler: (_input: unknown, context: Context) =>
    runMigrateVerify({ workspace: context.root, cwd: context.cli?.cwd, env: context.cli?.env }),
}), value => {
  const r = value as MigrateVerifyResult;
  const lines = [
    `Migration verify: ${r.ok ? 'PASS' : 'FAIL'}`,
    `Report: ${r.reportPath}`,
    ...r.checks.map(c => `  [${c.ok ? 'OK' : 'FAIL'}] ${c.name}: ${c.detail}`),
  ];
  if (!r.ok) lines.push('', 'Failures:', ...r.failures.map(f => `  - ${f}`));
  return lines.join('\n');
});

const verifyPolicy: CliPolicy = {
  ...defaultPolicy,
  exitCode: value => (value as MigrateVerifyResult).ok ? CLI_EXIT_CODE.success : CLI_EXIT_CODE.failure,
};

const switchEntry = defineEntry({
  name: 'switch',
  parameters: [
    defineParameter({ name: 'confirm', description: 'Confirmation digest returned by a non-TTY preview', codec: codecs.string(), requirement: optional() }),
    defineParameter({ name: 'yes', description: 'Skip interactive terminal prompt', codec: codecs.boolean(), requirement: optional() }),
    defineParameter({ name: 'resume', description: 'Resume an interrupted migrate switch from its saved phase', codec: codecs.boolean(), requirement: optional() }),
    defineParameter({ name: 'rollback', description: 'Roll back an interrupted migrate switch to 0.1.x', codec: codecs.boolean(), requirement: optional() }),
    defineParameter({ name: 'wait-timeout-sec', description: 'Maximum seconds to wait for unfinished Runs (default 300)', codec: codecs.string(), requirement: optional() }),
  ],
  project: ({ values }) => ({
    confirm: values.confirm as string | undefined,
    yes: values.yes as boolean | undefined,
    resume: values.resume as boolean | undefined,
    rollback: values.rollback as boolean | undefined,
    waitTimeoutSec: values['wait-timeout-sec'] === undefined ? undefined : Number(values['wait-timeout-sec']),
  }),
});
const switchEndpoint = withCliOutput(defineEntryEndpoint(switchEntry, {
  channels: [bindCliOptions(switchEntry.parameters)],
  handler: (input: { confirm?: string; yes?: boolean; resume?: boolean; rollback?: boolean; waitTimeoutSec?: number }, context: Context) =>
    runMigrateSwitch({
      workspace: context.root,
      cwd: context.cli?.cwd,
      env: context.cli?.env,
      confirm: input.confirm,
      yes: input.yes,
      resume: input.resume,
      rollback: input.rollback,
      waitTimeoutMs: input.waitTimeoutSec ? input.waitTimeoutSec * 1000 : undefined,
      say,
    }),
}), value => {
  const r = value as MigrateSwitchResult;
  if ('switched' in r && r.switched) {
    return [
      `Switched workspace into verification mode: ${r.workspace}`,
      `Old 0.1.x backup kept at:                  ${r.oldWorkspace}`,
      'Next: verify in the UI, then click "Start using" (or run `npx alpacawork@0.2.0 migrate open`) or revert with `npx alpacawork@0.2.0 migrate back`.',
    ].join('\n');
  }
  if ('rolledBack' in r && r.rolledBack) {
    return r.restartNotice
      ? `Rolled back to 0.1.x workspace: ${r.workspace}\n${r.restartNotice}`
      : `Rolled back to 0.1.x workspace: ${r.workspace}`;
  }
  if ('reason' in r && r.reason === 'confirmation_required') {
    return [
      'Confirmation required to switch workspace into 0.2.0 verification mode.',
      `Re-run with: --confirm ${r.confirm}`,
    ].join('\n');
  }
  return `Migration switch cancelled (${'reason' in r ? r.reason : 'stopped'}).`;
});

const switchPolicy: CliPolicy = {
  ...defaultPolicy,
  exitCode: value => {
    const r = value as MigrateSwitchResult;
    if ('switched' in r && r.switched) return CLI_EXIT_CODE.success;
    if ('rolledBack' in r && r.rolledBack) return CLI_EXIT_CODE.success;
    if ('reason' in r && r.reason === 'confirmation_required') return CLI_EXIT_CODE.success;
    return CLI_EXIT_CODE.failure;
  },
};

const openEntry = defineEntry({
  name: 'open',
  parameters: [],
  project: () => ({}),
});
const openEndpoint = withCliOutput(defineEntryEndpoint(openEntry, {
  channels: [bindCliOptions(openEntry.parameters)],
  handler: (_input: unknown, context: Context) =>
    runMigrateOpen({ workspace: context.root, cwd: context.cli?.cwd, env: context.cli?.env }),
}), value => {
  const r = value as MigrateOpenResult;
  const lines = [`Verification mode ended (${r.mode}). Workspace ${r.workspace} is now open for normal 0.2.0 operation.`];
  if (r.placedPriorDocs.length > 0) {
    lines.push(`Placed ${r.placedPriorDocs.length} prior-value document(s):`);
    for (const rel of r.placedPriorDocs) lines.push(`  - ${rel}`);
  }
  return lines.join('\n');
});

const backEntry = defineEntry({
  name: 'back',
  parameters: [],
  project: () => ({}),
});
const backEndpoint = withCliOutput(defineEntryEndpoint(backEntry, {
  channels: [bindCliOptions(backEntry.parameters)],
  handler: (_input: unknown, context: Context) =>
    runMigrateBack({ workspace: context.root, cwd: context.cli?.cwd, env: context.cli?.env, say }),
}), value => {
  const r = value as MigrateBackResult;
  return r.restartNotice
    ? `Reverted workspace to 0.1.x: ${r.workspace}\n${r.restartNotice}`
    : `Reverted workspace to 0.1.x: ${r.workspace}`;
});

const removeOldEntry = defineEntry({
  name: 'remove-old',
  parameters: [
    defineParameter({ name: 'confirm', description: 'Confirmation digest returned by a non-TTY preview', codec: codecs.string(), requirement: optional() }),
    defineParameter({ name: 'yes', description: 'Skip interactive terminal prompt', codec: codecs.boolean(), requirement: optional() }),
  ],
  project: ({ values }) => ({
    confirm: values.confirm as string | undefined,
    yes: values.yes as boolean | undefined,
  }),
});
const removeOldEndpoint = withCliOutput(defineEntryEndpoint(removeOldEntry, {
  channels: [bindCliOptions(removeOldEntry.parameters)],
  handler: (input: { confirm?: string; yes?: boolean }, context: Context) =>
    runMigrateRemoveOld({
      workspace: context.root,
      cwd: context.cli?.cwd,
      env: context.cli?.env,
      confirm: input.confirm,
      yes: input.yes,
    }),
}), value => {
  const r = value as MigrateRemoveOldResult;
  if (r.removed) {
    const lines = [
      `Removed ${r.items.length} old migration item(s), freed ${formatBytes(r.freedBytes)}.`,
      ...r.items.map(i => `  - ${i.kind}: ${i.path} (${formatBytes(i.bytes)})`),
    ];
    if (r.kept.length > 0) lines.push('Kept:', ...r.kept.map(path => `  - ${path}`));
    return lines.join('\n');
  }
  if (r.reason === 'confirmation_required') {
    const lines = [
      `Confirmation required to delete old 0.1.x backup (${formatBytes(r.plan?.totalBytes ?? 0)}).`,
      `Re-run with: --confirm ${r.confirm}`,
    ];
    if (r.plan?.kept.length) lines.push('Kept:', ...r.plan.kept.map(path => `  - ${path}`));
    return lines.join('\n');
  }
  return `Removal cancelled (${r.reason}).`;
});

const removeOldPolicy: CliPolicy = {
  ...defaultPolicy,
  exitCode: value => {
    const r = value as MigrateRemoveOldResult;
    if (r.removed || r.reason === 'confirmation_required') return CLI_EXIT_CODE.success;
    return CLI_EXIT_CODE.failure;
  },
};

export const migrateNode = defineEntryNode({
  name: 'migrate',
  description: 'Migrate a 0.1.15 workspace to 0.2.0 side-by-side with read-only verification mode',
  children: [
    defineEntryNode({ name: 'plan', description: 'Inspect 0.1.15 workspace readiness, sizes, Runs, collisions, and legacy field usage', endpoints: [planEndpoint] }),
    defineEntryNode({ name: 'copy', description: 'Copy the 0.1.15 SQLite database into <workspace>.next-0.2.0 without modifying the live workspace', endpoints: [copyEndpoint] }),
    defineEntryNode({ name: 'verify', description: 'Verify the copied 0.2.0 database and write migration-report.md', endpoints: [verifyEndpoint] }),
    defineEntryNode({ name: 'switch', description: 'Quiesce 0.1.x, capture final delta, swap into read-only verification mode', endpoints: [switchEndpoint] }),
    defineEntryNode({ name: 'open', description: 'End verification mode and begin normal writable 0.2.0 operation', endpoints: [openEndpoint] }),
    defineEntryNode({ name: 'back', description: 'Revert to 0.1.x while still in verification mode (before open)', endpoints: [backEndpoint] }),
    defineEntryNode({ name: 'remove-old', description: 'Delete the old 0.1.x backup after open has completed', endpoints: [removeOldEndpoint] }),
  ],
});

export const migratePolicies = [
  [verifyEndpoint.handler, verifyPolicy],
  [switchEndpoint.handler, switchPolicy],
  [removeOldEndpoint.handler, removeOldPolicy],
] as const;
