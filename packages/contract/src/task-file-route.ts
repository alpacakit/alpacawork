export const taskFilePath = '/api/tasks/:task/file';
export const attachmentsPath = '/api/tasks/:task/attachments';
/** A Task file's URL, the same for every reader (CLI, screen, an agent's start text); no path names the Task's folder. */
export const taskFileRoute = (task: string, path = '') =>
  `${taskFilePath.replace(':task', encodeURIComponent(task))}?path=${encodeURIComponent(path)}`;
/** The reverse of `taskFileRoute`: the Task and path a URL of that route names; null for any other URL, or one with no path. */
export function parseTaskFileRoute(url: Pick<URL, 'pathname' | 'searchParams'>): { task: string; path: string } | null {
  const route = /^\/api\/tasks\/([^/]+)\/file$/.exec(url.pathname);
  const path = url.searchParams.get('path');
  if (!route || !path) return null;
  try { return { task: decodeURIComponent(route[1]!), path }; } catch { return { task: route[1]!, path }; }
}

/**
 * The keys, pressed with ⌘ or Ctrl, that an HTML file's page hands to the screen around it: those that close,
 * move and choose tabs, open the conversation, go back and go forward, with `shift+` before one pressed with Shift. The page sends only these, and the screen takes only these from it, since the file can post anything.
 */
export const PAGE_HANDED_KEYS: readonly string[] = ['w', '[', ']', 'j', 'shift+j', 'd', 'shift+d', 'shift+[', 'shift+{', 'shift+]', 'shift+}'];
