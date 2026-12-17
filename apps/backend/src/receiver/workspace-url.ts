import { probeLocalConnection } from '@alpacawork/contract/connection';

/** Report only the URL published by this workspace's currently running serve. */
export function workspaceUrl(root: string) {
  return probeLocalConnection(root);
}
