import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useQuery } from '@tanstack/react-query';
import { commandRoute } from '@alpacawork/contract/command-path';
import { modelRulesReadResultSchema } from '@alpacawork/contract';
import { api } from '@/data/resources';
import { Button } from '@/components/ui/button';
import { Dialog, DialogBody, DialogContent, DialogFooter, DialogHeading } from '@/components/ui/dialog';
import { Field, FieldError } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { agentDraftIssueText } from './agent-settings-issues';
import { duplicateAgentDraft, validateAgentsDraft, type AgentDraft } from './agent-settings-draft';
import { rulesUsingAgent } from './agent-model-draft';

function useAgentRuleUsage(root: string | undefined, agent: string) {
  const rules = useQuery({
    queryKey: ['agent-model-rule-usage', root],
    enabled: root !== undefined,
    queryFn: ({ signal }) => api.request(commandRoute('model/rules/list'), modelRulesReadResultSchema, signal),
  });
  const count = rulesUsingAgent(rules.data?.rows ?? [], agent);
  return { count, rules };
}

/** `found`: the agent is on this PC too, so its row stays on the list, switched off. */
export function RemoveAgentDialog({ name, found, root, onCancel, onRemove, onCloseAutoFocus }: {
  name: string; found: boolean; root?: string; onCancel: () => void; onRemove: () => void;
  onCloseAutoFocus: (event: Event) => void;
}) {
  const { t } = useTranslation('panels');
  const { count, rules } = useAgentRuleUsage(root, name);
  return <Dialog open onOpenChange={open => { if (!open) onCancel(); }}>
    <DialogContent onCloseAutoFocus={onCloseAutoFocus}>
      <DialogHeading title={t('agentSettings.remove', { name })} description={t(found ? 'agentModels.removeFoundNote' : 'agentModels.removeNote')} />
      <DialogBody>
        {/* With nothing to say, nothing stands between the words above and the buttons. */}
        {(count > 0 || rules.isError) && <div className="flex flex-col gap-3">
          {count > 0 && <p className="text-sm text-muted">{t('agentModels.removeRules', { count })}</p>}
          {rules.isError && <p className="text-sm text-warn">{t('agentModels.rulesUnavailable')}</p>}
        </div>}
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onCancel}>{t('agentSettings.cancel')}</Button>
          <Button type="button" onClick={onRemove}>{t('agentSettings.remove', { name })}</Button>
        </DialogFooter>
      </DialogBody>
    </DialogContent>
  </Dialog>;
}

export function DuplicateAgentDialog({ agent, names, root, nextId, onCancel, onAdd }: {
  agent: AgentDraft; names: readonly string[]; root?: string; nextId: () => string;
  onCancel: () => void; onAdd: (agent: AgentDraft) => void;
}) {
  const { t } = useTranslation('panels');
  const field = useId();
  const stem = `${agent.name}-custom`;
  const [name, setName] = useState(() => {
    let candidate = stem;
    for (let number = 2; names.includes(candidate); number++) candidate = `${stem}-${number}`;
    return candidate;
  });
  const { count, rules } = useAgentRuleUsage(root, agent.name);
  const [copyId] = useState(nextId);
  const copy = duplicateAgentDraft(agent, name, copyId);
  const issue = copy && validateAgentsDraft({ source: '{}', agents: [copy] })[0];
  const error = names.includes(name) ? t('agentSettings.duplicateName', { name })
    : !name ? t('agentModels.nameRequired') : issue ? agentDraftIssueText(issue, t, copy ?? undefined)
    : copy ? undefined : t('agentSettings.errors.invalidValue');
  return <Dialog open onOpenChange={open => { if (!open) onCancel(); }}>
    <DialogContent className="narrow:bottom-(--screen-foot) narrow:top-auto narrow:mb-0 narrow:max-w-full narrow:w-full narrow:rounded-b-none">
      <DialogHeading title={t('agentModels.duplicateTitle', { name: agent.name })}
        description={t('agentModels.duplicateNote', { name: agent.name })} />
      <DialogBody>
        <div className="flex flex-col gap-3">
          {count > 0 && <p className="text-sm text-muted">{t('agentModels.duplicateRules', { name: agent.name, count })}</p>}
          {rules.isError && <p className="text-sm text-warn">{t('agentModels.rulesUnavailable')}</p>}
          <Field label={t('agentModels.duplicateName')} htmlFor={field}>
            <Input id={field} value={name} aria-invalid={!!error} aria-describedby={error ? `${field}-error` : undefined}
              onChange={event => setName(event.target.value)} />
            {error && <FieldError id={`${field}-error`}>{error}</FieldError>}
          </Field>
        </div>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onCancel}>{t('agentSettings.cancel')}</Button>
          <Button type="button" disabled={!!error} onClick={() => { if (copy) onAdd(copy); }}>
            {t('agentModels.duplicate')}
          </Button>
        </DialogFooter>
      </DialogBody>
    </DialogContent>
  </Dialog>;
}
