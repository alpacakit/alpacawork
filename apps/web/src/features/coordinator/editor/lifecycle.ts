/**
 * A coordinator draft's lifecycle: the one rule for what may change its Task labels.
 *
 * The screen shows on two layers: the Task in the panel, over the list narrowed to the project in view.
 *
 * - `prepared`: nothing of the person's is in it yet. An opening puts that Task's label in, in place of what is there
 *   (the screen's seed).
 * - `composing`: the person wrote, chose an answer, put a label in or took one off. What the screen opens no longer
 *   changes it, while anything of theirs is left in it. With nothing left, an opening seeds it again.
 * - Files say nothing about labels: attaching leaves the phase as it is, and a seed or a close keeps the files.
 * - `seen` and `seenProject`: what each layer was last observed to show, kept in either phase and across reloads. Only
 *   what a layer had not shown is an opening: a Task new in the panel, else a project new in view with no panel over
 *   it. The project under the panel is noted too, so the list come back behind a closed panel opens nothing; a project
 *   opened starts the panel's record afresh, so a Task opened over it next is new.
 * - The screen leaving a Task whose label is all the draft holds (files aside) takes that label off, in either phase, so
 *   nothing is left to go to a Task no longer in view: the panel closing on it or the reader moving on from it once
 *   answered (to the next waiting Task, or the card saying every turn there is answered), or the project in view
 *   changing from it.
 *   Anything else in it keeps the draft as it is.
 *
 * A request put in whole (a guide's, or one a screen offers to ask) is noted with the draft (`asked`: who put it, and
 * how the input then read). While it reads just so it is not the person's own, whatever the phase: sent and taken back
 * it comes back noted. Writing it out to nothing, or its admission, drops the note.
 *
 * Putting a request in (also back after a send taken back), and giving back what it set aside, swap what the input holds
 * as a whole. Each such swap is marked anew (`swapped`), and the editor's undo goes no further back than the latest one:
 * the writing set aside stays in one place.
 *
 * A locally submitted send leaves the current labels as prepared context; its body is retained only for delivery/recovery.
 * Admission consumes that retained body, never restores labels from it. What was seen is carried: the same panel adds nothing,
 * another opened Task replaces the labels. A refused send comes back as it was sent, `composing`. The phase is the draft's
 * own record; what is written is read only to see that nothing is left.
 */
import { attachmentsOf, attachmentsValue } from '@/domain/attachments';
import { aboutAutomation, documentUnits, draftDocument, emptyDocument, filterDocument, inlines, taskLabel, taskReferencesIn, type AutomationBadge, type Document, type Inline } from './document';

type Values = Record<string, string>;
type TaskSeed = { kind?: 'task'; id: string; title: string };
type AutomationSeed = { kind: 'automation'; id: AutomationBadge['id']; title: string; run?: AutomationBadge['run'] };
type Seed = TaskSeed | AutomationSeed;
/** What is noted as seen: a run's result opened in an automation is another thing shown than the automation. */
const seedKey = (seed: Seed) => seed.kind === 'automation' && seed.run ? `${seed.id}#${seed.run.number}` : seed.id;

const hasFiles = (values: Values) => !!values.uploadOps || attachmentsOf(values).length > 0;
/** Only a draft the owner explicitly prepared is a screen seed; an existing draft is never presumed untouched. */
const written = (values: Values) => values.phase !== 'prepared';
/** A line's words without its labels. */
const wordsOf = (line: Document['content'][number]) => inlines({ type: 'doc', content: [line] })
  .map(node => node.type === 'text' ? node.text : node.type === 'hardBreak' ? '\n' : '').join('').trim();
/** Who put the request noted (a guide's ID, '' for one a screen offers), and how the input read with it. */
type Asked = [by: string, put: Document];
const askedOf = (values: Values): Asked | null => values.asked ? JSON.parse(values.asked) as Asked : null;
/** Who put in the request the input still reads as; null once it reads otherwise, or when none was put in. */
function askedAsPut(values: Values, doc: Document): string | null {
  const asked = askedOf(values);
  return asked && JSON.stringify(documentUnits(asked[1])) === JSON.stringify(documentUnits(doc)) ? asked[0] : null;
}
/** The draft after what the input holds was swapped as a whole. */
const swappedIn = (values: Values): Values => ({ ...values, swapped: crypto.randomUUID() });
/** The guide whose request is in the input, as put in or written on; null for none, or once nothing of the input's words is left. */
export const guideAsked = (values: Values, doc: Document): string | null =>
  doc.content.some(wordsOf) && askedOf(values)?.[0] || null;
