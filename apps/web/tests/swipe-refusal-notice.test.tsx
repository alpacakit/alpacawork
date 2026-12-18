import { afterEach, beforeAll, expect, test, vi } from 'vitest';
import { act, cleanup, render, waitFor } from '@testing-library/react';
import { useRef } from 'react';
import { i18n, startI18n } from '@alpacawork/i18n';
import { ReaderSwipe } from '../src/features/reader/swipe-answer';
import { useReaderSend } from '../src/features/coordinator/reader-send';
import { notify, useToasts } from '../src/lib/notify';
import { at, screenData, taskFixture, TestWorkspace, tree, userBall } from './fixtures';

beforeAll(async () => { startI18n(); await i18n.changeLanguage('en'); });
afterEach(() => { vi.restoreAllMocks(); cleanup(); for (const toast of useToasts.getState().toasts) notify.dismiss(toast.id); });

/** A failure stays until closed, so it must not keep a refused swipe silent where nothing else can say why. */
test('a refused swipe on a question not drawn says why even while another failure stays', async () => {
  const data = screenData(tree({ tasks: [taskFixture({ id: 'T1', ball: userBall('question', 'Q1', at, { questionId: 'Q1' }) })] }));
  const task = data.tasks.find(each => each.id === 'T1')!;
  useReaderSend.setState({ action: null, missing: { task: 'T1', question: 'Q1', n: '1', words: false } });
  function Reader({ enabled = false }: { enabled?: boolean }) {
    const box = useRef<HTMLElement>(null), content = useRef<HTMLDivElement>(null);
    return <TestWorkspace data={data}><aside ref={box}><div ref={content} data-area>Question folded</div>
      <ReaderSwipe task={task} box={box} reading={content} content={content} className="" enabled={enabled} /></aside></TestWorkspace>;
  }
  const view = render(<Reader />); view.rerender(<Reader enabled />);
  act(() => { notify.error('An earlier failure', { id: 'earlier' }); });
  for (const [type, x] of [['pointerdown', 40], ['pointermove', 210], ['pointerup', 220]] as const) {
    const event = new Event(type, { bubbles: true, cancelable: true });
    Object.assign(event, { pointerType: 'touch', isPrimary: true, pointerId: 1, clientX: x, clientY: 200 });
    act(() => { document.querySelector('[data-area]')!.dispatchEvent(event); });
  }
  await waitFor(() => expect(useToasts.getState().toasts.map(each => each.id)).toEqual(['earlier', 'reader-refused']));
});

test('a refused swipe clears the outer highlight ring above a bottom overlay', async () => {
  const data = screenData(tree({ tasks: [taskFixture({ id: 'T1', ball: userBall('question', 'Q1', at, { questionId: 'Q1' }) })] }));
  const task = data.tasks.find(each => each.id === 'T1')!;
  useReaderSend.setState({ action: null, missing: { task: 'T1', question: 'Q1', n: '1', words: false } });
  function Reader({ enabled = false }: { enabled?: boolean }) {
    const box = useRef<HTMLElement>(null), content = useRef<HTMLDivElement>(null);
    return <TestWorkspace data={data}>
      <aside ref={box}>
        <div ref={content} data-area>
          <section data-question="1">
            <div role="group" style={{ outlineStyle: 'solid', outlineWidth: '2px', outlineOffset: '4px' }}>
              <button type="button">Merge</button>
            </div>
            <p data-ask-hint="" />
          </section>
        </div>
        <ReaderSwipe task={task} box={box} reading={content} content={content} className="" enabled={enabled} />
      </aside>
      <div data-coordinator-pill="" />
    </TestWorkspace>;
  }
  const view = render(<Reader />); view.rerender(<Reader enabled />);
  const area = view.container.querySelector<HTMLElement>('[data-area]')!;
  const group = view.container.querySelector<HTMLElement>('[role="group"]')!;
  const choice = group.querySelector<HTMLElement>('button')!;
  const pill = view.container.querySelector<HTMLElement>('[data-coordinator-pill]')!;

  Object.defineProperty(window, 'innerHeight', { configurable: true, value: 844 });
  Object.defineProperty(area, 'scrollTop', { configurable: true, value: 100 });
  Object.defineProperty(area, 'scrollHeight', { configurable: true, value: 1200 });
  Object.defineProperty(area, 'clientHeight', { configurable: true, value: 700 });
  const scrollBy = vi.fn();
  area.scrollBy = scrollBy;
  const rect = (left: number, top: number, right: number, bottom: number) =>
    ({ left, top, right, bottom, width: right - left, height: bottom - top, x: left, y: top, toJSON() {} }) as DOMRect;
  vi.spyOn(area, 'getBoundingClientRect').mockReturnValue(rect(0, 100, 390, 800));
  vi.spyOn(group, 'getBoundingClientRect').mockReturnValue(rect(49, 600, 366, 730));
  vi.spyOn(group, 'getClientRects').mockReturnValue([rect(49, 600, 366, 730)] as unknown as DOMRectList);
  vi.spyOn(choice, 'getBoundingClientRect').mockReturnValue(rect(49, 600, 180, 644));
  vi.spyOn(choice, 'getClientRects').mockReturnValue([rect(49, 600, 180, 644)] as unknown as DOMRectList);
  vi.spyOn(pill, 'getBoundingClientRect').mockReturnValue(rect(12, 742, 130, 778));

  for (const [type, x] of [['pointerdown', 40], ['pointermove', 210], ['pointerup', 220]] as const) {
    const event = new Event(type, { bubbles: true, cancelable: true });
    Object.assign(event, { pointerType: 'touch', isPrimary: true, pointerId: 1, clientX: x, clientY: 200 });
    act(() => { area.dispatchEvent(event); });
  }
  await waitFor(() => expect(scrollBy).toHaveBeenCalled());
  // Group bottom is 730, pill top is 742 (12px gap). The 6px ring extends to 736, so clearing 12px needs 6px scroll.
  expect(scrollBy).toHaveBeenCalledWith(expect.objectContaining({ top: 6 }));
});
