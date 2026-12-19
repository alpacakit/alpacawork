import { expect, test } from "vitest";
import {
  PROJECT_HEADER_DESKTOP_ALL_FULL_MIN,
  PROJECT_HEADER_STAGE1_MIN,
  PROJECT_HEADER_STAGE2_MIN,
  resolveProjectHeaderDisplay,
} from "../src/features/chrome/project-header-display";

test("single project with alias transitions cleanly across all three width stages on desktop and phone", () => {
  expect(resolveProjectHeaderDisplay({
    width: PROJECT_HEADER_STAGE1_MIN,
    mode: "desktop",
    kind: "single",
    title: "Mobile Platform Rewrite",
    shortAllLabel: "All",
    alias: "Mobile",
    aliasWidth: 42,
  })).toEqual({ stage: 1, label: "Mobile Platform Rewrite", showMark: true, markSize: 20, showChevron: true });

  expect(resolveProjectHeaderDisplay({
    width: PROJECT_HEADER_STAGE1_MIN - 1,
    mode: "desktop",
    kind: "single",
    title: "Mobile Platform Rewrite",
    shortAllLabel: "All",
    alias: "Mobile",
    aliasWidth: 42,
  })).toEqual({ stage: 2, label: "Mobile", showMark: true, markSize: 20, showChevron: true });

  expect(resolveProjectHeaderDisplay({
    width: 110,
    mode: "phone",
    kind: "single",
    title: "Mobile Platform Rewrite",
    shortAllLabel: "All",
    alias: "Mobile",
    aliasWidth: 51,
  })).toEqual({ stage: 2, label: "Mobile", showMark: true, markSize: 20, showChevron: false });

  expect(resolveProjectHeaderDisplay({
    width: 84,
    mode: "desktop",
    kind: "single",
    title: "Mobile Platform Rewrite",
    shortAllLabel: "All",
    alias: "Mobile",
    aliasWidth: 51,
  })).toEqual({ stage: 3, label: null, showMark: true, markSize: 24, showChevron: true });
});

test("single project without alias keeps full title only while 3 full-width characters fit, then jumps to mark-only", () => {
  // Desktop overhead is 58px; 100px leaves 42px (>= 3 full-width chars), 99px leaves 41px (< 42px).
  expect(resolveProjectHeaderDisplay({
    width: 100,
    mode: "desktop",
    kind: "single",
    title: "モバイルアプリ基盤刷新",
    shortAllLabel: "すべて",
  })).toEqual({ stage: 2, label: "モバイルアプリ基盤刷新", showMark: true, markSize: 20, showChevron: true });

  expect(resolveProjectHeaderDisplay({
    width: 99,
    mode: "desktop",
    kind: "single",
    title: "モバイルアプリ基盤刷新",
    shortAllLabel: "すべて",
  })).toEqual({ stage: 3, label: null, showMark: true, markSize: 24, showChevron: true });

  // Phone overhead is 64px; 106px leaves 42px, 105px drops straight to stage 3.
  expect(resolveProjectHeaderDisplay({
    width: 106,
    mode: "phone",
    kind: "single",
    title: "モバイルアプリ基盤刷新",
    shortAllLabel: "すべて",
  })).toEqual({ stage: 2, label: "モバイルアプリ基盤刷新", showMark: true, markSize: 20, showChevron: false });

  expect(resolveProjectHeaderDisplay({
    width: 105,
    mode: "phone",
    kind: "single",
    title: "モバイルアプリ基盤刷新",
    shortAllLabel: "すべて",
  })).toEqual({ stage: 3, label: null, showMark: true, markSize: 24, showChevron: true });
});

test("all-projects view adapts full, short, and icon-only labels for desktop and phone", () => {
  expect(resolveProjectHeaderDisplay({
    width: PROJECT_HEADER_DESKTOP_ALL_FULL_MIN,
    mode: "desktop",
    kind: "all",
    title: "All projects",
    shortAllLabel: "All",
  })).toEqual({ stage: 1, label: "All projects", showMark: true, markSize: 20, showChevron: true });

  expect(resolveProjectHeaderDisplay({
    width: PROJECT_HEADER_DESKTOP_ALL_FULL_MIN - 1,
    mode: "desktop",
    kind: "all",
    title: "All projects",
    shortAllLabel: "All",
  })).toEqual({ stage: 2, label: "All", showMark: true, markSize: 20, showChevron: true });

  expect(resolveProjectHeaderDisplay({
    width: PROJECT_HEADER_STAGE2_MIN - 1,
    mode: "desktop",
    kind: "all",
    title: "All projects",
    shortAllLabel: "All",
  })).toEqual({ stage: 3, label: null, showMark: true, markSize: 24, showChevron: true });

  // Phone uses the concise allShort label when text fits, and mark-only below stage 2.
  expect(resolveProjectHeaderDisplay({
    width: 240,
    mode: "phone",
    kind: "all",
    title: "All projects",
    shortAllLabel: "All",
  })).toEqual({ stage: 1, label: "All", showMark: false, markSize: 20, showChevron: false });

  expect(resolveProjectHeaderDisplay({
    width: PROJECT_HEADER_STAGE2_MIN - 1,
    mode: "phone",
    kind: "all",
    title: "All projects",
    shortAllLabel: "All",
  })).toEqual({ stage: 3, label: null, showMark: true, markSize: 24, showChevron: true });
});
