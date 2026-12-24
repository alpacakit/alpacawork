import * as React from "react";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "@/lib/utils";
import { singleLineControl, useControlId } from "./input";

/**
 * A native `<select>`, used everywhere (the OS menu, not a
 * custom popover). `default` is a bare select (toolbar filter);
 * `field` is a select inside a form's Field, the same frame and text as Input.
 * Both own their text size (text-base) rather than inheriting it.
 * The browser insets a select's words by 4px of its own, so both pad 4px less than Input and their words line up.
 */
const selectVariants = cva("max-w-full cursor-pointer disabled:opacity-50", {
  variants: {
    variant: {
      default: "min-h-(--control) rounded-control border border-field-line bg-surface px-2 text-base narrow:text-md",
      field: cn(singleLineControl, "px-2"),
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
