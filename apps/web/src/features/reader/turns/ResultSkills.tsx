import { Tip } from "@/components/ui/tip";
import { UseMark } from "@/components/ui/use-mark";
import { useTurnWords } from "./turn-words";

/** A result's confirmed skills behind a book icon; pressing it opens their names. */
export function ResultSkills({ names, className = "" }: { names: readonly string[]; className?: string }) {
  const { t } = useTurnWords();
  if (names.length === 0) return null;
  const label = t("turns.skills");
  return <div data-check-result-skills className={`flex justify-end ${className}`}>
    <Tip heading={label} aria-label={label}
      body={<ul className="m-0 list-none p-0 wrap-anywhere">{names.map(name => <li key={name}>{name}</li>)}</ul>}>
      <button type="button" aria-label={label}
        className="relative flex size-8 flex-none items-center justify-center rounded-md before:absolute before:-inset-1.5 before:content-[''] hover:bg-row-pointed focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ink">
        <UseMark kind="skill" />
      </button>
    </Tip>
  </div>;
}
