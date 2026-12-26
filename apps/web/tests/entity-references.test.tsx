import { expect, test } from "vitest";
import { entityReferences, parseEntityReference } from "@/domain/entity-references";
import { viewerTarget } from "@/domain/viewer-target";

test("prose references preserve punctuation and the slash between exactly two references", () => {
  const text = "成果物D1、D2@3、D4@1..2。 T1/T2 D5/D6@2 K6/K7 P8 (K9) A8、A1/T3.";
  const found = entityReferences(text);
  expect(found.map(ref => text.slice(ref.index, ref.index + ref.length)))
    .toEqual(["D1", "D2@3", "D4@1..2", "T1", "T2", "D5", "D6@2", "K6", "K7", "P8", "K9", "A8", "A1", "T3"]);
});

test("path segments, words and malformed references do not become partial links", () => {
  const text = String.raw`3D 4K D0 K0 A0 A4.pdf A4x D12.png D12px D12@0 D12@1@2 D12@1.. D12@1..0 D12@1..2.txt D1000000000 D1@1000000000 K1000000000 path/to/D12 folder\K6 D12/K6/T7 D12/K6.txt user@K6`;
  expect(entityReferences(text)).toEqual([]);
  expect(entityReferences("K6.画像 éD12 D12é")).toEqual([]);
});

test("deliverable destinations keep the written range, comparison base and explicit part", () => {
  expect(parseEntityReference("D12@3..1")).toMatchObject({ kind: "deliverable", id: "D12", text: "D12@3..1", version: 1, against: 3, show: "compare" });
  expect(parseEntityReference("deliverable:D12@1#Phone?show=whole")).toMatchObject({ id: "D12", text: "D12@1", part: "Phone", show: "whole" });
  expect(parseEntityReference("deliverable:D12@9007199254740992")).toBeNull();
  expect(parseEntityReference("D12@1..")).toBeNull();
  expect(viewerTarget("check-catalog:P42/K6")).toMatchObject({ kind: "check-catalog", task: "P42", check: "K6" });
});
