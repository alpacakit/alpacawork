import { poseOf, type Box, type Sample } from "./answer-cue-motion";

/** How a card or a chip looks: what the flying shape takes from each end. */
export type Look = { size: { width: number; height: number }; tokens: [string, string][]; ground: string; background: string; border: string; radius: number; content: Node[]; padding: string; gap: string; weight: string; color: string; layout: Partial<CSSStyleDeclaration> };
/** The first solid colour behind an element: what a see-through background (a chosen card's tint) lies on. */
function groundOf(element: Element | null): string {
  for (let at = element; at; at = at.parentElement) {
    const colour = getComputedStyle(at).backgroundColor;
    if (colour && colour !== "transparent" && !/rgba\(.*,\s*0\)$/.test(colour)) return colour;
  }
  return "var(--lit)";
}
/**
 * The custom properties an element's place gives it (a held task's grey turn, say), as they differ from the body's.
 * A copy appended to the body carries them, so its words and edges keep the colours they had where they were.
 */
function tokensOf(style: CSSStyleDeclaration): [string, string][] {
  const body = getComputedStyle(document.body);
  return [...style].filter(name => name.startsWith("--") && style.getPropertyValue(name) !== body.getPropertyValue(name))
    .map(name => [name, style.getPropertyValue(name)]);
}
const carry = (element: HTMLElement, tokens: [string, string][]) => { for (const [name, value] of tokens) element.style.setProperty(name, value); };
export function lookOf(element: HTMLElement): Look {
  const style = getComputedStyle(element), box = element.getBoundingClientRect();
  return { size: { width: box.width, height: box.height }, tokens: tokensOf(style), ground: groundOf(element.parentElement), background: style.backgroundColor, border: style.borderTopColor, radius: Number.parseFloat(style.borderTopLeftRadius) || 0,
    content: [...element.cloneNode(true).childNodes], padding: `0 ${style.paddingRight} 0 ${style.paddingLeft}`, gap: style.columnGap, weight: style.fontWeight, color: style.color,
    layout: { width: `${box.width - parseFloat(style.borderLeftWidth) - parseFloat(style.borderRightWidth)}px`,
      height: `${box.height - parseFloat(style.borderTopWidth) - parseFloat(style.borderBottomWidth)}px`, boxSizing: 'border-box',
      padding: style.padding, display: style.display, alignItems: style.alignItems, justifyContent: style.justifyContent,
      whiteSpace: style.whiteSpace, overflowWrap: style.overflowWrap, wordBreak: style.wordBreak, hyphens: style.hyphens, lineHeight: style.lineHeight, textAlign: style.textAlign, fontSize: style.fontSize,
      fontFamily: style.fontFamily, letterSpacing: style.letterSpacing, flexDirection: style.flexDirection, flexWrap: style.flexWrap } };
}
export const boxOf = (element: Element): Box => { const r = element.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2, width: r.width, height: r.height }; };

/**
 * The shape that flies, built so the compositor can move it on its own: every part is a fixed size and only moves,
 * scales and fades. Two surfaces, the chip's (opaque, below) and the card's (fading above it), scale between the two
 * ends; the words ride above them in a clip that scales with the shape, scaled back so they never stretch.
 */
export function shapeOf(key: string, card: Look, chip: Look) {
  const part = (parent: HTMLElement, style: Partial<CSSStyleDeclaration> = {}) => {
    const element = document.createElement("div");
    Object.assign(element.style, { position: "absolute", left: "0px", top: "0px", transformOrigin: "0 0", willChange: "transform, opacity" }, style);
    parent.append(element);
    return element;
  };
  const shape = document.createElement("div");
  shape.setAttribute("aria-hidden", "true");
  shape.dataset.cueCopy = key;
  shape.inert = true;
  shape.className = "text-sm";
  Object.assign(shape.style, { position: "fixed", left: "0px", top: "0px", zIndex: "26", pointerEvents: "none", willChange: "transform, opacity" });
  // The one shadow (styles.css), shown as much as the shape has lifted.
  const shadow = part(shape);
  shadow.className = "shadow-float";
  const surface = { borderStyle: "solid", borderWidth: "1px", boxSizing: "border-box", backgroundColor: "var(--lit)" };
  const parts = { shape, shadow, chip: part(shape, surface), card: part(shape, surface), clip: part(shape, { overflow: "hidden" }) };
  const words = part(parts.clip);
  const layer = (look: Look, fixed = false) => {
    const element = part(words, { left: "1px", top: "1px", display: "flex", alignItems: "center", whiteSpace: "nowrap",
      padding: look.padding, columnGap: look.gap, fontWeight: look.weight, color: look.color });
    if (fixed) Object.assign(element.style, look.layout);
    carry(element, look.tokens);
    element.append(...look.content.map(node => node.cloneNode(true)));
    return element;
  };
  const view = { shape, parts: { ...parts, words, cardWords: layer(card, true), chipWords: layer(chip) }, looks: { card, chip }, flight: [] as Animation[] };
  dress(view);
  document.body.append(shape);
  return view;
}
export type Shape = ReturnType<typeof shapeOf>;

