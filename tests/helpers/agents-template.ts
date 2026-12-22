import { stringify } from 'yaml';

/** config.yaml with the built-in agents and nothing else set. */
export const AGENTS_TEMPLATE = stringify({ agents: { claude: {}, codex: {} } });
