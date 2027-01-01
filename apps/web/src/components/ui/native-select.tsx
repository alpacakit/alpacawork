import * as React from "react";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "@/lib/utils";
import { singleLineControl, useControlId } from "./input";

/**
 * A native `<select>`, used everywhere (the OS menu, not a
 * custom popover). `default` is a bare select (toolbar filter);
 * `field` is a select inside a form's Field, the same frame and text as Input.
 * Both own their text size (text-base) rather than inheriting it.
 * The arrow is the app's own (`select-arrow`), as the browser's stands at the edge whatever the padding: as far in from
 * the end as the words are from the start, with the end padding keeping the words clear of it.
 */
const selectVariants = cva("select-arrow max-w-full cursor-pointer disabled:opacity-50", {
  variants: {
    variant: {
      default: "min-h-(--control) rounded-control border border-field-line bg-surface ps-3 pe-8 text-base narrow:text-md",
      // A select always matches :read-only, which dims a read-only field's text: its value stays in the text's colour.
      field: cn(singleLineControl, "ps-3 pe-8 read-only:text-ink"),
    },
  },
  defaultVariants: { variant: "default" },
});

function NativeSelect({
  className,
  variant,
  id,
  ...props
}: React.ComponentProps<"select"> & VariantProps<typeof selectVariants>) {
  const controlId = useControlId(id);
  return (
    <select
      id={controlId}
      data-slot="native-select"
      className={cn(selectVariants({ variant }), className)}
      {...props}
    />
  );
}

export { NativeSelect };
