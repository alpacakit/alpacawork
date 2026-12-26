import { i18n, startI18n } from "@alpacawork/i18n";
import { beforeAll, expect, test } from "vitest";
import { scheduleText } from "../src/features/automations/words";

beforeAll(async () => {
  await startI18n();
  await i18n.loadLanguages(["en", "ja", "pt-BR"]);
});

// The screen's own zone, so that no zone is appended.
const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
const said = (language: string, cron: string) => scheduleText(i18n.getFixedT(language, "automations"), cron, zone);

test("a schedule is said in words, and by its expression only when there are none", () => {
  const words = {
    "0 9 * * *": "Every day 9:00",
    "0 9 * * 1": "Every Mon 9:00",
    "0 9 1,15 * *": "Monthly on days 1, 15, 9:00",
    "0 12 29 2 *": "Every year on February 29, 12:00",
    "0 9 1 JAN,JUL *": "Every year on January 1, July 1, 9:00",
    "*/30 * * * *": "Every 30 minutes",
    "15 */2 * * *": "Every 2 hours at :15",
    // 20:00 is followed by 0:00, not by 1:00: it does not run every 5 hours.
    "0 */5 * * *": "Every day 0:00, 5:00, 10:00, 15:00, 20:00",
    "*/30 9-17 * * 1-5": "Weekdays every 30 minutes from 9:00 to 17:30",
    "5,35 * * * *": "Every hour at minutes 5, 35",
    "0 9 * 1,7 *": "Every day 9:00, in January, July",
    // Days of the month and of the week together: it runs on either.
    "0 9 1 * 1": "Monthly on day 1, 9:00, or every Mon 9:00",
    // The month holds for both: no Monday outside January.
    "0 9 1 1 1": "Every year on January 1, 9:00, or every Mon 9:00, in January",
    "0 9 */1 * 1": "Every day 9:00",
    "0 9 1 * */1": "Every day 9:00",
    "0 9 31 1,4 *": "Every year on January 31, 9:00",
    "0 9 30 2 *": "At set times (0 9 30 2 *)",
    "0 9 * * 1#1": "At set times (0 9 * * 1#1)",
  };
  expect(Object.fromEntries(Object.keys(words).map(cron => [cron, said("en", cron)]))).toEqual(words);
  expect(["0 */5 * * *", "0 9-17 * * 1-5", "0 9 * * 1,3,5"].map(cron => said("ja", cron)))
    .toEqual(["毎日 0:00・5:00・10:00・15:00・20:00", "平日 9:00〜17:00（1時間ごと）", "毎週月・水・金曜 9:00"]);
  expect(said("pt-BR", "*/30 * * * 1-5")).toBe("Dias úteis a cada 30 minutos");
});
