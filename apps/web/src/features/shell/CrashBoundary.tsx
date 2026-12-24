import { Component, useState, type ErrorInfo, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { CopyButton } from "@/components/ui/copy-button";
import { Message } from "@/components/ui/message";
import { Toaster } from "@/components/ui/toaster";
import { textClip } from "@/lib/clipboard";
import { reloadPage } from "@/lib/lazy-module";
import { notify, recordFailure, useToasts } from "@/lib/notify";

/** `components` is null until the boundary has dropped what was waiting to be said (`componentDidCatch`). */
type Crash = { error: unknown; components: string | null };

/**
 * An error thrown while the screen draws takes down everything React drew, leaving a blank page and no trace of the
 * cause. This catches it: the page says so, offers a reload, and shows the error to copy.
 */
export class CrashBoundary extends Component<{ children: ReactNode }, { crash: Crash | null }> {
  state: { crash: Crash | null } = { crash: null };
  static getDerivedStateFromError(error: unknown) { return { crash: { error, components: null } }; }
  componentDidCatch(error: unknown, info: ErrorInfo) {
    recordFailure(error, "screen");
    // A notice raised before the error is about a screen that is gone, and may be what failed to draw.
    for (const toast of useToasts.getState().toasts) notify.dismiss(toast.id);
    this.setState({ crash: { error, components: info.componentStack ?? "" } });
  }
  render() { return this.state.crash ? <CrashScreen {...this.state.crash} /> : this.props.children; }
}

/** V8's stack starts with the message; JavaScriptCore's (Safari) does not. */
function describe(error: unknown) {
  if (!(error instanceof Error)) return String(error);
  const head = `${error.name}: ${error.message}`;
  return error.stack?.startsWith(head) ? error.stack : [head, error.stack].filter(Boolean).join("\n");
}

function CrashScreen({ error, components }: Crash) {
  const { t } = useTranslation();
  const [at] = useState(() => new Date().toISOString());
  const report = [at, location.href, navigator.userAgent, "", describe(error), components?.trim() ?? ""].join("\n");
  return <main data-crash className="flex h-dvh overflow-auto p-4">
    <div className="m-auto flex w-full max-w-md min-w-0 flex-col items-center gap-4">
      <Message tone="error" size="page" title={t("crash.title")} description={t("crash.description")}
        action={{ label: t("lazy.reloadAction"), icon: "reload", run: reloadPage }} />
      <CopyButton words label={t("crash.copy")} clip={() => textClip(report)} />
      <pre dir="ltr" className="m-0 max-h-60 w-full flex-none overflow-auto rounded-control bg-well p-3 text-xs whitespace-pre-wrap text-muted [overflow-wrap:anywhere]">{report}</pre>
    </div>
    {/* The app's own toaster went down with the screen; a refused copy still has to be said. */}
    {components !== null && <Toaster />}
  </main>;
}
