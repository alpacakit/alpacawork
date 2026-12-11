/** Owns the default Codex storage boundary. Explicit CODEX_HOME belongs to the caller. */
import { createHash, randomUUID } from 'node:crypto';
import { closeSync, existsSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, readlinkSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { hasCode, platform } from '@alpacawork/core';

export type CodexHome = { source: string; target: string };
const guidance = 'Set CODEX_HOME to an independently configured dedicated Codex home to use other authentication or storage settings.';
const stateEntry = (name: string) => /^(?:sessions|archived_sessions|history\.jsonl|session_index\.jsonl|shell_snapshots|log|cache|memories|\.tmp|app-server-.*)$/.test(name)
  || /\.sqlite(?:-|$)/.test(name);
const DIRECTORY_INPUTS = new Set(['skills', 'rules', 'agents', 'plugins']);
const PRIVATE_INPUTS = new Set(['auth.json', '.env']);
const MANIFEST_NAME = '.alpacawork-managed.json';

type ManagedManifest = { version: 1; files: Record<string, { sha256: string }> };

const sha256 = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');

function writeAtomicFile(path: string, bytes: Buffer | string, restrict: boolean): void {
  const temporary = `${path}.${randomUUID()}.tmp`;
  try {
    const fd = openSync(temporary, 'wx', 0o600);
    try {
      writeFileSync(fd, bytes);
      platform.files.syncFile(fd);
    } finally {
      closeSync(fd);
    }
    if (restrict) platform.user.restrictPrivate(temporary);
    platform.files.replace(temporary, path);
    platform.files.syncDirectory(dirname(path));
  } finally {
    rmSync(temporary, { force: true });
  }
}

function readManifest(target: string): ManagedManifest {
  const path = join(target, MANIFEST_NAME);
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (!stat) return { version: 1, files: {} };
  if (!stat.isFile()) throw new Error(`Dedicated Codex metadata must be a regular file. ${guidance}`);
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8')) as Partial<ManagedManifest>;
    if (parsed.version === 1 && parsed.files && typeof parsed.files === 'object') {
      const files: Record<string, { sha256: string }> = {};
      for (const [name, entry] of Object.entries(parsed.files)) {
        if (entry && typeof entry.sha256 === 'string') files[name] = { sha256: entry.sha256 };
      }
      return { version: 1, files };
    }
  } catch { /* fall through */ }
  throw new Error(`Dedicated Codex metadata is unreadable. ${guidance}`);
}

function writeManifest(target: string, manifest: ManagedManifest): void {
  writeAtomicFile(join(target, MANIFEST_NAME), JSON.stringify(manifest), false);
}

function linkMatches(target: string, source: string): boolean {
  const stat = lstatSync(target, { throwIfNoEntry: false });
  return !!stat?.isSymbolicLink() && platform.paths.same(resolve(dirname(target), readlinkSync(target)), source);
}

export function defaultCodexHome(env: NodeJS.ProcessEnv = process.env, home = platform.user.home(env)): CodexHome | null {
  if (env.CODEX_HOME !== undefined) {
    if (!env.CODEX_HOME.trim()) throw new Error('CODEX_HOME must not be empty');
    return null;
  }
  const source = join(home, '.codex'), target = join(home, '.codex-alpacawork');
  if (!existsSync(join(source, 'auth.json'))) throw new Error(`Default Codex isolation requires ~/.codex/auth.json. ${guidance}`);
  return { source, target };
}

function inputPaths(config: any): string[] {
  const paths: string[] = [];
  const collect = (value: any) => {
    for (const key of ['model_instructions_file', 'experimental_compact_prompt_file', 'model_catalog_json']) {
      if (typeof value?.[key] === 'string') paths.push(value[key]);
    }
    for (const agent of Object.values(value?.agents ?? {}) as any[]) {
      if (typeof agent?.config_file === 'string') paths.push(agent.config_file);
    }
    for (const skill of value?.skills?.config ?? []) {
      if (typeof skill?.path === 'string') paths.push(skill.path);
    }
  };
  collect(config);
  for (const profile of Object.values(config?.profiles ?? {})) collect(profile);
  return paths;
}

