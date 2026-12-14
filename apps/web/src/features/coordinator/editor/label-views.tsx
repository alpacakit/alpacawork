import { useTranslation } from 'react-i18next';
import { CopyButton } from '@/components/ui/copy-button';
import { Icon } from '@/components/ui/icon';
import { ProjectTile } from '@/components/ui/project-tile';
import { UseMark } from '@/components/ui/use-mark';
import { useProjectMarks, type ProjectMark } from '@/data/project-marks';
import { taskIndex, useProjects } from '@/data/queries';
import { useWorkspaceSelector } from '@/data/workspace-store';
import { CountMarks } from '@/features/chrome/ProjectMenu';
import { piecesClip, taskPiece } from '@/lib/clipboard';
import { cn } from '@/lib/utils';
import { useViewStore } from '@/state/view-store';
import { AUTOMATION_FACE, AnswerLabelText, AutomationLabelText, LabelFace, ProjectLabelText, TaskLabelText, projectFace } from '../LabelFace';
import { LabelPopover, LabelRemove } from '../LabelPopover';
import { ReplyLabel } from '../ReplyLabel';
import { useTaskCard } from '../TaskCard';
import { skillStanding, skillsUnverified, type SkillCatalog } from './skills';
import { formatTask } from './wire';

/**
 * Shared label faces and popovers owned in one place for both the lightweight shell
 * and the Tiptap LabelEditor, with zero Tiptap/ProseMirror dependencies.
 */
function ProjectLabelCard({ mark, remove }: { mark: ProjectMark; remove: () => void }) {
  const { t } = useTranslation('ui');
  const counts = useProjects().find(({ id }) => id === mark.id)?.counts;
  return <LabelPopover kind="project" name={mark.name} face={<ProjectLabelText mark={mark} />} faceStyle={projectFace(mark)}
    tail={<LabelRemove name={t('coordinatorCard.removeTask', { id: mark.id })} remove={remove} />}
    header={<><ProjectTile name={mark.name} color={mark.color} size={18} />{t('input.project')}{counts && <CountMarks counts={counts} className="ml-auto" />}</>}
    actions={close => <><button type="button" className="rounded-sm border border-line px-2 py-1" onClick={() => { close(); useViewStore.getState().setProject(mark.id); }}>{t('input.openProject')}</button>
      <button type="button" className="px-2 py-1 text-muted" onClick={remove}>{t('input.remove')}</button></>}>
    <strong dir="auto" className="mt-1 block">{mark.name}</strong>
    <span data-label-card-id className="mt-0.5 flex items-center gap-1 text-xs text-muted tabular-nums">{mark.id}
      <CopyButton clip={() => piecesClip([taskPiece({ id: mark.id, title: mark.name })])} label={t('input.copyProject', { id: mark.id })} className="size-6" /></span>
  </LabelPopover>;
}

export function TaskLabelView({ id, title, remove }: { id: string; title: string; remove: () => void }) {
  const { t } = useTranslation('ui');
  const card = useTaskCard(id, () => useViewStore.getState().openTask(id, { reader: true }), title);
  const mark = useProjectMarks().get(id);
  if (mark) return <span className="inline" data-label="task" data-label-project>
    <ProjectLabelCard mark={mark} remove={remove} />
  </span>;
  return <span className="inline" data-label="task">
    <LabelPopover kind="task" name={id}
      face={<TaskLabelText id={id} title={card.task?.title ?? title} mark={card.mark('size-3')} project={card.task?.projectId} />}
      tail={<LabelRemove name={t('coordinatorCard.removeTask', { id })} remove={remove} />}
      header={card.header}
      actions={close => <>{card.openButton(close)}
        <button type="button" className="px-2 py-1 text-muted" onClick={remove}>{t('input.remove')}</button></>}>
      {card.body}
    </LabelPopover>
  </span>;
}

export function ReplyLabelView({ id, answeredAt, remove }: { id: string; answeredAt: string; remove: () => void }) {
  return <span className="inline" contentEditable={false}>
    <ReplyLabel reply={{ id, answeredAt, head: '' }} remove={remove} />
  </span>;
}

export function AnswerLabelView({
  task,
  question,
  n,
  name,
  answer,
  remove,
}: {
  task: string;
  question: string;
  n: string;
  name: string;
  answer: string;
  remove: () => void;
}) {
  const { t } = useTranslation('ui');
  const held = useWorkspaceSelector(data => taskIndex(data.tasks, data.info.counts.children).byId.get(task)?.state === 'held');
  return <span className="inline" data-label="answer" data-held={held || undefined}
    data-answer-task={task} data-answer-question={question} data-answer-n={n} data-answer-answer={answer}>
    <LabelFace kind="answer" contentEditable={false} title={`${task} ${answer}`}>
      <AnswerLabelText n={n} name={name} />
      <button type="button" aria-label={t('input.skipAnswer')} onMouseDown={e => e.preventDefault()} onClick={remove}
        className="grid size-[18px] place-items-center rounded-full text-muted hover:bg-hover"><Icon name="close" className="size-3" /></button>
    </LabelFace>
  </span>;
}

export function AutomationLabelView({ id, name, remove }: { id: string; name: string; remove: () => void }) {
  const { t } = useTranslation('ui');
  const labelName = id === 'new' ? t('input.newAutomation') : id;
  return <span className="inline" data-label="automation" data-automation={id}>
    <LabelFace kind="task" contentEditable={false} className={AUTOMATION_FACE} title={id === 'new' ? labelName : formatTask(id, name)}>
      <AutomationLabelText id={id} name={name} />
      <LabelRemove name={t('coordinatorCard.removeTask', { id: labelName })} remove={remove} />
    </LabelFace>
  </span>;
}

export function SkillLabelView({ name, catalog }: { name: string; catalog: SkillCatalog | null }) {
  const { t } = useTranslation('ui');
  // Still being read, a catalog has nothing to say about the skill yet.
  const warning = !catalog || catalog.status === 'loading' ? undefined
    : { usable: undefined, gone: t('input.skillsChanged'), unknown: skillsUnverified(t, catalog) }[skillStanding(catalog, name)];
  return <span className="inline" data-label="skill">
    <LabelFace kind="skill" contentEditable={false} title={warning} className={cn(warning && 'border-dashed border-warn text-warn')}>
      <UseMark kind="skill" />{name}
    </LabelFace>
  </span>;
}
