import { expect, test } from "vitest";
import { deskFromStep, defaultLayout, shownAt, type DeskStep, type TaskTabs } from "../src/features/inbox/desk-layout";
import { readNavigation, writeNavigation } from "../src/state/bootstrap";
import { isStep } from "../src/state/history-step";
import { screenNavigation, type Navigation } from "../src/state/view-store";
import { tree, screenData, narrowScreen } from "./fixtures";

test("changing a list or selected tab takes a step; closing and arranging replace it", () => {
  const reader = { ...screenNavigation(), task: "T1" };
  const url = new URL("https://example.test/?task=T1");
  const from: DeskStep = { task: "T1", items: [], shown: { "right.top": "overview" } };
  const to: DeskStep = { ...from, shown: { "right.top": "file:readme.md" } };
  expect(isStep(reader, reader, url, url, undefined, from, to)).toBe(true);
  expect(isStep(reader, reader, url, url, "over", from, to)).toBe(false);
  expect(isStep(reader, { ...reader, list: "other" }, url, new URL(url + "&list=other"))).toBe(true);
  const phone = narrowScreen(true);
  try {
    const first = { ...reader, view: "T1/one.md" }, second = { ...reader, view: "T1/two.md" };
    expect(isStep(first, second, new URL(url + "&view=T1/one.md"), new URL(url + "&view=T1/two.md"))).toBe(true);
  } finally { phone.restore(); }
});

test("a desk entry restores its choices at current placements and reopens its missing tabs", () => {
  const layout = defaultLayout();
  const notes = { kind: "file", path: "notes.md" } as const;
  const deliverable = { kind: "deliverable", deliverableId: "D1" } as const;
  const current: TaskTabs = { open: [{ id: "file:notes.md", ref: notes, at: "center.top", lastUsed: 2 }], shown: {} };
  const step: DeskStep = {
    task: "T1",
    items: [{ ref: notes, at: "right.bottom" }, { ref: deliverable, at: "right.top" }],
    shown: { "right.bottom": "file:notes.md", "right.top": "overview" },
  };
  const options = { rightVisible: true };
  const restored = deskFromStep(layout, current, step, null, options);
  expect(shownAt(layout, restored, "center.top")?.ref).toEqual(notes);
  expect(shownAt(layout, restored, "right.top")?.id).toBe("overview");
  expect(restored.open.map(tab => tab.ref)).toContainEqual(deliverable);
  expect(shownAt(layout, deskFromStep(layout, current, step, deliverable, options), "right.top")?.ref).toEqual(deliverable);
});

test("the other tasks list survives a URL round trip, including under an analysis drill-down", () => {
  const { info } = screenData(tree());
  const read = (url: URL): Navigation => readNavigation(url, { byId: new Map() } as Parameters<typeof readNavigation>[1],
    info.root, info.projects, new Set());
  for (const search of ["?list=other", "?face=analysis&list=finished&list=other"]) {
    const url = new URL(search, "https://example.test/");
    const navigation = read(url);
    expect(navigation.list).toBe("other");
    expect(writeNavigation(new URL(url.origin), navigation).href).toBe(url.href);
    expect(read(writeNavigation(new URL(url.origin), navigation))).toEqual(navigation);
  }
});
