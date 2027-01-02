import { afterEach, beforeAll, beforeEach, expect, test, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { i18n, startI18n } from '@alpacawork/i18n';
import { SAMPLE_PROJECT_NAME } from '@alpacawork/contract';
import { ProjectMenu } from '../src/features/chrome/ProjectMenu';
import { howItWorksShown } from '../src/features/chrome/how-it-works';
import { Course } from '../src/features/course/Course';
import { courseState, foldCourse, openCourse, showApp, useCourse } from '../src/features/course/course-state';
import { CourseRoom } from '../src/features/course/course-surface';
import { GeneralSettingsTab } from '../src/features/panels/PersonalSettingsTab';
import { queryClient } from '../src/data/query-client';
import { receiveFullIndex } from '../src/data/resources';
import { GUIDES } from '../src/features/guide/guides';
import { NextSteps } from '../src/features/guide/learn';
import { going, guideStage, lastPutAside, putWalkthroughAside, startGuide } from '../src/features/guide/guide-state';
import { useToasts } from '../src/lib/notify';
import { namesPlace } from '../src/state/resume';
import { appCovered, escapeLayerOver, ESCAPE_LAYER } from '../src/lib/escape-layer';
import { openSettings, useDialogStore } from '../src/state/dialog-store';
import { useViewStore } from '../src/state/view-store';
import { indexOf, project, screenData, tree, TestWorkspace } from './fixtures';

const stageOf = (id: string) => guideStage(GUIDES.find(guide => guide.id === id)!);
const at = (selector: string) => document.querySelector<HTMLElement>(selector);
const press = (selector: string) => fireEvent.click(at(selector)!);
const Open = () => { const state = useCourse(); return state && <Course state={state} />; };
const sampleTree = (...others: string[]) =>
  tree({ tasks: [SAMPLE_PROJECT_NAME, ...others].map((title, index) => project({ id: `P${index + 1}00`, title })) });
const sample = (...others: string[]) => screenData(sampleTree(...others));

beforeAll(() => startI18n());
beforeEach(() => { queryClient.clear(); receiveFullIndex(queryClient, indexOf(sampleTree())); });
afterEach(() => {
  cleanup();
  howItWorksShown.set(true);
  courseState.set(null);
  lastPutAside.set('');
  for (const guide of GUIDES) guideStage(guide).set(null);
  useToasts.setState(useToasts.getInitialState());
  useDialogStore.setState(useDialogStore.getInitialState());
});

test('the menu offers How to use until settings hides it, and settings still opens it', () => {
  const t = i18n.getFixedT('en');
  render(<TestWorkspace><ProjectMenu /><GeneralSettingsTab /></TestWorkspace>);
  const row = () => at('[data-bar-menu-how-it-works]');
  press('[data-project-trigger]');
  expect(row()).not.toBeNull();
  fireEvent.click(screen.getByRole('switch', { name: t('panels:settings.personal.howItWorks') }));
  expect(howItWorksShown.get()).toBe(false);
  expect(row()).toBeNull();
});

test('it opens at the next step the empty screen offers: the one after the last cleared, not one passed over', () => {
  for (const id of ['snippet', 'checks']) stageOf(id).set({ stage: 'done', read: true });
  render(<TestWorkspace data={sample()}><NextSteps /><Open /></TestWorkspace>);
  expect(at('[data-course-contents]')).toBeNull();
  act(() => openCourse());
  expect(at('[data-next-steps] [data-how-to-row]')!.dataset.howToRow).toBe('model');
  expect(at('[data-course-page]')!.dataset.coursePage).toBe('model');
  expect(at('[data-course-item="model"]')!.getAttribute('aria-current')).toBe('page');
});

test('what was left partway is offered next as such, not as something new', () => {
  stageOf('snippet').set({ stage: 'done', read: true });
  render(<TestWorkspace data={sample()}><NextSteps /></TestWorkspace>);
  const note = () => at('[data-how-to-minutes]')!.textContent;
  const id = at('[data-how-to-row]')!.dataset.howToRow!;
  const fresh = note();
  act(() => { startGuide(id); putWalkthroughAside(); });
  expect(at('[data-how-to-row]')!.dataset.howToRow).toBe(id);
  expect(note()).toBe(i18n.t('chrome:course.paused'));
  expect(note()).not.toBe(fresh);
});

test('trying a page starts its walkthrough in the app, with the contents still beside it', () => {
  render(<TestWorkspace data={sample()}><Open /></TestWorkspace>);
  act(() => openCourse('policy'));
  press('[data-course-page] [data-how-to-action]');
  expect(going(stageOf('policy').get())).not.toBeNull();
  expect(at('[data-course-page]')).toBeNull();
  expect(at('[data-course-item="policy"]')!.getAttribute('aria-current')).toBe('page');
});

test('back in the app with nothing being tried, no item stands as the place the person is at', () => {
  render(<TestWorkspace data={sample()}><Open /></TestWorkspace>);
  act(() => openCourse('policy'));
  act(() => showApp());
  expect(at('[data-course-item="policy"]')).not.toBeNull();
  expect(at('[data-course-contents] [aria-current]')).toBeNull();
});

test('Escape leaves the page for the app, and folding keeps a way back', async () => {
  render(<TestWorkspace data={sample()}><Open /></TestWorkspace>);
  act(() => openCourse('policy'));
  fireEvent.keyDown(document.body, { key: 'Escape' });
  expect(at('[data-course-page]')).toBeNull();
  await vi.waitFor(() => expect(document.activeElement).toBe(at('[data-course-item="policy"]')));
  press('[data-course-fold]');
  expect(at('[data-course-contents]')).toBeNull();
  press('[data-course-unfold]');
  expect(at('[data-course-contents]')).not.toBeNull();
});

test('closing says where it opens from again, only while the menu offers it, and can be taken back', () => {
  const t = i18n.getFixedT('en');
  render(<TestWorkspace data={sample()}><Open /></TestWorkspace>);
  act(() => openCourse('policy'));
  press('[data-course-close]');
  expect(at('[data-course-contents]')).toBeNull();
  const [said] = useToasts.getState().toasts;
  expect(said).toMatchObject({ text: t('chrome:course.closed'), detail: t('chrome:course.closedDetail') });
  act(() => said!.action!.run());
  expect(at('[data-course-page]')!.dataset.coursePage).toBe('policy');
  expect(useToasts.getState().toasts).toEqual([]);
  act(() => howItWorksShown.set(false));
  press('[data-course-close]');
  expect(useToasts.getState().toasts[0]!.detail).toBeUndefined();
});

test('taking what was tried to a project of their own asks for it, or first makes one where the sample is the only one', () => {
  stageOf('policy').set({ stage: 'done', read: true });
  const openProject = vi.fn();
  useDialogStore.setState({ openProject });
  const taken = (...others: string[]) => {
    const { unmount } = render(<TestWorkspace data={sample(...others)}><Open /></TestWorkspace>);
    act(() => openCourse());
    press('[data-course-item="own"]');
    unmount();
    return openProject.mock.calls.splice(0).length;
  };
  expect(taken()).toBe(1);
  expect(taken('Mine')).toBe(0);
});

test('the last words of a walkthrough stand beside the row it goes on to, whichever page was read meanwhile', () => {
  render(<TestWorkspace data={sample()}><Open /></TestWorkspace>);
  act(() => { openCourse('automation'); showApp(); stageOf('snippet').set({ stage: 'started', at: 1, seen: [], cursor: 'snippet-end', read: true }); });
  expect([...document.querySelectorAll<HTMLElement>('[data-course-place]')].map(each => each.dataset.courseItem)).toEqual(['policy']);
  act(() => stageOf('snippet').set({ stage: 'done', read: true }));
  expect(at('[data-course-place]')!.dataset.courseItem).toBe('automation');
});

test('the policy and the models open in the settings of the project in view, where what was tried stands, and in those of all with none in view', () => {
  const openProject = vi.fn(), shown = () => useDialogStore.getState().settings;
  useDialogStore.setState({ openProject });
  for (const id of ['policy', 'model']) stageOf(id).set({ stage: 'done', read: true });
  const opened = (page: string, ...others: string[]) => {
    const { unmount } = render(<TestWorkspace data={sample(...others)}><Open /></TestWorkspace>);
    act(() => openCourse(page));
    press('[data-setting-open]');
    unmount();
    return openProject.mock.calls.splice(0);
  };
  expect(opened('policy')).toEqual([['P100', 'policy']]);
  expect(opened('model')).toEqual([['P100', 'models']]);
  expect(shown()).toBeNull();
  act(() => useViewStore.setState({ project: null }));
  expect([...opened('policy', 'Mine'), ...opened('model', 'Mine')]).toEqual([]);
  expect(shown()).not.toBeNull();
});

test('closing puts the walkthrough being tried aside, and taking it back goes on with it', () => {
  render(<TestWorkspace data={sample()}><Open /></TestWorkspace>);
  act(() => openCourse('policy'));
  press('[data-course-page] [data-how-to-action]');
  const step = stageOf('policy').get();
  press('[data-course-close]');
  expect(going(stageOf('policy').get())).toBeNull();
  expect(useToasts.getState().toasts[0]!.detail).toBe(i18n.t('chrome:course.closedResume'));
  act(() => useToasts.getState().toasts[0]!.action!.run());
  expect(stageOf('policy').get()).toEqual(step);
  expect(at('[data-course-contents]')).not.toBeNull();
  // One begun meanwhile is not cut short by taking the closing back.
  press('[data-course-close]');
  act(() => startGuide('checks'));
  act(() => useToasts.getState().toasts[0]!.action!.run());
  expect([going(stageOf('policy').get()), !!going(stageOf('checks').get())]).toEqual([null, true]);
});

test('opened again after closing partway, it goes on with the walkthrough left, not with the next one', () => {
  const t = i18n.getFixedT('en');
  stageOf('policy').set({ stage: 'done', read: true });
  render(<TestWorkspace data={sample()}><Open /></TestWorkspace>);
  const noted = () => [...document.querySelectorAll<HTMLElement>('[data-course-item]:has([data-course-note])')].map(item => [item.dataset.courseItem, item.querySelector('[data-course-note]')!.textContent]);
  // One not cleared yet, then one tried again after it was cleared, with the first still partway.
  for (const id of ['checks', 'policy']) {
    act(() => openCourse(id));
    press('[data-course-page] [data-how-to-action]');
    expect(noted()).toContainEqual([id, t('chrome:course.going')]);
    // Another page looked at since is not the one left partway.
    act(() => openCourse('roles'));
    press('[data-course-close]');
    act(() => openCourse());
    expect(at('[data-course-page]')!.dataset.coursePage).toBe(id);
    expect(noted()).toContainEqual([id, t('chrome:course.paused')]);
  }
  // Gone on with, it is still the page the person is on.
  press('[data-course-page] [data-how-to-action]');
  expect(at('[data-course-contents] [aria-current]')!.dataset.courseItem).toBe('policy');
  act(() => openCourse());
  expect(at('[data-course-page]')!.dataset.coursePage).toBe('policy');
  // Read to its end, it is no longer what to go on with.
  act(() => { stageOf('policy').set({ stage: 'done', read: true }); courseState.set(null); openCourse(); });
  expect(at('[data-course-page]')!.dataset.coursePage).not.toBe('policy');
});

test('closed at the last words of a walkthrough, it is over: nothing says it goes on, and taking it back brings the words again', () => {
  const t = i18n.getFixedT('en'), guide = GUIDES.find(each => each.id === 'model')!;
  const last = { stage: 'started', at: 1, seen: ['model-ask'], cursor: guide.steps.at(-1)!.id, read: true } as const;
  render(<TestWorkspace data={sample()}><Open /></TestWorkspace>);
  const close = () => { act(() => { openCourse('model'); showApp(); stageOf('model').set(last); }); press('[data-course-close]'); return useToasts.getState().toasts[0]!; };
  expect(close().detail).toBe(t('chrome:course.closedDetail'));
  expect(stageOf('model').get()).toEqual({ stage: 'done', read: true });
  act(() => useToasts.getState().toasts[0]!.action!.run());
  expect(stageOf('model').get()).toEqual(last);
  // Another one left partway before is what it goes on with, and is said so.
  act(() => { startGuide('policy'); putWalkthroughAside(); });
  expect(close().detail).toBe(t('chrome:course.closedResume'));
  act(() => openCourse());
  expect(at('[data-course-page]')!.dataset.coursePage).toBe('policy');
});

test('a page read is over the app: its keys are held, and any move to a place in the app shows it', () => {
  render(<TestWorkspace data={sample()}><Open /></TestWorkspace>);
  const reading = () => courseState.get()?.reading;
  act(() => openCourse('policy'));
  expect(escapeLayerOver(ESCAPE_LAYER.popup - 1)).toBe(true);
  for (const move of [() => openSettings(), () => useDialogStore.getState().leaveSettings(() => {}), () => useViewStore.getState().showChanges?.({} as never)]) {
    act(() => openCourse('policy'));
    act(() => { move(); });
    expect(reading(), String(move)).toBe(false);
  }
});

test('the app is out of reach only while there is a page to read over it', () => {
  render(<TestWorkspace data={sample()}><main id="main" /><Open /></TestWorkspace>);
  const inert = () => at('#main')!.hasAttribute('inert');
  expect(inert()).toBe(false);
  act(() => openCourse('policy'));
  expect(inert()).toBe(true);
  act(() => showApp());
  expect(inert()).toBe(false);
});

test('a key of the app heard on the whole document does nothing under a page', () => {
  render(<TestWorkspace data={sample()}><main id="main" /><Open /></TestWorkspace>);
  expect(appCovered()).toBe(false);
  act(() => openCourse('policy'));
  expect(appCovered()).toBe(true);
  act(() => showApp());
  expect(appCovered()).toBe(false);
});

test('a URL that says what to show is told from the screen as it was left', () => {
  const names = (search: string) => namesPlace(new URL(`http://x/${search}`));
  expect(['', '?agent=1', '?theme=dark'].map(names)).toEqual([false, false, false]);
  expect(['?task=T1', '?settings=ai', '?face=analysis', '?project=P1', '?automation=A1', '?agent=1&q=a'].map(names)).toEqual(Array(6).fill(true));
});

test('before it has loaded, the column it will stand in is already as wide', () => {
  render(<TestWorkspace><CourseRoom /></TestWorkspace>);
  expect(at('[data-course-pane]')).toBeNull();
  act(() => openCourse('policy'));
  expect(at('[data-course-contents]')!.className).toContain('w-(--layout-course-w)');
  act(() => { showApp(); foldCourse(true); });
  expect([at('[data-course-contents]'), at('[data-course-strip]')!.className]).toEqual([null, expect.stringContaining('w-(--layout-strip-w)')]);
});

test('every page has a picture, and once tried, what it sets has a place that opens from there or is asked in the input', () => {
  const openDialog = vi.fn();
  useDialogStore.setState({ open: openDialog });
  render(<TestWorkspace data={sample()}><Open /></TestWorkspace>);
  for (const guide of GUIDES) stageOf(guide.id).set({ stage: 'done', read: true });
  for (const guide of GUIDES.filter(each => each.offer)) {
    act(() => openCourse(guide.id));
    expect(at('[data-course-page] [data-lesson-picture]')!.dataset.lessonPicture).toBe(guide.id);
    // A request sets nothing, and what the analysis page is about is read, not set.
    expect(!!at('[data-course-page] [data-setting-open]'), guide.id).toBe(!['computer', 'analysis'].includes(guide.id));
  }
  act(() => openCourse('snippet'));
  press('[data-setting-open]');
  expect(openDialog).toHaveBeenCalledWith('settings', { tab: 'snippets' });
  expect(at('[data-course-page]')).toBeNull();
  act(() => openCourse('policy'));
  press('[data-lesson-setting] [data-warm-example]');
  expect(at('[data-course-page]')).toBeNull();
});
