import { Fragment, useId, useState } from 'react';
import { Message } from "@/components/ui/message";
import { useTranslation } from 'react-i18next';
import { parseLaunchOptions, InvalidLaunchOptions, type OptionWord } from '@alpacawork/contract/launch-options';
import { AGENT_ADAPTERS, LAUNCH_MODES, type LaunchMode } from '@alpacawork/contract/agent-adapters';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { Field, FieldError } from '@/components/ui/field';
import { Dialog, DialogContent, DialogHeading, DialogBody, DialogFooter } from '@/components/ui/dialog';
import { AgentSettingsLock } from './AgentSettingsLock';
import { SettingRow } from '@/components/settings/SettingRow';
import { useAgentSettingsDisabled } from './agent-settings-editing';
import { agentDraftIssueText } from './agent-settings-issues';
import { optionPartText } from './agent-options-display';
import { beginDraftOptionsEdit, draftAdapter, draftOptions, resetDraftOptions, updateDraftOptions,
  type AgentDraft, type AgentDraftIssue } from './agent-settings-draft';

function OptionWordView({ word }: { word: OptionWord }) {
  return <>{word.parts.map((part, index) => <Fragment key={index}>{part.kind === 'literal' ? optionPartText(part)
    : <span className={part.kind === 'selection' ? 'font-semibold text-accent' : 'font-semibold text-soft'}>{`{${part.name}}`}</span>}</Fragment>)}</>;
}
/** A chunk moves to the next line whole, and wraps inside only when it is wider than the block itself. */
const CHUNK = 'inline-block max-w-full [overflow-wrap:anywhere]';
/** Pair a flag and its argument using parsed words; optional groups stay together too. */
export function LaunchOptionsText({ source }: { source: string }) {
  try {
    const ast = parseLaunchOptions(source);
    const chunks = [];
    for (let index = 0; index < ast.length; index++) {
      const node = ast[index]!;
      if (node.kind === 'group') {
        chunks.push(<span key={index} className={CHUNK}><span className="text-soft">[</span>
          {node.words.map((word, index) => <Fragment key={index}>{index > 0 && ' '}<OptionWordView word={word} /></Fragment>)}
          <span className="text-soft">]</span></span>);
      } else {
        const next = ast[index + 1];
        const text = node.parts.map(part => part.kind === 'literal' ? part.value : `{${part.name}}`).join('');
        const nextText = next?.kind === 'word' ? next.parts.map(part => part.kind === 'literal' ? part.value : `{${part.name}}`).join('') : undefined;
        const pair = text.startsWith('-') && text !== '--' && next?.kind === 'word' && !nextText?.startsWith('-');
        chunks.push(<span key={index} className={CHUNK}><OptionWordView word={node} />
          {pair && <> <OptionWordView word={next} /></>}</span>);
        if (pair) index++;
      }
    }
    return <>{chunks.map((chunk, index) => <Fragment key={index}>{index > 0 && ' '}{chunk}</Fragment>)}</>;
  } catch (error) {
    if (!(error instanceof InvalidLaunchOptions)) throw error;
    return <span className="whitespace-pre-wrap">{source}</span>;
  }
}

export function LockedAgentPrefix({ agent, className }: { agent: AgentDraft; className?: string }) {
  const { t } = useTranslation('panels');
  const adapter = draftAdapter(agent);
  if (!adapter) return null;
  return <AgentSettingsLock explanation={t('agentSettings.locked')} className={className}>{AGENT_ADAPTERS[adapter].prefix.join(' ')}</AgentSettingsLock>;
}

export function AgentSettingsOptions({ agent, onChange, issues, base }: {
  agent: AgentDraft; onChange: (agent: AgentDraft) => void; issues: AgentDraftIssue[]; base?: string;
}) {
  const { t } = useTranslation('panels');
  const disabled = useAgentSettingsDisabled();
  const [confirmReset, setConfirmReset] = useState(false);
  const id = useId();
  const options = draftOptions(agent);
  const modeLabels = { start: t('agentSettings.start'), resume: t('agentSettings.resume') };
  if (!options) return null;
  const modeErrors = (mode: LaunchMode) => issues.filter(issue => issue.field === mode).map(issue => agentDraftIssueText(issue, t, agent)).join('\n');
  return <SettingRow id={id} group label={t('agentSettings.launchOptions')} layout="editor">
    <div role="group" aria-labelledby={`${id}-label`} className="min-w-0 space-y-2">
      {agent.options && <Message size="line" tone="caution" title={t('agentSettings.editedWarning')}
        action={{ label: t('agentSettings.reset'), run: () => setConfirmReset(true) }} />}
      {LAUNCH_MODES.map(mode => <Field key={mode} size="small" label={modeLabels[mode]} htmlFor={`${id}-${mode}`} group={!agent.options} className="min-w-0">
        {agent.options ? <div className="flex flex-col items-start gap-2 rounded-control border border-field-line bg-surface p-3 focus-within:border-ring">
          <code className="text-sm"><LockedAgentPrefix agent={agent} /></code>
          <Textarea id={`${id}-${mode}`} aria-invalid={!!modeErrors(mode)} aria-describedby={modeErrors(mode) ? `${id}-${mode}-error` : undefined}
            // The box is the field: its room is the only one, and its border the only focus.
            className="block min-h-0 resize-none border-0 bg-transparent p-0 font-mono text-base [field-sizing:content] focus-visible:outline-hidden" rows={1} value={options[mode]}
            onChange={event => onChange(updateDraftOptions(agent, { ...agent.options!, [mode]: event.target.value }))} />
        </div> : <div className="min-w-0 overflow-x-auto rounded-control border border-line bg-well p-3 font-mono text-base">
          {/* A well laid in a well does not sink again, so the chip is parted by a line of its own. */}
          <LockedAgentPrefix agent={agent} className="border border-line" />{' '}<LaunchOptionsText source={options[mode]} />
        </div>}
        {modeErrors(mode) && <FieldError id={`${id}-${mode}-error`} className="mt-0">{modeErrors(mode)}</FieldError>}
      </Field>)}
      {issues.filter(issue => issue.field === 'base' || issue.field === 'options').map((issue, index) =>
        <FieldError key={index}>{agentDraftIssueText(issue, t, agent)}</FieldError>)}
      {!agent.options && <div className="flex justify-end"><Button type="button" variant="outline"
        onClick={() => onChange(beginDraftOptionsEdit(agent, base))}>{t('agentSettings.editAdvanced')}</Button></div>}
    </div>
    <Dialog open={confirmReset} onOpenChange={setConfirmReset}>
      {/* Drawn only while open: it gives the focus back to what had it when it was first drawn. */}
      {confirmReset && <DialogContent><DialogHeading title={t('agentSettings.resetTitle', { name: agent.name })}
          description={t('agentSettings.resetDescription')} />
        <DialogBody><DialogFooter>
          <Button type="button" variant="outline" onClick={() => setConfirmReset(false)}>{t('agentSettings.cancel')}</Button>
          <Button type="button" disabled={disabled} onClick={() => { onChange(resetDraftOptions(agent)); setConfirmReset(false); }}>{t('agentSettings.reset')}</Button>
        </DialogFooter></DialogBody>
      </DialogContent>}
    </Dialog>
  </SettingRow>;
}
