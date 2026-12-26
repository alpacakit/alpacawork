import { beforeAll, expect, test } from "vitest";
import { renderHook } from "@testing-library/react";
import { i18n, startI18n } from "@alpacawork/i18n";
import { useDraftStatus } from "../src/components/settings/SettingsActions";

beforeAll(async () => { startI18n(); await i18n.changeLanguage("en"); });

test("the save row names what is unsaved, counts what it has no room for, and gives way to a refusal", () => {
  const status = renderHook(() => useDraftStatus()).result.current;
  const changed = ["Name", "Color", "Policy", "Fields", "Location", "Summary"];
  expect(status({ saving: false, changed: changed.slice(0, 2) })).toMatch(/Name.*Color/);
  const many = status({ saving: false, changed });
  expect(many).toMatch(/Name.*Color.*Policy.*Fields.*2/);
  expect(many).not.toContain("Location");
  // Two changes to one part are one name, and long names leave room for the count.
  expect(status({ saving: false, changed: ["Color", "Color"] })).toBe(status({ saving: false, changed: ["Color"] }));
  expect(status({ saving: false, changed: ["Longest name ".repeat(4), "Policy"] })).toMatch(/Longest.*1/);
  expect(status({ saving: false, silent: true, changed })).toBe("");
});
