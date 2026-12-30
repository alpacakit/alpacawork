import { startI18n } from "@alpacawork/i18n";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { SearchInput } from "@/components/ui/search-input";

startI18n();
afterEach(cleanup);

test("Escape in the field lets go of its words first, and reaches what the field stands in only when it has none", () => {
  const onSearch = vi.fn();
  render(<><SearchInput escapeClears value="note" onSearch={onSearch} label="Search" /><button type="button">Beside</button></>);
  const field = screen.getByRole<HTMLInputElement>("searchbox"), escape = () => fireEvent.keyDown(document.activeElement!, { key: "Escape" });
  screen.getByText("Beside").focus();
  expect(escape()).toBe(true);
  expect(field.value).toBe("note");
  field.focus();
  expect(escape()).toBe(false);
  expect([field.value, onSearch.mock.lastCall, document.activeElement]).toEqual(["", [""], field]);
  expect(escape()).toBe(true);
});
