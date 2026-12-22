import { Icon } from "@/components/ui/icon";
import { cn } from "@/lib/utils";

/**
 * Splits an HTTP URL into a visual scheme, middle prefix, and short trailing tail so narrow panes can elide
 * the middle while keeping the host and resource suffix (such as `/pull/681`) readable. Concatenating all
 * three parts reproduces `href` verbatim.
 */
function splitExternalUrl(href: string): { scheme: string; prefix: string; tail: string } {
  const schemeMatch = /^(https?:\/\/)/i.exec(href);
  const scheme = schemeMatch?.[1] ?? "";
  const rest = href.slice(scheme.length);
  try {
    const parsed = new URL(href);
    const segments = parsed.pathname.split("/").filter(Boolean);
    if (segments.length >= 2) {
      const last = segments.at(-1)!;
      const prev = segments.at(-2)!;
      // Keep the trailing resource segment (and its preceding kind/number for `/pull/123` or `/pull/123/files`).
      const tailCount = /^\d+$/.test(last) ? 2 : segments.length >= 3 && /^\d+$/.test(prev) ? 3 : 1;
      if (tailCount < segments.length) {
        const suffix = `/${segments.slice(-tailCount).join("/")}${parsed.search}${parsed.hash}`;
        if (suffix.length <= 28 && rest.endsWith(suffix)) {
          return { scheme, prefix: rest.slice(0, rest.length - suffix.length), tail: suffix };
        }
      }
    }
  } catch {
    // Fall back to keeping the whole address in prefix when `href` cannot be parsed.
  }
  return { scheme, prefix: rest, tail: "" };
}

/** One HTTP link line, shared by url/pr deliverables and diff parts whose source names a page. */
export function ExternalLinkLine({
  href,
  variant = "chip",
  className,
}: {
  href: string;
  variant?: "chip" | "plain";
  className?: string;
}) {
  const { scheme, prefix, tail } = splitExternalUrl(href);
  const isHttps = scheme.toLowerCase() === "https://";
  return (
    <a
      className={cn(
        "group inline-flex max-w-full min-w-0 items-center gap-1.5 rounded-control text-xs font-medium text-ink no-underline after:hidden hover:bg-hover active:bg-press",
        variant === "chip"
          ? "min-h-control-xs border border-line bg-well px-2 py-1 hover:border-lit-line narrow:min-h-9 pointer-coarse:min-h-10"
          : "min-h-7 px-2 py-1 narrow:min-h-9",
        className,
      )}
      href={href}
      target="_blank"
      rel="noreferrer"
      title={href}
    >
      <Icon
        name="externalLink"
        className="size-3.5 shrink-0 text-muted group-hover:text-ink"
      />
      <span className="flex min-w-0 items-baseline">
        <span className="min-w-0 truncate">
          {scheme && <span className={isHttps ? "sr-only" : "font-normal text-soft"}>{scheme}</span>}
          {prefix}
        </span>
        {tail && <span className="shrink-0">{tail}</span>}
      </span>
    </a>
  );
}
