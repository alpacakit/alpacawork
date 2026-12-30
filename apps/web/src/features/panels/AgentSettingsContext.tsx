import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AGENT_ADAPTERS } from '@alpacawork/contract/agent-adapters';
import { resolveContextLimits } from '@alpacawork/contract/agent-context';
import type { ServerSettings } from '@alpacawork/contract';
import { Input } from '@/components/ui/input';
import { SETTING_FIELD } from '@/components/settings/SettingControl';
import { SettingRow } from '@/components/settings/SettingRow';
import { readableOffer, draftAdapter, type AgentDraft, type AgentDraftIssue } from './agent-settings-draft';
import { agentDraftIssueText } from './agent-settings-issues';

/* Hallmark · component: per-model context windows · genre: modern-minimal · theme: the app's own tokens (settings rows) */

/** What agents have reported of their models' windows, as the settings read gives it (its parent reads it). */
export type ReportedContext = ServerSettings['reportedContext'];

/**
 * The models a window can be written for: the draft's configured models (`-` among them when a Run may choose none, and
 * alone when it lists none), then any model a window is still written for that the settings no longer list, so it can
 * be cleared.
 */
export function contextModelKeys(agent: AgentDraft): string[] {
  const offer = agent.listed ? readableOffer(agent) : undefined;
  const catalog = offer?.model ? Object.keys(offer.models) : undefined;
  const listed = catalog ?? (agent.params.find(row => row.key === 'model')?.values ?? '').split(',').map(value => value.trim()).filter(Boolean);
  const candidates = listed.length ? [...listed.filter(value => value !== '-'), ...listed.includes('-') ? ['-'] : []] : ['-'];
  return [...candidates, ...Object.keys(agent.context ?? {}).filter(model => !candidates.includes(model))];
}

/** A typed window as the setting keeps it: its digits; nothing for an empty field (it falls back to the reported or shipped one). */
export function editContext(context: AgentDraft['context'], model: string, typed: string): AgentDraft['context'] {
  const digits = typed.replace(/[^\d]/g, '');
  const { [model]: _was, ...others } = context ?? {};
  const all = digits && Number(digits) > 0 ? { ...others, [model]: { window: Number(digits) } } : others;
  return Object.keys(all).length ? all : undefined;
}

/**
 * A model's context window: the 100% of the ring beside a working agent in a task's detail. An empty field shows,
 * faintly, what is used without it (the window the agent reported, or the shipped one, and which); a typed window wins
 * over both. A person fills here what an agent never says (Grok's window), or a model added since the release. `named`
 * where the row stands outside its model's own, so its label says whose limit it is.
 */
export function AgentContextRow({ agent, model, named = false, onChange, issues, reported }: {
  named?: boolean;
  agent: AgentDraft; model: string; onChange: (agent: AgentDraft) => void; issues: AgentDraftIssue[]; reported: ReportedContext | undefined;
}) {
  const { t, i18n } = useTranslation('panels');
  const id = useId();
  // While typed in, the field shows its bare digits, so the caret stays where it is; otherwise grouped figures.
  const [typing, setTyping] = useState(false);
  const adapter = draftAdapter(agent);
  if (!adapter) return null;
  const count = new Intl.NumberFormat(i18n.language);
  const errors = issues.filter(issue => issue.field === 'context' && issue.path?.includes(model));
  const shown = resolveContextLimits({ reported: reported?.[adapter]?.[model], default: AGENT_ADAPTERS[adapter].contextDefaults[model] });
  const name = model === '-' ? t('agentSettings.context.noModel') : model;
  const written = agent.context?.[model]?.window;
  return <SettingRow id={id} layout="drop" label={named ? `${name}: ${t('agentSettings.context.title')}` : t('agentSettings.context.title')} hint={t('agentSettings.context.hint')}
    error={errors.length ? errors.map(issue => agentDraftIssueText(issue, t, agent)).join('\n') : undefined}>
    <div data-context-model={model} className={SETTING_FIELD}>
      <Input id={id} inputMode="numeric" className="text-right tabular-nums" value={written === undefined ? '' : typing ? String(written) : count.format(written)}
        onFocus={() => setTyping(true)} onBlur={() => setTyping(false)}
        placeholder={shown.windowTokens === null ? t('agentSettings.context.unset') : t('agentSettings.context.automatic', { value: count.format(shown.windowTokens) })}
        aria-label={t('agentSettings.context.windowOf', { model: name })} aria-invalid={errors.length > 0 || undefined}
        onChange={event => onChange({ ...agent, context: editContext(agent.context, model, event.target.value) })} />
    </div>
  </SettingRow>;
}