/** The parts' fixed sizes and colours: each surface is its own end's, so it is exact where it lands. */
function dress({ parts, looks: { card, chip } }: Shape) {
  const paint = (element: HTMLElement, look: Look, radius: number) => Object.assign(element.style, {
    width: `${look.size.width}px`, height: `${look.size.height}px`, borderRadius: `${radius}px`, borderColor: look.border,
    backgroundImage: `linear-gradient(${look.background}, ${look.background}), linear-gradient(${look.ground}, ${look.ground})` });
  const chipRadius = Math.min(chip.radius, chip.size.height / 2), sizes = sizesOf(card, chip);
  paint(parts.card, card, card.radius);
  paint(parts.chip, chip, chipRadius);
  Object.assign(parts.shadow.style, { width: `${sizes.shadow.width}px`, height: `${sizes.shadow.height}px`, borderRadius: `${(card.radius + chipRadius) / 2}px` });
  Object.assign(parts.clip.style, { width: `${card.size.width}px`, height: `${card.size.height}px` });
  Object.assign(parts.chipWords.style, { height: `${chip.size.height - 2}px` });
}
const sizesOf = (card: Look, chip: Look) => ({ card: card.size, chip: chip.size,
  shadow: { width: (card.size.width + chip.size.width) / 2, height: (card.size.height + chip.size.height) / 2 } });

/**
 * Hand the rest of the flight to the compositor for `span` ms. It replaces the flight before it in the same task, so
 * no frame shows the parts at rest. From `start` (timeline time) when it continues a flight already on screen; with
 * none, it holds its first pose until it is started.
 */
export function fly(view: Shape, samples: Sample[], start: number | null, span: number) {
  const poses = samples.map(sample => poseOf(sizesOf(view.looks.card, view.looks.chip), sample));
  for (const animation of view.flight) animation.cancel();
  view.flight = (Object.keys(view.parts) as (keyof Shape["parts"])[]).map(name => {
    const animation = view.parts[name].animate(poses.map(pose => pose[name]), { duration: Math.max(1, span), fill: "forwards", easing: "linear" });
    if (start === null) animation.pause(); else animation.startTime = start;
    return animation;
  });
}

/**
 * A still copy of the chip being replaced, where it is, above the hidden chip. The copy sits in a holder of its own: a
 * chip's face is a `label-line`, and as a child of the body it would change a property the whole page inherits
 * (parts.css), which WebKit restyles the page for, about 50 ms, when the copy comes and when it goes.
 */
export function stillOf(face: HTMLElement, key: string) {
  const copy = face.cloneNode(true) as HTMLElement;
  carry(copy, tokensOf(getComputedStyle(face)));
  copy.style.margin = "0";
  const holder = document.createElement("div");
  holder.setAttribute("aria-hidden", "true");
  holder.dataset.cueLeaving = key;
  holder.inert = true;
  const box = face.getBoundingClientRect();
  Object.assign(holder.style, { position: "fixed", left: "0px", top: "0px", display: "flex", zIndex: "25", pointerEvents: "none",
    transform: `translate3d(${box.left}px, ${box.top}px, 0)` });
  holder.append(copy);
  document.body.append(holder);
  return holder;
}

/** Replace the chip's words and measured look without replacing the travelling shape. */
export function become(view: Shape, face: HTMLElement) {
  const chip = lookOf(face), words = view.parts.chipWords;
  for (const [name] of view.looks.chip.tokens) words.style.removeProperty(name);
  view.looks.chip = chip;
  carry(words, chip.tokens);
  Object.assign(words.style, { padding: chip.padding, columnGap: chip.gap, fontWeight: chip.weight, color: chip.color });
  words.replaceChildren(...chip.content.map(node => node.cloneNode(true)));
  dress(view);
}