/** The draft with no request noted. */
export function unasked(values: Values): Values {
  const { asked: _asked, ...rest } = values;
  return rest;
}
/** Anything of the person's in the input, files included: what a whole other draft may not take the place of. */
export const composing = (values: Values) => written(values) || hasFiles(values);
/** The person's words with nothing left in them: no words, label or answer. Spaces, line breaks and files are nothing. */
export const emptied = (values: Values) => written(values) && blank(draftDocument(values));
const blank = (doc: Document) => inlines(doc).every(node => node.type === 'hardBreak' || node.type === 'text' && !node.text.trim());
/** Something of the person's is still in it, files included; a request as put in is not theirs. `doc`: its document, when already read. */
const held = (values: Values, doc?: Document): boolean => {
  if (hasFiles(values)) return true;
  if (!written(values)) return false;
  const current = doc ?? draftDocument(values);
  return !blank(current) && askedAsPut(values, current) === null;
};
/** A pause this long ends a stretch of writing: what the person did since is what they write about next. */
const WRITING_PAUSE_MS = 5 * 60_000;
/**
 * The person's change from `before` to `after`, dated. `beganAt`, when they began to write, goes with the message:
 * whoever works on it looks at the screen from just before then. It is their first change to an input with nothing of
 * theirs in it, or their first after a pause, so words left from earlier do not date the message. `wroteAt` is their
 * last change. `at` is when they acted, before `after` for spoken words. Only their changes come here, never focus or
 * what the screen puts in; the times count only while the draft is `composing`. `theirs`: whether `before` held
 * anything of theirs, when already known.
 */
export function wrote(before: Values, after: Values, at = Date.now(), theirs?: boolean): Values {
  const goesOn = before.beganAt && at - Date.parse(before.wroteAt!) < WRITING_PAUSE_MS && (theirs ?? held(before));
  return { ...after, beganAt: goesOn ? before.beganAt! : new Date(at).toISOString(), wroteAt: new Date().toISOString() };
}
/** The person has changed it: written in, `composing`. A transform that changes nothing changes no phase. */
export function edited(values: Values, transform: (current: Document) => Document, at?: number): { values: Values; document: Document } | null {
  const current = draftDocument(values);
  // Capture before calling: a transform may edit the document in place.
  const before = JSON.stringify(current), theirs = held(values, current);
  const next = transform(current);
  const doc = JSON.stringify(next);
  if (before === doc) return null;
  const { readerDraftTask, readerDraftTurn, ...rest } = values;
  // A recovered answer's binding ends when its Task leaves the edited document.
  const bound = readerDraftTask && taskReferencesIn(next, []).has(readerDraftTask) ? values : rest;
  // Written out to no words, nothing of a request put in is left to tell apart.
  const noted = next.content.some(wordsOf) ? bound : unasked(bound);
  return { values: wrote(values, { ...noted, phase: 'composing', doc }, at, theirs), document: next };
}
/**
 * What the screen shows now (`panel` over `project`; null where a layer shows nothing, and a project not known yet
 * left out, which keeps what was seen of it): an opening seeds a prepared or emptied draft and is only noted in one
 * with anything of the person's left; with no opening, what is shown is noted. A project opened starts the panel's
 * record afresh, so any Task opened over it next is new. Null when nothing changes. A seed is no longer the reader
 * draft an emptied one may have been: that card's binding goes with its words.
 */
export function observed(values: Values, screen: { panel: Seed | null; project?: TaskSeed | null }): Values | null {
  const before = { seen: values.seen ?? '', seenProject: values.seenProject ?? '' };
  const seenProject = screen.project === undefined ? before.seenProject : screen.project?.id ?? '';
  const opening = screen.panel ? (seedKey(screen.panel) !== before.seen ? screen.panel : null)
    : screen.project && screen.project.id !== before.seenProject ? screen.project : null;
  const seen = screen.panel ? seedKey(screen.panel) : (opening ? '' : before.seen);
  const noted: Values = { ...values, seen, seenProject };
  if (!opening) return seen === before.seen && seenProject === before.seenProject ? null : noted;
  if (written(values) && !emptied(values)) return { ...noted, phase: 'composing' };
  const { readerDraftTask: _task, readerDraftTurn: _turn, ...rest } = unasked(noted);
  return { ...rest, phase: 'prepared', doc: JSON.stringify(seedDocument(opening)) };
}
/**
 * The screen left `id` (the panel closed on a task or automation, or it was the project in view). With its label all
 * that is in the draft (blank words, line breaks and files are nothing), however it came in, the draft is `fresh` again.
 */
