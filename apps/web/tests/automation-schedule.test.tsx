import { i18n, startI18n } from "@alpacawork/i18n";
import { beforeAll, expect, test } from "vitest";
import { scheduleText } from "../src/features/automations/words";

beforeAll(async () => {
  await startI18n();
  await i18n.loadLanguages(["en", "ja"]);
});

// The screen's own zone, so that no zone is appended.
const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
const said = (language: string, cron: string) => scheduleText(i18n.getFixedT(language, "automations"), cron, zone);

test("a schedule is said in words, and by its expression only when there are none", () => {
  expect([
    "0 9 * * *",
    "0 9 * * 1",
    "30 10 1 * *",
    "0 9 1,15 * *",
    "0 12 29 2 *",
    "0 9 1 JAN,JUL *",
    "*/30 * * * *",
    "15 */2 * * *",
    "15 8-18/2 * * 1-5",
    "0 9 30 2 *",
  ].map(cron => said("en", cron))).toEqual([
    "Every day 9:00",
    "Every Mon 9:00",
    "Monthly on day 1, 10:30",
    "Monthly on days 1, 15, 9:00",
    "Every year on February 29, 12:00",
    "Every year on January 1, July 1, 9:00",
    "Every 30 minutes",
    "Every 2 hours at :15",
    "At set times (15 8-18/2 * * 1-5)",
    "At set times (0 9 30 2 *)",
  ]);
  expect(["0 12 29 2 *", "0 9 * * 1", "0 9 * * 1,3,5"].map(cron => said("ja", cron)))
    .toEqual(["毎年2月29日 12:00", "毎週月曜 9:00", "毎週月・水・金曜 9:00"]);
});
