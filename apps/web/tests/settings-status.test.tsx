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
  expect(status({ saving: false, refused: true, changed })).toBe("");
});
