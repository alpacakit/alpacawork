import type { RequestModelChoice } from "@alpacawork/contract";
import { expect, test } from "vitest";
import { trialResult } from "../src/features/analysis/ModelsSection";
import { modelChoiceReason } from "../src/features/reader/ModelChoiceReason";

test("History shows the reason recorded for the model and puts completed trials in the past tense", () => {
  const choice = (reason: RequestModelChoice["selection"]["reason"]): RequestModelChoice =>
    ({ stage: "build", selection: { reason, model: "anthropic/claude-opus-5-5", effort: "medium", evidence: { count: 10, rate: 0.9 } } });
  expect(modelChoiceReason(undefined, false)).toBeNull();
  expect(modelChoiceReason(choice("current"), false)).toBe("current");
  expect(modelChoiceReason(choice("starting_point"), false)).toBe("startingPoint");
  expect(modelChoiceReason(choice("trial"), false)).toBe("trial");
  expect(modelChoiceReason(choice("trial"), true)).toBe("tried");
  expect(modelChoiceReason(choice("review"), false)).toBe("review");
  expect(modelChoiceReason(choice("unavailable"), false)).toBe("unavailable");
});

test("the next trial shows its past results both below and at the pass threshold", () => {
  const next = { model: "anthropic/claude-opus-5-5", effort: "medium" };
  const evidence = { rate: 4 / 7, count: 7, results: 6 };
  const current = { ...next, effort: "high", inLadder: true, evidence };
  const trial = { ...next, inLadder: true, evidence };
  const passed = { count: 5, results: 5, rate: 0.8 };

  expect(trialResult([current, trial], next)).toEqual({ evidence, returned: true });
  expect(trialResult([current, { ...trial, evidence: passed }], next)).toEqual({ evidence: passed, returned: false });
  expect(trialResult([current, { ...trial, evidence: { count: 0, results: 0, rate: null } }], next)).toBeUndefined();
});
