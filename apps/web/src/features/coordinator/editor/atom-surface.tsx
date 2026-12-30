import { createElement, type ComponentType } from 'react';
import { ReactRenderer, type Editor } from '@tiptap/react';
import type { NodeViewRendererProps } from '@tiptap/core';
import type { Node as PMNode } from '@tiptap/pm/model';
import type { EditorView, NodeView } from '@tiptap/pm/view';
import { createLabelSlot, DRAFT_HINT_CLASS, LABEL_FACE_CLASS, layoutAtomLayer } from './editor-surface';

export type LabelProps = Pick<NodeViewRendererProps, 'editor' | 'node' | 'getPos'>;
type FaceProps = LabelProps & { component: ComponentType<LabelProps> };
function Face({ component, ...props }: FaceProps) {
  return <>{createElement(component, props)}<span data-label-baseline aria-hidden="true" style={{ display: 'inline-block', width: 0, height: 0 }} /></>;
}

type Entry = { slot: HTMLImageElement; face: HTMLElement; getPos: LabelProps['getPos']; node: PMNode };
const surfaces = new WeakMap<Editor, AtomSurface>();

/** The editor's one owner of native atom slots and their faces outside the editable DOM. */
class AtomSurface {
  private entries = new Set<Entry>();
  private layer: HTMLElement | null = null;
  private sizes: ResizeObserver | null = null;
  private changes: MutationObserver | null = null;
  private pending: number | null = null;
  private hint: HTMLElement | null = null;
  private hostWindow: Window | null = null;

  constructor(private view: EditorView) {}

  add(entry: Entry) {
    this.entries.add(entry);
    this.layer?.append(entry.face);
    this.sizes?.observe(entry.face);
    this.schedule();
    return () => {
      this.entries.delete(entry);
      this.sizes?.unobserve(entry.face);
      entry.face.remove();
      this.schedule();
    };
  }

  connect(layer: HTMLElement) {
    this.disconnect();
    this.layer = layer;
    this.hostWindow = layer.ownerDocument.defaultView;
    for (const entry of this.entries) layer.append(entry.face);
    this.hint = layer.ownerDocument.createElement('span');
    this.hint.className = DRAFT_HINT_CLASS;
    this.hint.hidden = true;
    layer.append(this.hint);
    this.sizes = new ResizeObserver(this.schedule);
    this.sizes.observe(this.view.dom);
    for (const entry of this.entries) this.sizes.observe(entry.face);
    // React draws a face's content after its slot is in the text. Aligning in that same turn, before the paint, keeps
    // an unsized slot from being shown for a frame with its label out of place.
    this.changes = new MutationObserver(() => this.measure());
    this.changes.observe(layer, { childList: true, characterData: true, subtree: true, attributes: true, attributeFilter: ['class'] });
    this.hostWindow?.addEventListener('resize', this.schedule);
    this.measure();
    return () => this.disconnect();
  }

  disconnect() {
    const window = this.hostWindow;
    if (this.pending !== null) window?.cancelAnimationFrame(this.pending);
    this.pending = null;
    this.sizes?.disconnect(); this.sizes = null;
    this.changes?.disconnect(); this.changes = null;
    window?.removeEventListener('resize', this.schedule);
    this.hint?.remove(); this.hint = null;
    this.layer = null;
    this.hostWindow = null;
  }

  schedule = () => {
    if (!this.layer || this.pending !== null) return;
    this.pending = this.hostWindow!.requestAnimationFrame(() => {
      this.pending = null;
      this.measure();
    });
  };

  private measure() {
    const layer = this.layer;
    if (!layer || !layer.isConnected || this.view.isDestroyed) return;
    const hintSlot = this.view.dom.querySelector<HTMLElement>('[data-draft-hint]');
    const entries = [...this.entries].sort((a, b) => (a.getPos() ?? 0) - (b.getPos() ?? 0));
    layoutAtomLayer({
      editableRoot: this.view.dom,
      layer,
      entries,
      hint: this.hint,
      hintSlot,
      hintText: hintSlot?.getAttribute('data-draft-hint') ?? null,
      reorderFaces: true,
    });
  }
}

export function atomSurface(editor: Editor, view = editor.view) {
  let surface = surfaces.get(editor);
  if (!surface) { surface = new AtomSurface(view); surfaces.set(editor, surface); }
  return surface;
}

export function labelView(component: ComponentType<LabelProps>, text: (node: PMNode) => string) {
  return (props: NodeViewRendererProps): NodeView => {
    const { editor, view, getPos } = props;
    const surface = atomSurface(editor, view);
    const slot = createLabelSlot(view.dom.ownerDocument, props.node.type.name, text(props.node));
    const renderer = new ReactRenderer(Face, { editor, as: 'span', props: { component, editor, node: props.node, getPos },
      className: LABEL_FACE_CLASS });
    renderer.element.dataset.labelFace = '';
    renderer.element.style.whiteSpace = 'normal';
    const entry: Entry = { slot, face: renderer.element, node: props.node, getPos };
    const remove = surface.add(entry);
    return {
      dom: slot,
      update(node) {
        if (node.type !== entry.node.type) return false;
        entry.node = node;
        slot.setAttribute('aria-label', text(node));
        renderer.updateProps({ node });
        surface.schedule();
        return true;
      },
      ignoreMutation: mutation => mutation.type !== 'selection',
      destroy: () => { remove(); renderer.destroy(); },
    };
  };
}
