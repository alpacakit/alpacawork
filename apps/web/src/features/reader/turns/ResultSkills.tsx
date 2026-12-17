import { useTurnWords } from "./turn-words";

/** The skills confirmed read before a verdict, shown as names under their short heading. */
export function ResultSkills({ names, className = "" }: { names: readonly string[]; className?: string }) {
  const { t } = useTurnWords();
  if (names.length === 0) return null;
  return <div data-check-skills className={`flex min-w-0 flex-col gap-1 ${className}`}>
    <p className="m-0 text-soft">{t("turns.checklist.skillsLabel")}</p>
    <ResultSkillList names={names} />
  </div>;
}

/** The confirmed skill names as a wrapping list, shared by the verdict screen and History. */
export function ResultSkillList({ names }: { names: readonly string[] }) {
  return <ul data-check-result-skills className="m-0 flex min-w-0 list-none flex-wrap gap-x-3 gap-y-0.5 p-0 text-ink">
    {names.map(name => <li key={name} className="min-w-0 wrap-anywhere">{name}</li>)}
  </ul>;
}