export function prepareCodexHome(home: CodexHome, config: any): void {
  const store = config.cli_auth_credentials_store;
  if (store != null && store !== 'file') throw new Error(`Automatic Codex isolation supports file authentication only. ${guidance}`);
  const targetStat = lstatSync(home.target, { throwIfNoEntry: false });
  if (targetStat && (!targetStat.isDirectory() || targetStat.isSymbolicLink())) {
    throw new Error(`Dedicated Codex home must be a directory, not a link. ${guidance}`);
  }
  mkdirSync(home.target, { recursive: true, mode: 0o700 });
  // Never reuse a directory whose session/state entries link back into another home.
  for (const name of readdirSync(home.target)) {
    if (stateEntry(name) && lstatSync(join(home.target, name)).isSymbolicLink()) {
      throw new Error(`Dedicated Codex state must not be a symbolic link. ${guidance}`);
    }
  }
  const inputs = new Set(['auth.json', 'config.toml', '.env', 'AGENTS.md', 'AGENTS.override.md', 'skills', 'rules', 'agents', 'plugins', 'hooks.json']);
  for (const path of inputPaths(config)) {
    const absolute = platform.paths.isAbsolute(path) ? path : resolve(home.source, path);
    if (!platform.paths.contains(home.source, absolute) || platform.paths.same(home.source, absolute)) continue;
    const local = relative(home.source, absolute);
    const root = local.split(sep)[0]!;
    if (stateEntry(root)) throw new Error(`Codex configuration references session/state storage as an input. ${guidance}`);
    inputs.add(root);
  }
  for (const name of readdirSync(home.source)) if (name.endsWith('.config.toml')) inputs.add(name);

  let manifest: ManagedManifest | null = null;
  let manifestDirty = false;
  const loadManifest = () => manifest ??= readManifest(home.target);

  for (const name of inputs) {
    const source = join(home.source, name), target = join(home.target, name);
    const sourceStat = lstatSync(source, { throwIfNoEntry: false });
    const isDirectory = sourceStat ? sourceStat.isDirectory() : DIRECTORY_INPUTS.has(name);

    if (isDirectory) {
      // Directories use symlinks on POSIX and junctions on Windows.
      try { platform.files.linkDirectory(source, target); }
      catch (error) {
        if (!hasCode(error, 'EEXIST') || !linkMatches(target, source)) {
          throw new Error(`Dedicated Codex input conflicts with the shared configuration. ${guidance}`, { cause: error });
        }
      }
      continue;
    }

    // Prefer file symlinks where the platform supports them without elevation (POSIX).
    let linked = false;
    try {
      linked = platform.files.linkFile(source, target);
    } catch (error) {
      if (hasCode(error, 'EEXIST') && linkMatches(target, source)) {
        linked = true;
      } else {
        throw new Error(`Dedicated Codex input conflicts with the shared configuration. ${guidance}`, { cause: error });
      }
    }
    if (linked) continue;

    // Platform cannot link files without elevation (Windows): manage copies with conflict checks and auth write-back.
    const existing = lstatSync(target, { throwIfNoEntry: false });
    if (existing?.isSymbolicLink()) {
      if (linkMatches(target, source)) continue;
      throw new Error(`Dedicated Codex input conflicts with the shared configuration. ${guidance}`);
    }
    const state = loadManifest();
    const managed = state.files[name];
    if (!sourceStat) {
      if (existing && managed && existing.isFile()) {
        unlinkSync(target);
        delete state.files[name];
        manifestDirty = true;
      }
      continue;
    }
    if (!sourceStat.isFile()) continue;
    if (existing && (!managed || !existing.isFile())) {
      throw new Error(`Dedicated Codex input conflicts with the shared configuration. ${guidance}`);
    }

    const sourceBytes = readFileSync(source), sourceDigest = sha256(sourceBytes);
    const restrict = PRIVATE_INPUTS.has(name);
    if (name === 'auth.json' && existing && managed) {
      const targetBytes = readFileSync(target), targetDigest = sha256(targetBytes);
      if (sourceDigest === managed.sha256 && targetDigest !== managed.sha256) {
        // Prior run refreshed auth.json in the isolated home before exiting; propagate back to shared source.
        writeAtomicFile(source, targetBytes, true);
        state.files[name] = { sha256: targetDigest };
        manifestDirty = true;
        continue;
      }
      if (sourceDigest === targetDigest) {
        if (managed.sha256 !== sourceDigest) { state.files[name] = { sha256: sourceDigest }; manifestDirty = true; }
        continue;
      }
    }
    if (!existing || !managed || managed.sha256 !== sourceDigest || sha256(readFileSync(target)) !== sourceDigest) {
      writeAtomicFile(target, sourceBytes, restrict);
    }
    if (managed?.sha256 !== sourceDigest) {
      state.files[name] = { sha256: sourceDigest };
      manifestDirty = true;
    }
  }
  if (manifestDirty && manifest) writeManifest(home.target, manifest);
}

/**
 * When auth.json is a managed copy (Windows), write a token refresh made by the isolated Codex back to ~/.codex/auth.json
 * unless ~/.codex/auth.json changed externally (e.g. a fresh login in another session). No-op when auth.json is a symlink.
 */
export function syncCodexAuth(home: CodexHome): void {
  const target = join(home.target, 'auth.json'), source = join(home.source, 'auth.json');
  const targetStat = lstatSync(target, { throwIfNoEntry: false });
  if (!targetStat || targetStat.isSymbolicLink() || !targetStat.isFile()) return;
  const manifest = readManifest(home.target);
  const managed = manifest.files['auth.json'];
  if (!managed) return;
  const targetBytes = readFileSync(target), targetDigest = sha256(targetBytes);
  if (targetDigest === managed.sha256) return;
  const sourceStat = lstatSync(source, { throwIfNoEntry: false });
  if (!sourceStat || !sourceStat.isFile()) return;
  const sourceDigest = sha256(readFileSync(source));
  if (sourceDigest !== managed.sha256) return;
  writeAtomicFile(source, targetBytes, true);
  manifest.files['auth.json'] = { sha256: targetDigest };
  writeManifest(home.target, manifest);
}

/** Preserve the requested pre-isolation conversation in place; never move or copy its rollout. */
export function originalCodexThread(home: CodexHome, id: string): string | null {
  if (!/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(id)) return null;
  const sessions = join(home.source, 'sessions');
  if (!existsSync(sessions)) return null;
  const suffix = `-${id}.jsonl`;
  const matches = readdirSync(sessions, { recursive: true }).map(String)
    .filter(path => path.endsWith(suffix) || path.endsWith(`${suffix}.zst`));
  if (matches.length > 1) throw new Error('Multiple original Codex rollouts match the requested thread; select its CODEX_HOME explicitly');
  return matches.length ? join(sessions, matches[0]!) : null;
}
