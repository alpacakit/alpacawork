import { describe, expect, it } from "vitest";
import { render } from "@testing-library/react";
import { i18n, startI18n } from "@alpacawork/i18n";
import { I18nextProvider } from "react-i18next";
import { Sentences } from "@/components/ui/sentences";

describe("Sentences", () => {
  it("sets the words marked bold in bold, inside their own sentence, whatever ends it", () => {
    const { container } = render(<p><Sentences words="This is the only box. <b>Every request goes here.</b> The coordinator receives it." /></p>);
    expect([...container.querySelectorAll("p > span")].map(sentence => sentence.textContent))
      .toEqual(["This is the only box.", "Every request goes here.", "The coordinator receives it."]);
    expect([...container.querySelectorAll("strong")].map(bold => bold.textContent)).toEqual(["Every request goes here."]);
    expect(container.textContent).not.toContain("<b>");
  });

  it("ends no sentence at a mark inside a name or a number", () => {
    const { container } = render(<p><Sentences words="Update AGENTS.md or skills. It takes 1.5 hours... Ready?" /></p>);
    expect([...container.querySelectorAll("p > span")].map(sentence => sentence.textContent))
      .toEqual(["Update AGENTS.md or skills.", "It takes 1.5 hours...", "Ready?"]);
  });

  it("lets a Chinese line break only between words, never leaving a mark at the wrong end", async () => {
    if (!i18n.isInitialized) startI18n();
    const chineseUi = i18n.cloneInstance();
    await chineseUi.changeLanguage("zh-CN");
    const words = "在设置的“方针”里登记，以后<b>所有智能体</b>都会读。";
    const { container } = render(<I18nextProvider i18n={chineseUi}><p><Sentences words={words} /></p></I18nextProvider>);
    const sentence = container.querySelector<HTMLElement>("p > span")!;
    expect(sentence.className).toContain("[word-break:keep-all]");
    // What stands between two places a line may break, the bold mark's inside included.
    const runs: string[] = [""];
    const walk = document.createTreeWalker(sentence);
    for (let node = walk.nextNode(); node; node = walk.nextNode())
      if (node.nodeName === "WBR") runs.push(""); else if (node.nodeType === Node.TEXT_NODE) runs.push(runs.pop() + node.textContent!);
    expect(runs.join("")).toBe(words.replace(/<\/?b>/g, ""));
    const between = new Set([...new Intl.Segmenter("zh-CN", { granularity: "word" }).segment(runs.join(""))].map(part => part.index));
    let offset = 0;
    for (const run of runs.slice(0, -1)) expect(between).toContain(offset += run.length);
    expect(runs.length).toBeGreaterThan(5);
    expect(runs.filter(run => /^[，。”]/.test(run) || /[“]$/.test(run))).toEqual([]);
  });

  it("keeps a short name in quotes on one line, and lets a longer quotation break", async () => {
    const { container } = render(<p><Sentences words={'Turn on "Show How to use in the menu" there. It works in “Sample Project”. Say “Tell me what moved forward and what is left today”.'} /></p>);
    expect(container.textContent).toBe('Turn on "Show\u00a0How\u00a0to\u00a0use\u00a0in\u00a0the\u00a0menu" there. It works in “Sample\u00a0Project”. Say “Tell me what moved forward and what is left today”.');
    if (!i18n.isInitialized) startI18n();
    const chineseUi = i18n.cloneInstance();
    await chineseUi.changeLanguage("zh-CN");
    const chinese = render(<I18nextProvider i18n={chineseUi}><p><Sentences words="可在“菜单中显示使用方法”中重新显示。" /></p></I18nextProvider>);
    expect(chinese.container.innerHTML).toContain("“菜单中显示使用方法”");
  });

  it("keeps the kana that ends a phrase on the line of the quote or the Latin word before it in Japanese", async () => {
    if (!i18n.isInitialized) startI18n();
    const japaneseUi = i18n.cloneInstance();
    await japaneseUi.changeLanguage("ja");
    const { container } = render(<I18nextProvider i18n={japaneseUi}><p><Sentences words="「方針」に書けば、<b>どの AI も守ります。</b>" /></p></I18nextProvider>);
    expect(container.textContent).toBe("「方針」\u2060に書けば、どの AI\u00a0も守ります。");
    const title = render(<I18nextProvider i18n={japaneseUi}><p><Sentences words="alpacawork へようこそ" /></p></I18nextProvider>);
    expect(title.container.textContent).toBe("alpacawork へようこそ");
  });
});
