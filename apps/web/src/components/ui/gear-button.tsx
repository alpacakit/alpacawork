import { Button } from "./button";
import { Icon } from "./icon";

/** The gear at the end of a heading: opens the screen where what the heading names is looked at whole and set up. */
export function GearButton({ label, ...props }: Omit<React.ComponentProps<typeof Button>, "children" | "variant" | "size" | "aria-label" | "title"> & {
  label: string;
} & Record<`data-${string}`, string | number | boolean | undefined>) {
  return <Button type="button" variant="quiet" size="icon" data-gear aria-label={label} title={label} {...props}>
    <Icon name="settings" className="size-4" />
  </Button>;
}
