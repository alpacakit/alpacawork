import * as React from "react";
import { useTranslation } from "react-i18next";
import { cn } from "@/lib/utils";
import { Label } from "./label";

/**
 * A form field: a label over a control, with an optional hint below.
 * The control is the child (Input, Textarea, NativeSelect); give it the same
 * `id` as `htmlFor`; the hint's id is `<htmlFor>-hint`. Errors use `FieldError`.
 * `group`: the control is several parts under one name (a group with `aria-labelledby`), so nothing is labelled by `for`.
 * An `optional` field says so after its label. It has no outer margin: the form that holds fields spaces them.
 * `size="small"`: a name inside a settings row or beside a screen's buttons, small and quiet, close over its control.
 */
const SMALL_NAME = "text-sm font-normal text-muted";

function Field({
  label,
  htmlFor,
  hint,
  optional = false,
  group = false,
  size,
  className,
  children,
  ...props
}: Omit<React.ComponentProps<"div">, "children"> & {
  size?: "small";
  label: React.ReactNode;
  htmlFor: string;
  hint?: React.ReactNode;
  optional?: boolean;
  group?: boolean;
  children: React.ReactNode;
}) {
  const { t } = useTranslation("ui");
  const words = <>
    {label}
    {optional && <span className="ml-1.5 font-normal text-soft">{t("field.optional")}</span>}
  </>;
  return (
    <div data-slot="field" className={cn("flex flex-col", size ? "gap-1" : "gap-1.5", className)} {...props}>
      <Label id={`${htmlFor}-label`} className={size && SMALL_NAME} {...(group ? { asChild: true } : { htmlFor })}>
        {group ? <span>{words}</span> : words}
      </Label>
      {children}
      {hint ? <FieldHint id={`${htmlFor}-hint`}>{hint}</FieldHint> : null}
    </div>
  );
}

/** A group of choices (radios) under one label, worded and sized like Field: the legend is a Label. */
function FieldSet({
  legend,
  hint,
  size,
  className,
  children,
}: {
  size?: "small";
  legend: React.ReactNode;
  hint?: React.ReactNode;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <fieldset data-slot="fieldset" className={cn("m-0 flex flex-col border-0 p-0", size ? "gap-1" : "gap-1.5", className)}>
      <Label asChild className={size && SMALL_NAME}><legend className={cn("p-0", size ? "mb-1" : "mb-1.5")}>{legend}</legend></Label>
      {children}
      {hint ? <FieldHint>{hint}</FieldHint> : null}
    </fieldset>
  );
}

function FieldHint({ className, ...props }: React.ComponentProps<"p">) {
  // Japanese wraps between phrases, not inside a word.
  return <p data-slot="field-hint" className={cn("text-sm text-pretty text-muted [word-break:auto-phrase]", className)} {...props} />;
}

/** A form's error: shown under the form, announced when it changes. A block, so it may hold a list. */
function FieldError({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div role="alert" data-slot="field-error" className={cn("mt-type-close text-sm text-warn", className)} {...props} />
  );
}

export { Field, FieldError, FieldHint, FieldSet };