export function closed(values: Values, id: string): Values | null {
  const left = inlines(draftDocument(values)).filter(node => node.type !== 'hardBreak' && (node.type !== 'text' || node.text.trim()));
  if (!left.length || !left.every(node => (node.type === 'taskLabel' || node.type === 'automationLabel') && node.attrs.id === id)) return null;
  return fresh(values);
}
/** The draft begun anew: prepared, empty, nothing seen on either layer, so what the screen shows next seeds it. */
function fresh(values: Values): Values {
  const { readerDraftTask: _task, readerDraftTurn: _turn, ...rest } = unasked(values);
  return { ...rest, phase: 'prepared', seen: '', seenProject: '', doc: JSON.stringify(emptyDocument()) };
}
/** What a line the screen offers makes of the draft: it takes a prepared draft's place, and goes after one that is the person's. */
export const withLine = (values: Values, line: Document['content'][number]) => (current: Document): Document =>
  ({ type: 'doc', content: composing(values) ? [...current.content, line] : [line] });
/**
 * An example the person picked: one more line after their own words or the examples already picked, and nothing when it
 * is there already. The first one goes after the labels the screen put there (where it goes: Tasks, or the automation
 * asked about). Until they write, the draft stays prepared, so what the screen opens next takes its place.
 */
export function offered(values: Values, line: Document['content'][number]): Values | null {
  const current = draftDocument(values), said = wordsOf(line);
  if (current.content.some(each => wordsOf(each) === said)) return null;
  if (composing(values) && !emptied(values)) return edited(values, withLine(values, line))?.values ?? null;
  if (current.content.some(wordsOf)) return { ...values, doc: JSON.stringify({ type: 'doc', content: [...current.content, line] }) };
  return alone(values, line, screenLabels(values));
}
/** The labels the screen put in a draft that is still its own. */
const screenLabels = (values: Values): Inline[] =>
  written(values) ? [] : inlines(draftDocument(values)).filter(node => node.type === 'taskLabel' || node.type === 'automationLabel');
/** `line` as all the input says, after `labels`; a prepared draft, so what opens next takes its place. */
function alone(values: Values, line: Document['content'][number], labels: readonly Inline[]): Values {
  const labelled = { ...line, content: [...labels.flatMap(label => [label, { type: 'text' as const, text: ' ' }]), ...line.content ?? []] };
  const { readerDraftTask: _task, readerDraftTurn: _turn, beganAt: _began, wroteAt: _wrote, ...rest } = unasked(values);
  return { ...rest, phase: 'prepared', doc: JSON.stringify({ type: 'doc', content: [labelled] }) };
}

/** The input holds writing, a label or files of the person's own. */
export const holdsTheirs = (values: Values) => held(values);
/** What of a draft is the person's, and so goes aside with it and comes back. */
const THEIRS = ['doc', 'phase', 'attachments', 'readerDraftTask', 'readerDraftTurn', 'beganAt', 'wroteAt'] as const;
/**
 * A whole request in the input, noted as `by`'s: it takes the place of what is there. An example or an earlier request
 * is simply replaced; the person's own, files and all, is handed back to be set aside (`aside`, added after what is set
 * aside already). It is about `project`, the one in view, and always says so, whatever labels the input held or had
 * lost; noted as seen, so that it is not seeded over. With no project in view it keeps the labels the screen put there.
 */
export function replaced(values: Values, line: Document['content'][number], by: string, setAside: Values | null, project: TaskSeed | null): { values: Values; aside: Values | null } {
  const put = (base: Values): Values => {
    const next = project ? alone({ ...base, seenProject: project.id }, line, [taskLabel(project)]) : alone(base, line, screenLabels(values));
    return swappedIn({ ...next, asked: JSON.stringify([by, draftDocument(next)] satisfies Asked) });
  };
  if (!held(values)) return { values: put(values), aside: setAside };
  const own = Object.fromEntries(THEIRS.flatMap(field => values[field] === undefined ? [] : [[field, values[field]]]));
  // With only files added to a request, the files are all of it that is the person's.
  if (askedAsPut(values, draftDocument(values)) !== null) own.doc = JSON.stringify(emptyDocument());
  const { attachments: _files, ...rest } = values;
  return { values: put(rest), aside: setAside ? joined(setAside, own) : own };
}
function joined(earlier: Values, later: Values): Values {
  const files = new Map([...attachmentsOf(earlier), ...attachmentsOf(later)].map(file => [file.path, file]));
  const doc = { type: 'doc', content: [...draftDocument(earlier).content, ...draftDocument(later).content] };
  return { ...earlier, ...later, doc: JSON.stringify(doc), ...attachmentsValue([...files.values()]) };
}
/** The draft noted as `by`'s request where `words`, put there by what its guide asks for, are all it says; null where they are not, or already noted. */
export function askedWith(values: Values, words: string, by: string): Values | null {
  const doc = draftDocument(values);
  if (askedAsPut(values, doc) !== null || doc.content.map(wordsOf).join('\n').trim() !== words.trim()) return null;
  return { ...values, asked: JSON.stringify([by, doc] satisfies Asked) };
}
/**
 * The input once no guide needs it: a guide's request as put in goes, its labels with it (the project they name may be
 * gone too), and what was set aside (`aside`) is back where nothing of the person's is. Null where nothing changes, as
 * while it holds anything else: their writing or files, an example, a screen's request.
 */
