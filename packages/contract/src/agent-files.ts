/** The files of a person and of a project that steer an agent, by the agent that reads them. */
import type { BuiltinAdapterId } from './agent-adapters.js';

/** `skills` are folders of skills; `instructions` are files read at every start. */
type SteeringFiles = Readonly<Record<'skills' | 'instructions', readonly string[]>>;
/** The skills folder most agents share. */
export const SHARED_SKILLS = '.agents/skills';

/**
 * `personal` is relative to HOME, `project` to a project's code location. Only the personal skills are read agent by
 * agent, so they name every folder the agent reads. The rest is read as one list of all agents (below), and an agent
 * that also reads another's file need not repeat it (Grok and pi also read `CLAUDE.md`).
 */
export const AGENT_FILES: Readonly<Record<BuiltinAdapterId, Readonly<Record<'personal' | 'project', SteeringFiles>>>> = {
  claude: {
    personal: { skills: ['.claude/skills'], instructions: ['.claude/CLAUDE.md'] }, // https://code.claude.com/docs/en/skills
    project: { skills: ['.claude/skills'], instructions: ['CLAUDE.md', 'CLAUDE.local.md', '.claude/CLAUDE.md'] },
  },
  codex: {
    personal: { skills: [SHARED_SKILLS, '.codex/skills'], instructions: ['.codex/AGENTS.md'] },
    project: { skills: [SHARED_SKILLS], instructions: ['AGENTS.md'] },
  },
  agy: { // https://antigravity.google/docs/customization-discovery?tab=cli
    personal: { skills: [SHARED_SKILLS, '.gemini/config/skills', '.gemini/antigravity-cli/skills', '.gemini/skills'],
      instructions: ['.gemini/GEMINI.md', '.gemini/AGENTS.md'] },
    project: { skills: [SHARED_SKILLS, '.agent/skills'], instructions: ['AGENTS.md', 'GEMINI.md'] },
  },
  grok: {
    personal: { skills: [SHARED_SKILLS, '.grok/skills', '.claude/skills'], instructions: ['.grok/AGENTS.md'] },
    project: { skills: [SHARED_SKILLS, '.grok/skills', '.claude/skills'], instructions: ['AGENTS.md'] },
  },
  copilot: {
    personal: { skills: [SHARED_SKILLS, '.copilot/skills'], instructions: ['.copilot/copilot-instructions.md'] },
    project: { skills: [SHARED_SKILLS, '.github/skills'], instructions: ['AGENTS.md', '.github/copilot-instructions.md'] },
  },
  pi: {
    personal: { skills: [SHARED_SKILLS, '.pi/agent/skills'], instructions: ['.pi/agent/AGENTS.md'] },
    project: { skills: [SHARED_SKILLS, '.pi/skills'], instructions: ['AGENTS.md'] },
  },
  opencode: { // https://opencode.ai/docs/skills
    personal: { skills: [SHARED_SKILLS, '.config/opencode/skills', '.claude/skills'], instructions: ['.config/opencode/AGENTS.md'] },
    project: { skills: [SHARED_SKILLS, '.opencode/skills', '.claude/skills'], instructions: ['AGENTS.md'] },
  },
};

const ofEveryAgent = (whose: 'personal' | 'project', what: keyof SteeringFiles): readonly string[] =>
  [...new Set(Object.values(AGENT_FILES).flatMap(files => files[whose][what]))];

export const PERSONAL_SKILL_FOLDERS = ofEveryAgent('personal', 'skills');
export const PROJECT_SKILL_FOLDERS = ofEveryAgent('project', 'skills');
/** The last is no agent's own: it stands beside the shared skills, for what a person writes once for all of theirs. */
export const PERSONAL_INSTRUCTIONS = [...ofEveryAgent('personal', 'instructions'), '.agents/AGENTS.md'];
export const PROJECT_INSTRUCTIONS = ofEveryAgent('project', 'instructions');
