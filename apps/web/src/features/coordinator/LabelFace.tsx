import type { ComponentProps, CSSProperties, ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { formatCalendarDate, formatClock } from '@/domain/time';
import { ProjectTile } from '@/components/ui/project-tile';
import { useMarksLabels, useProjectMarks, type ProjectMark } from '@/data/project-marks';
import { cn } from '@/lib/utils';
import { choiceWord } from '@alpacawork/contract';
import { badgeClass, labelPlaceClass, taskTitleClass } from './label-style';

const faceClass = {
  task: 'bg-hover text-muted',
  reply: 'bg-hover text-muted',
  answer: 'gap-0.5 rounded-full border border-turn bg-surface pr-0.5 pl-2 text-ink',
  skill: 'border border-lit-line bg-surface pl-0.5 font-medium text-ink',
  // A project is no task: its square and name on a pale ground of its colour, edged in it (--mark, projectFace).
  project: 'pl-0.5 text-ink [background:color-mix(in_srgb,var(--mark)_20%,transparent)] ring-1 ring-inset ring-[color-mix(in_srgb,var(--mark)_70%,transparent)]',
};
/** The editor and its folded preview draw the same label; each place supplies its own interactions. `className` is the
 * face's; the other props, such as `contentEditable` and `ref`, are the place's, the box a caret beside it meets. */
export function LabelFace({ kind, className, children, ...props }: ComponentProps<'span'> & { kind: keyof typeof faceClass }) {
  return <span {...props} className={cn(labelPlaceClass, 'select-none')}><span data-label-face className={cn(badgeClass, 'max-w-44', faceClass[kind], className)}>{children}</span></span>;
}
/** A task's label: its state mark, its project's square (as a list row draws it), its number and its title. */
export function TaskLabelText({ id, title, mark, project }: { id: string; title: string; mark?: ReactNode; project?: string }) {
  return <>{mark}{project && <LabelProjectTile project={project} />}<span data-label-id className="shrink-0 text-ink tabular-nums">{id}</span><span data-label-title className={cn(taskTitleClass, 'min-w-0')}>{title}</span></>;
}
function LabelProjectTile({ project }: { project: string }) {
  const shows = useMarksLabels();
  const mark = useProjectMarks().get(project);
  return shows && mark ? <ProjectTile name={mark.name} color={mark.color} size={16} label={mark.name} /> : null;
}
/** A project label's colour, for its face (kind `project`). */
export const projectFace = (mark: ProjectMark) => ({ '--mark': mark.color }) as CSSProperties;
/** A project label says the project, never a task's number or state: its square, then its name. */
export function ProjectLabelText({ mark }: { mark: ProjectMark }) {
  // The name is what tells it apart (two projects can share letters), so it keeps more room than a task's title does.
  return <><ProjectTile name={mark.name} color={mark.color} size={16} /><span data-label-title dir="auto" className="min-w-0 max-w-[7em] truncate">{mark.name}</span></>;
}
/**
 * An automation's badge, wherever it is drawn (the input, its folded line, a sent message): its number and name as a
 * task's label has them, or, in place of the name, when the result it is about ran
 * (an automation may run many times a day).
 */
export function AutomationLabelText({ id, name, runAt }: { id: string; name: string; runAt?: string }) {
  const { t, i18n } = useTranslation('ui');
  // The name takes what its face leaves (AUTOMATION_FACE), not a task title's few characters.
  return <><span data-label-id className="shrink-0 text-ink tabular-nums">{id}</span><span data-label-title className="min-w-0 truncate">
    {runAt ? t('input.resultOf', { time: `${formatCalendarDate(Date.parse(runAt), Date.now(), i18n.language)} ${formatClock(runAt)}` }) : name}</span></>;
}
/**
 * An automation's badge stands alone at the start of the input and of the sent message, the words written after it:
 * its face takes up to most of the width, so the name, or when the result ran, says which one it is (a phone still
 * shows its number and the name's start).
 */
export const AUTOMATION_FACE = 'max-w-[min(28rem,70vw)] narrow:max-w-[60vw]';
/** An answer's chip: the question's number, then the first word of the choice's name (what a choice answers by). */
export function AnswerLabelText({ n, name }: { n: string; name: string }) {
  return <><span className="shrink-0 text-xs text-turn">{n}</span><span data-label-title className="min-w-0 max-w-[6em] truncate">{choiceWord(name)}</span></>;
}