export function givenBack(values: Values, aside: Values | null): Values | null {
  const doc = draftDocument(values), by = askedAsPut(values, doc);
  if (held(values, doc) || doc.content.some(wordsOf) && !by) return null;
  return aside ? swappedIn({ ...unasked(values), ...aside }) : by ? fresh(values) : null;
}
/** Local submission prepares the visible next input; the outbox still retains the original body until admission. */
export const submitted = (values: Values, requestId: string): Values => ({ ...values, phase: 'prepared', requestId });
/** Admission leaves the current input's remaining labels, with what was seen; it never restores the sent labels. */
export function afterSend(values: Values, remaining: Document): Values {
  return { doc: JSON.stringify(contextLabels(remaining)), phase: 'prepared', seen: values.seen ?? '', seenProject: values.seenProject ?? '', requestId: crypto.randomUUID() };
}
/**
 * Task recipients remain the context for the next message, including when it was already being written; so does the
 * automation badge left in it.
 */
function contextLabels(current: Document): Document {
  const labels = [...new Map(inlines(current).flatMap(node => node.type === 'taskLabel' ? [[node.attrs.id, node.attrs] as const] : [])).values()];
  const automation = inlines(current).find(node => node.type === 'automationLabel');
  const doc = labelsDocument(labels);
  return automation ? { type: 'doc', content: [{ type: 'paragraph', content: [automation, ...doc.content[0]!.content ?? []] }] } : doc;
}
/**
 * The screen names the automation the input is about (one opened). With nothing of the person's in the draft, the badge
 * is all it holds, and it stays prepared, so the next opening takes its place. With their words, only a press for that
 * automation (`pressed`) puts its badge in place of another; an opening leaves what they are writing addressed as it
 * is. Null when nothing changes.
 */
export function badged(values: Values, badge: Parameters<typeof aboutAutomation>[1], pressed = false): Values | null {
  if (composing(values) && !emptied(values))
    return pressed ? edited(values, current => aboutAutomation(current, badge))?.values ?? null : null;
  const doc = JSON.stringify(aboutAutomation(emptyDocument(), badge));
  if (!written(values) && values.doc === doc) return null;
  const { readerDraftTask: _task, readerDraftTurn: _turn, ...rest } = unasked(values);
  return { ...rest, phase: 'prepared', doc };
}
/**
 * The screen shows no automation but `kept` (an automation's ID, or null for none): a draft holding only another's
 * badge, nothing written beside it, is empty again. Words keep their badge.
 */
export function unbadged(values: Values, kept: string | null): Values | null {
  const left = inlines(draftDocument(values)).filter(node => node.type !== 'hardBreak' && (node.type !== 'text' || node.text.trim()));
  if (!left.length || !left.every(node => node.type === 'automationLabel' && node.attrs.id !== kept)) return null;
  return { ...unasked(values), phase: 'prepared', doc: JSON.stringify(filterDocument(draftDocument(values), (node: Inline) => node.type !== 'automationLabel')) };
}
/**
 * A refused send back in its input: its own words and labels, composing; what the screen has seen since stays. A request
 * that comes back as put in is put in once more.
 */
export function restored(sent: Values, input: Values): Values {
  const back: Values = { ...sent, phase: 'composing', seen: input.seen ?? '', seenProject: input.seenProject ?? '' };
  return askedAsPut(sent, draftDocument(sent)) === null ? back : swappedIn(back);
}

function seedDocument(seed: Seed): Document {
  return seed.kind === 'automation' ? aboutAutomation(emptyDocument(), { id: seed.id, name: seed.title, run: seed.run }) : labelsDocument([seed]);
}
function labelsDocument(tasks: readonly TaskSeed[]): Document {
  if (!tasks.length) return emptyDocument();
  return { type: 'doc', content: [{ type: 'paragraph', content: tasks.map(task => taskLabel(task)) }] };
}
