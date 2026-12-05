import type { ModelSelection, RequestModelChoice } from "@alpacawork/contract";
import { expect, test } from "vitest";
import { belowThresholdTrial } from "../src/features/analysis/ModelsSection";
import { modelChoiceReason } from "../src/features/reader/ModelChoiceReason";

test("a conversation's recorded model reason chooses the reason shown in History", () => {
  const choice = (reason: ModelSelection["reason"], explicit = false): RequestModelChoice =>
    ({ stage: "build", explicit, selection: { reason, evidence: { count: 10, rate: 0.9 } } });
  expect(modelChoiceReason(undefined)).toBeNull();
  expect(modelChoiceReason({ stage: "build", explicit: true, selection: null })).toBe("explicit");
  expect(modelChoiceReason(choice("current", true))).toBe("explicit");
  expect(modelChoiceReason(choice("current"))).toBe("current");
  expect(modelChoiceReason(choice("starting_point"))).toBe("startingPoint");
  expect(modelChoiceReason(choice("trial"))).toBe("trial");
  expect(modelChoiceReason(choice("review"))).toBe("review");
  expect(modelChoiceReason(choice("unavailable"))).toBe("unavailable");
  for (const reason of ["disabled", "no_ladder", "error"] as const) {
    expect(modelChoiceReason(choice(reason))).toBe("configured");
  }
});

test("a trial below the pass threshold supplies the result shown before the next trial", () => {
  const next = { model: "anthropic/claude-opus-5-5", effort: "medium" };
  const evidence = { rate: 4 / 7, count: 7 };
  const current = { ...next, effort: "high", inLadder: true, evidence };
  const trial = { ...next, inLadder: true, evidence };

  expect(belowThresholdTrial([current, trial], next)).toEqual(evidence);
  expect(belowThresholdTrial([current, { ...trial, evidence: { count: 5, rate: 0.8 } }], next)).toBeUndefined();
  expect(belowThresholdTrial([current, { ...trial, evidence: { count: 0, rate: null } }], next)).toBeUndefined();
});
