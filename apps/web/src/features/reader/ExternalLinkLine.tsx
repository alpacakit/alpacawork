import { Icon } from "@/components/ui/icon";

/** One HTTP link line, shared by url/pr deliverables and diff parts whose source names a page. */
export function ExternalLinkLine({ href }: { href: string }) {
  return (
    <a
      className="inline-link inline-flex min-h-11 items-center gap-1.5 break-all text-sm"
      href={href}
      target="_blank"
      rel="noreferrer"
    >
      <Icon name="expand" className="size-3.5 shrink-0 text-muted" />
      <span>{href}</span>
    </a>
  );
}
