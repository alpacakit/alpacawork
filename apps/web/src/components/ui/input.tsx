import * as React from "react";
import { isComposingKey } from "./composing";
import { cn } from "@/lib/utils";

/**
 * The form fields' control (input, textarea and select in a Field): full width, a control's height, a thin rule on the
 * surface it stands on.
 * The field owns its text size (text-base) instead of inheriting the
 * surrounding text, so a field reads the same in every form; at the narrow
 * width it grows to text-md.
 */
const FIELD_CONTROL_BASE =
  "w-full min-w-0 min-h-(--control) rounded-control border border-field-line bg-surface px-3 text-base narrow:text-md placeholder:text-soft focus-visible:border-ring aria-invalid:border-warn read-only:text-muted";

/**
 * The shared frame for a toolbar's search field (an input with its own icon or buttons) or select: the one border is its
 * focus, so neither the field inside nor the select itself draws a ring (forced colors still shows one).
 */
export const toolbarField = "h-(--control) rounded-control border border-field-line bg-surface focus-within:border-ring focus-visible:outline-hidden [&_:is(input,select)]:outline-hidden";

export const fieldControl = `${FIELD_CONTROL_BASE} py-2`;

// Single-line controls share padding: line box, padding and border stay within --control at both widths.
// Textareas retain the larger text padding and their own content-driven height.
export const singleLineControl = `${FIELD_CONTROL_BASE} py-1`;

/** A control always has an id, so the browser can tell it from the others on the page. */
export function useControlId(id?: string) {
  const own = React.useId();
  return id ?? own;
}

/**
 * With no `title`, the browser says what is wrong with a value (empty, out of range) in a tooltip of its own; an empty one
 * keeps it quiet, as the form says it in the app's words.
 */
function Input({ className, type, id, title = "", ...props }: React.ComponentProps<"input">) {
  const controlId = useControlId(id);
  return (
    <input
      id={controlId}
      type={type}
      title={title}
      data-slot="input"
      autoComplete="off"
      // No spinner on a number: its room would draw the digits in from where the ends of the other fields' words stand.
      className={cn(singleLineControl, type === "number" && "[appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none", className)}
      {...props}
      onKeyDown={(event) => {
        // Native composition keeps its default; the shared submit boundary refuses implicit submission.
        if (isComposingKey(event)) return;
        if (event.currentTarget instanceof HTMLInputElement && event.key === "Enter" && !event.metaKey && !event.ctrlKey
          && event.currentTarget.closest('[data-inline-form]')) event.preventDefault();
        props.onKeyDown?.(event);
      }}
    />
  );
}

export { Input };
