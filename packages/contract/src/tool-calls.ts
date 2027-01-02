/** What a tool call does, read from the names each agent gives its own tools and their arguments. */
import type { RunStepKind } from './work-contract.js';

const TOOL_NAMES: Readonly<Record<Exclude<RunStepKind, 'tool'>, readonly string[]>> = {
  command: ['bash', 'powershell', 'shell', 'exec_command', 'command_execution', 'run_command', 'run_terminal_command', 'run_terminal_cmd'],
  file: ['read', 'read_file', 'readfile', 'view', 'view_file', 'image_view'],
  search: ['grep', 'glob', 'find', 'ls', 'grep_search', 'list_files', 'list_dir'],
  edit: ['edit', 'write', 'multiedit', 'notebookedit', 'create', 'patch', 'apply_patch', 'edit_file', 'write_file', 'file_change',
    'search_replace', 'hashline_edit', 'write_to_file', 'replace_file_content', 'multi_replace_file_content'],
  web: ['websearch', 'webfetch', 'web_search', 'web_fetch', 'x_search'],
};
const KINDS = new Map(Object.entries(TOOL_NAMES).flatMap(([kind, names]) => names.map(name => [name, kind as RunStepKind] as const)));
/** A tool under another name has no kind of its own here. */
export const toolKind = (name: string): RunStepKind | undefined => KINDS.get(name.toLowerCase());

/** The arguments that hold a command, its folder and a file's path, whichever agent named them. */
export const COMMAND_FIELDS = ['command', 'cmd', 'CommandLine'] as const;
const FOLDER_FIELDS = ['cwd', 'Cwd', 'workdir'] as const;
export const PATH_FIELDS = ['file_path', 'path', 'Path', 'AbsolutePath', 'TargetFile', 'target_file', 'notebook_path'] as const;
const PATCH_FIELDS = ['patchText', 'patch', 'input'] as const;

const argument = (input: unknown, fields: readonly string[]): unknown => {
  if (input === null || typeof input !== 'object') return;
  const given = input as Record<string, unknown>;
  return fields.map(field => given[field]).find(value => value !== undefined && value !== null);
};
export const callCommand = (input: unknown): unknown => argument(input, COMMAND_FIELDS);
export const callFolder = (input: unknown): unknown => argument(input, FOLDER_FIELDS);
export const callPath = (input: unknown): unknown => argument(input, PATH_FIELDS);

/** The files an edit leaves written: the one it names, or those its patch adds, updates or moves a file to. */
export function callWrites(input: unknown): string[] {
  const path = callPath(input);
  if (typeof path === 'string') return [path];
  const patch = typeof input === 'string' ? input : argument(input, PATCH_FIELDS);
  if (typeof patch !== 'string') return [];
  const written: string[] = [];
  for (const [, action, file] of patch.matchAll(/^\*\*\* (Add File|Update File|Move to): (.+?)\r?$/gm)) {
    // A move follows the update it belongs to: the file is then only at its new path.
    if (action === 'Move to') written.pop();
    written.push(file!);
  }
  return written;
}
