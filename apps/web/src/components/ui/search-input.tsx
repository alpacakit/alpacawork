import { useEffect, useRef, useState, type ComponentProps } from "react";
import { useTranslation } from "react-i18next";
import { useComposedRefs } from "radix-ui/internal";
import type { DataAttributes } from "@/lib/data-attributes";
import { ESCAPE_LAYER, useEscapeLayer } from "@/lib/escape-layer";
import { cn } from "@/lib/utils";
import { Button } from "./button";
import { Icon } from "./icon";
import { Input } from "./input";
import { useTypingPause } from "./typing-pause";

/**
 * The field that searches one list: a magnifier, the words, and a mark that clears them. `paused`: the words apply once
 * the typing rests (`useTypingPause`), for a list that is read or drawn anew for them; otherwise at each key. It keeps
 * what is being typed, and takes `value` over it only where something else changed that. `escapeClears`: Escape in it lets
 * go of its words before it closes what the field stands in.
 */
export function SearchInput({ value, onSearch, paused = false, escapeClears = false, label, placeholder = label, className, ref, ...input }: {
  value: string;
  onSearch: (words: string) => void;
  paused?: boolean;
  escapeClears?: boolean;
  label: string;
  /** Where it stands and how wide. */
  className?: string;
} & DataAttributes & Pick<ComponentProps<"input">, "name" | "maxLength" | "placeholder" | "ref">) {
  const { t } = useTranslation("ui");
  const own = useRef<HTMLInputElement>(null), field = useComposedRefs(own, ref);
  const [draft, setDraft] = useState(value);
  const applied = useRef(value);
  const apply = (words: string) => { applied.current = words; onSearch(words); };
  const typing = useTypingPause((words) => apply(words.trim()));
  useEffect(() => {
    if (value === applied.current) return;
    applied.current = value;
    typing.cancel();
    setDraft(value);
  }, [value]);
  const clear = () => {
    typing.cancel();
    setDraft("");
    apply("");
    own.current?.focus();
  };
  useEscapeLayer(escapeClears && !!draft, ESCAPE_LAYER.input, () => {
    if (document.activeElement !== own.current) return false;
    clear();
  });
  return <div className={cn("relative flex items-center", className)}>
    <Icon name="search" aria-hidden="true" className="pointer-events-none absolute start-2.5 size-4 text-soft" />
    <Input {...input} ref={field} type="search" value={draft} placeholder={placeholder} aria-label={label}
      className={cn("ps-8 text-ellipsis [&::-webkit-search-cancel-button]:appearance-none", draft ? "pe-8" : "pe-2")}
      onChange={(event) => {
        setDraft(event.target.value);
        if (paused) typing.changed(event);
        else apply(event.target.value);
      }}
      onCompositionStart={paused ? typing.compositionStarted : undefined}
      onCompositionEnd={paused ? (event) => {
        typing.compositionEnded();
        setDraft(event.currentTarget.value);
        typing.settle(event.currentTarget.value);
      } : undefined} />
    {draft && <Button type="button" variant="quiet" size="small" data-search-clear aria-label={t("clearSearch")}
      className="absolute end-0.5 w-7 px-0"
      onClick={clear}>
      <Icon name="close" className="size-3.5" />
    </Button>}
  </div>;
}
