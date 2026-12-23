import { ReplyLabelText } from './ReplyLabel';
import { memo, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { TaskIcon } from '@/components/ui/state-label';
import { UseMark } from '@/components/ui/use-mark';
import { taskIndex } from '@/data/queries';
import { useWorkspaceSelector } from '@/data/workspace-store';
import type { Document, Inline } from './editor/document';
import { AUTOMATION_FACE, LabelFace, TaskLabelText, AnswerLabelText, AutomationLabelText, ProjectLabelText, projectFace } from './LabelFace';
import { useProjectMarks } from '@/data/project-marks';

type Label = Exclude<Inline, { type: 'text' | 'hardBreak' }>;
/** A visual projection only: answers come first in the folded draft, where each can stand for its task. */
export function previewContent(doc: Document) {
  const labels: Label[] = [];
  const text = doc.content.map(block => (block.content ?? []).map(node => {
    if (node.type === 'text') return node.text;
    if (node.type === 'hardBreak') return ' ';
    labels.push(node);
    return '';
  }).join('')).join(' ').replace(/\s+/g, ' ').trim();
  const order = { answerLabel: 0, replyLabel: 1, automationLabel: 2, taskLabel: 3, skillLabel: 4 };
  const answered = new Set(labels.flatMap(label => label.type === 'answerLabel' ? [label.attrs.task] : []));
  const shown = labels.filter(label => label.type !== 'taskLabel' || !answered.has(label.attrs.id));
  return { labels: shown.sort((a, b) => order[a.type] - order[b.type]), text };
}
/** Titles can give up their width; whole labels that cannot fit are counted at the end. */
export function fittingLabels(width: number, minimums: number[], counter: number, gap: number) {
  let used = 0;
  for (let count = 0; count < minimums.length; count++) {
    const next = used + (count ? gap : 0) + minimums[count]!;
    const remaining = count + 1 < minimums.length;
    if (next + (remaining ? gap + counter : 0) > width) return count;
    used = next;
  }
  return minimums.length;
}

/** Apply measured minimum widths directly so fitting labels do not trigger an extra React commit. */
function applyMinimums(root: HTMLElement, minimums: readonly number[]) {
  const nodes = root.querySelectorAll<HTMLElement>(':scope > [data-capsule-label]');
  nodes.forEach((node, index) => {
    const width = minimums[index];
    const next = width !== undefined ? `${width}px` : '';
    if (node.style.minWidth !== next) node.style.minWidth = next;
  });
}

/** The preview is inside the capsule's open button, so none of its label faces contains controls or takes focus. */
export const DraftPreview = memo(function DraftPreview({ preview, placeholder }: { placeholder: string; preview: { readonly labels: readonly Label[]; readonly text: string } }) {
  const { labels, text } = preview;
  const tasks = useWorkspaceSelector(useShallow(data => {
    const index = taskIndex(data.tasks, data.info.counts.children);
    return labels.map(label => label.type === 'taskLabel' ? index.byId.get(label.attrs.id) : undefined);
  }));
  const marks = useProjectMarks();
  const area = useRef<HTMLSpanElement>(null), ruler = useRef<HTMLSpanElement>(null);
  const minimumsRef = useRef<number[]>([]);
  const [fit, setFit] = useState<{ of: readonly Label[]; count: number } | null>(null);
  const faces = useMemo(() => labels.map((label, index) => {
    if (label.type === 'replyLabel') return <LabelFace kind="reply"><ReplyLabelText answeredAt={label.attrs.answeredAt} /></LabelFace>;
    if (label.type === 'automationLabel') return <LabelFace kind="task" className={AUTOMATION_FACE}><AutomationLabelText id={label.attrs.id} name={label.attrs.name} runAt={label.attrs.run?.at} /></LabelFace>;
    if (label.type === 'taskLabel') {
      const mark = marks.get(label.attrs.id);
      if (mark) return <LabelFace kind="project" style={projectFace(mark)}><ProjectLabelText mark={mark} /></LabelFace>;
      const task = tasks[index];
      return <LabelFace kind="task"><TaskLabelText id={label.attrs.id} title={task?.title ?? label.attrs.title}
        mark={task && <TaskIcon task={task} className="size-3 flex-none" />} project={task?.projectId} /></LabelFace>;
    }
    // No × follows it here, so its right side takes the left's room.
    if (label.type === 'answerLabel') return <LabelFace kind="answer" className="pr-2">
      <span data-label-id className="mr-0.5 shrink-0 tabular-nums">{label.attrs.task}</span>
      <AnswerLabelText n={label.attrs.n} name={label.attrs.name} />
    </LabelFace>;
    return <LabelFace kind="skill"><UseMark kind="skill" />{label.attrs.name}</LabelFace>;
  }), [labels, tasks, marks]);
  const count = fit && fit.of === labels ? Math.min(fit.count, labels.length) : labels.length;
  useLayoutEffect(() => {
    const root = area.current, measure = ruler.current;
    if (!root || !measure || !labels.length) { minimumsRef.current = []; return; }
    const place = () => {
      const samples = [...measure.querySelectorAll<HTMLElement>('[data-preview-measure]')];
      const minimums = samples.map(sample => sample.getBoundingClientRect().width - (sample.querySelector('[data-label-title]')?.getBoundingClientRect().width ?? 0));
      const gap = Number.parseFloat(getComputedStyle(root).columnGap) || 0;
      const counter = measure.querySelector('[data-preview-counter]')!.getBoundingClientRect().width;
      const next = fittingLabels(root.getBoundingClientRect().width - (text ? gap : 0), minimums, counter, gap);
      minimumsRef.current = minimums;
      applyMinimums(root, minimums);
      setFit(was => {
        const current = was && was.of === labels ? Math.min(was.count, labels.length) : labels.length;
        return current === next ? was : { of: labels, count: next };
      });
    };
    // The initial observation reads the new labels after layout, alongside later size changes.
    const observer = new ResizeObserver(place);
    observer.observe(root); observer.observe(measure);
    return () => observer.disconnect();
  }, [preview, tasks, marks]);
  useLayoutEffect(() => {
    const root = area.current;
    if (root && minimumsRef.current.length) applyMinimums(root, minimumsRef.current);
  }, [count, labels]);
  return <span ref={area} data-capsule-draft aria-hidden="true" className="relative flex min-w-0 flex-1 items-center gap-0.5 overflow-hidden">
    {labels.slice(0, count).map((label, i) => <span key={i} data-capsule-label={label.type} className="flex min-w-0 shrink">
      {faces[i]}</span>)}
    {count < labels.length && <span data-capsule-more className="flex-none text-sm text-muted">+{labels.length - count}</span>}
    {text && <span data-capsule-text className="min-w-0 flex-1 truncate text-ink">{text}</span>}
    {/* An automation's badge with nothing written beside it says, before a press, what may be asked of it. */}
    {!text && labels.some(label => label.type === 'automationLabel') && <span data-capsule-hint className="min-w-0 flex-1 truncate text-muted">
      {placeholder}</span>}
    {/* Natural faces supply their own metrics, including the shared typography; never estimate from string length. */}
    <span ref={ruler} className="pointer-events-none invisible absolute top-0 left-0 flex w-max items-center gap-0.5">
      {faces.map((face, i) => <span key={i} data-preview-measure className="flex flex-none">{face}</span>)}
      <span data-preview-counter className="flex-none text-sm">+{labels.length}</span>
    </span>
  </span>;
});
