import { act, cleanup, render, screen } from "@testing-library/react";
import { afterAll, afterEach, beforeAll, expect, test } from "vitest";
import { useTranslation } from "react-i18next";
import { defaultUiLocale, uiLocales } from "@alpacawork/core/ui-language";
import { activateLocale, i18n, startI18n } from "@alpacawork/i18n";

function SampleText() {
  const { t } = useTranslation(["ui", "panels"]);
  return (
    <div>
      <span data-testid="ui">{t("ui:allRead.done")}</span>
      <span data-testid="panels">{t("panels:agentSettings.add")}</span>
    </div>
  );
}

beforeAll(async () => {
  await startI18n();
  await activateLocale(defaultUiLocale);
});

afterEach(() => {
  cleanup();
});

afterAll(async () => {
  await activateLocale(defaultUiLocale);
});

test("switching locales loads and displays each locale's translated text without exposing keys", async () => {
  render(<SampleText />);
  const enUi = screen.getByTestId("ui").textContent;
  const enPanels = screen.getByTestId("panels").textContent;
  expect(enUi).toBeTruthy();
  expect(enUi).not.toContain("allRead.done");
  expect(enPanels).toBeTruthy();
  expect(enPanels).not.toContain("agentSettings.add");

  for (const locale of uiLocales) {
    if (locale === defaultUiLocale) continue;
    await act(async () => {
      await activateLocale(locale);
    });
    const uiText = screen.getByTestId("ui").textContent;
    const panelsText = screen.getByTestId("panels").textContent;
    expect(i18n.language).toBe(locale);
    expect(uiText).toBeTruthy();
    expect(uiText).not.toContain("allRead.done");
    expect(uiText).not.toBe(enUi);
    expect(panelsText).toBeTruthy();
    expect(panelsText).not.toContain("agentSettings.add");
  }
});

test("rapid locale switching settles on the latest requested locale without showing keys", async () => {
  await act(async () => {
    await activateLocale("en");
  });
  render(<SampleText />);
  const seen: string[] = [];
  const capture = () => {
    const text = screen.getByTestId("ui").textContent ?? "";
    seen.push(text);
  };
  i18n.on("languageChanged", capture);
  try {
    await act(async () => {
      const first = activateLocale("ja");
      const second = activateLocale("es");
      await Promise.all([first, second]);
    });
  } finally {
    i18n.off("languageChanged", capture);
  }
  expect(i18n.language).toBe("es");
  const finalText = screen.getByTestId("ui").textContent ?? "";
  expect(finalText).toBeTruthy();
  expect(finalText).not.toContain("allRead.done");
  for (const text of seen) {
    expect(text).toBeTruthy();
    expect(text).not.toContain("allRead.done");
  }
});

test("saved language on the document overrides the browser language hint", async () => {
  const originalLanguages = Object.getOwnPropertyDescriptor(navigator, "languages");
  const previousLanguage = document.documentElement.dataset.language;
  Object.defineProperty(navigator, "languages", { configurable: true, value: ["ja-JP", "ja"] });
  document.documentElement.dataset.language = "en";
  try {
    const started = await startI18n();
    expect(started).toBe("en");
    expect(i18n.language).toBe("en");
  } finally {
    if (previousLanguage === undefined) delete document.documentElement.dataset.language;
    else document.documentElement.dataset.language = previousLanguage;
    if (originalLanguages) Object.defineProperty(navigator, "languages", originalLanguages);
    else delete (navigator as unknown as Record<string, unknown>).languages;
  }
});
