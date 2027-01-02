import { join } from 'node:path';

/**
 * Everything alpacawork keeps for one user, apart from the data folder and the skills, sits in one folder at the same
 * place on every OS. HOME alone decides where: nothing else may move a part of it.
 */
export function productFoldersIn(home: string) {
  const root = join(home, '.alpacawork');
  return {
    root,
    /** Settings of this PC: the installation record, the client's server, the environment file, service files. */
    config: join(root, 'config'),
    /** What is neither a setting nor data: telemetry marks, write pins and the setup log. */
    state: join(root, 'state'),
    /** The default place for installed versions; the installation record names the one in use. */
    releases: join(root, 'releases'),
    /** The desktop app's own settings, log and browser data. */
    desktop: join(root, 'desktop'),
    /** Node.js and the alpacawork package the desktop app installs the server with. */
    desktopNode: join(root, 'desktop-node'),
  };
}

/** What the desktop app is called where a folder is named after it: by macOS, and by the updater on every OS. */
export const DESKTOP_APP_ID = 'com.alpacakit.alpacawork';
export const DESKTOP_UPDATER_FOLDER = '@alpacaworkdesktop-updater';
