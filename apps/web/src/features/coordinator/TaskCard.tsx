import { TaskIcon } from '@/components/ui/state-label';
import { useTaskLook, type LookTask } from '@/components/ui/tone';
import { useReferenceTask } from '@/data/queries';
import { ReferenceCard, ReferenceCardBody, ReferenceOpenButton, useReferenceCardOn, type ReferenceCardSurface } from './ReferenceCard';

/** A task's word, as every screen says it (useTaskLook). */
function TaskWord({ task }: { task: LookTask }) { return <>{useTaskLook(task).word}</>; }

/**
 * What a task's card says, wherever it opens: from a task label in the input or from a task named in a text.
 * Opening the task is the person's choice in it (`openButton`), done the way the place opens tasks. With `reads`
 * false it asks for nothing and says what is held.
 */
export function useTaskCard(id: string, open: () => void, written?: string, reads = true) {
  const read = useReferenceTask(id, reads);
  const { task } = read;
  return {
    task, mark: (className: string) => task && <TaskIcon task={task} className={className} />,
    header: <>{task && <TaskIcon task={task} className="size-3.5" />}{id} {task && <TaskWord task={task} />}</>,
    body: <ReferenceCardBody error={read.error} retry={read.retry} pending={read.pending}>
      <strong className="mt-1 block">{task?.title ?? written}</strong>
    </ReferenceCardBody>,
    openButton: (close: () => void) => task && <ReferenceOpenButton kind="task" open={() => { close(); open(); }} />,
  };
}

/**
 * One task card for read references, the same wherever a task's ID stands. Where the pointer can hover, resting
 * on the ID shows the card and pressing it opens the task; where it cannot (a finger), pressing it shows the card, whose
 * Open opens the task. `trigger` goes on the ID's button: its handlers and what a reader hears it does. Where a press is
 * the way to the task itself (`opens`: a run's task, read there to be opened), a press opens it on any screen, and only
 * a resting pointer shows the card.
 */
export function useTaskCardOn<T extends HTMLElement>(id: string, open: (anchor: T | null) => void, { opens = false }: { opens?: boolean } = {}) {
  return useReferenceCardOn<T>(from => () => open(from), surface =>
    <TaskCard {...surface} id={id} open={() => open(surface.anchor.current)} />, { opens });
}

function TaskCard({ id, open, ...surface }: ReferenceCardSurface & { id: string; open: () => void }) {
  const card = useTaskCard(id, open);
  return <ReferenceCard {...surface} name={id} header={card.header} action={card.openButton(surface.close)}>{card.body}</ReferenceCard>;
}
