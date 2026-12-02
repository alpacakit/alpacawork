import { expect, test } from "vitest";
import type { TFunction } from "i18next";
import { inputPlaceholder, type LabelKind } from "../src/features/coordinator/editor/placeholder";
import type { Document } from "../src/features/coordinator/editor/document";

// The hint is told by its key: which case the draft is in, not the words of any language.
const t = ((key: string, params?: { id?: string }) => params?.id ? `${key}(${params.id})` : key) as unknown as TFunction<"ui">;
const labelled = (...ids: string[]): Document => ({ type: "doc", content: [{ type: "paragraph",
  content: ids.map(id => ({ type: "taskLabel", attrs: { id, title: `title ${id}` } })) }] } as Document);
const kinds: Record<string, LabelKind> = { P1: "project", T5: "finished", T3: "task" };
const kindOf = (id: string) => kinds[id] ?? "task";

test("a finished task's label says that more words continue it; other labels keep their hints", () => {
  expect(inputPlaceholder(labelled("T5"), t, kindOf)).toBe("ui:input.placeholderContinue");
  expect(inputPlaceholder(labelled("T3"), t, kindOf)).toBe("ui:input.placeholderTask(T3)");
  expect(inputPlaceholder(labelled("P1"), t, kindOf)).toBe("ui:input.placeholderProject");
  expect(inputPlaceholder(labelled("T5", "T3"), t, kindOf)).toBe("ui:input.placeholderTasks(T5)");
});
