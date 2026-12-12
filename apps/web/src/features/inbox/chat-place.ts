import { useLayoutEffect } from "react";
import "./chat-place.css";

/** The coordinator keeps one composer and conversation across folds and pop-outs.
 * Position them over the slots reserved by the left column. */
export function useChatSlots(ready: boolean) {
  useLayoutEffect(() => {
    if (!ready) return;
    const page = document.querySelector<HTMLElement>("[data-inbox]");
    const chat = page?.querySelector<HTMLElement>('[data-chat-slot="chat"]');
    const input = page?.querySelector<HTMLElement>('[data-chat-slot="input"]');
    if (!page || !chat || !input) return;

    let card: HTMLElement | null;
    const write = () => {
      const height = card?.getBoundingClientRect().height;
      const composer = input.getBoundingClientRect();
      const panel = chat.getBoundingClientRect();
      const set = (name: string, size: number) => page.style.setProperty(name, size + "px");
      if (height) set("--inbox-input-height", Math.ceil(height));
      set("--slot-input-left", composer.left);
      set("--slot-input-width", composer.width);
      set("--slot-input-bottom", innerHeight - composer.bottom);
      set("--slot-chat-left", panel.left);
      set("--slot-chat-width", panel.width);
      set("--slot-chat-top", panel.top);
      set("--slot-chat-height", panel.height);
    };
    const sizes = new ResizeObserver(write);
    sizes.observe(chat);
    sizes.observe(input);
    sizes.observe(page);
    const main = page.querySelector("main");
    if (main) sizes.observe(main);
    const watchCard = () => {
      const next = page.querySelector<HTMLElement>(":scope > [data-coordinator-card]");
      if (card === next) return;
      if (card) sizes.unobserve(card);
      card = next;
      if (card) sizes.observe(card);
      write();
    };
    const added = new MutationObserver(watchCard);
    added.observe(page, { childList: true });
    watchCard();
    return () => { sizes.disconnect(); added.disconnect(); };
  }, [ready]);
}
