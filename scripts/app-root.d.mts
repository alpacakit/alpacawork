export function appRoot(moduleUrl: string | URL): string;
export const WINDOWS_RUN_ENTRY: 'windows-run';
export function backendEntryPath(root: string, name: string): string;
export function externalGroupEntry(moduleUrl: string | URL): { kind: 'external'; bootstrap: string };
