import { Component, useState, type ErrorInfo, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { CopyButton } from "@/components/ui/copy-button";
import { Message } from "@/components/ui/message";
import { CODE_BOX } from "@/components/ui/pre";
import { textClip } from "@/lib/clipboard";
import { reloadPage } from "@/lib/lazy-module";
import { recordFailure } from "@/lib/notify";
import { cn } from "@/lib/utils";

type Crash = { error: unknown; components: string };

/**
 * An error thrown while the screen draws takes down everything React drew, leaving a blank page and no trace of the
 * cause. This catches it: the page says so, offers a reload, and shows the error to copy. It draws nothing of the app
 * that may be what failed (the toaster included): an error in its own drawing would leave the page blank after all.
 */
export class CrashBoundary extends Component<{ children: ReactNode }, { crash: Crash | null }> {
  state: { crash: Crash | null } = { crash: null };
  static getDerivedStateFromError(error: unknown) { return { crash: { error, components: "" } }; }
  componentDidCatch(error: unknown, info: ErrorInfo) {
    recordFailure(error, "screen");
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
  const [refused, setRefused] = useState(false);
  const report = [at, location.href, navigator.userAgent, "", describe(error), components.trim()].join("\n");
  return <main data-crash className="flex h-dvh overflow-auto p-4">
    <div className="m-auto flex w-full max-w-md min-w-0 flex-col items-center gap-4">
      <Message tone="error" size="page" title={t("crash.title")} description={t("crash.description")}
        action={{ label: t("lazy.reloadAction"), icon: "reload", run: reloadPage }} />
      <CopyButton words label={t("crash.copy")} clip={() => textClip(report)} onResult={copied => setRefused(!copied)} />
      {refused && <Message tone="error" size="line" title={t("ui:copyFailed")} />}
      <pre dir="ltr" className={cn(CODE_BOX, "m-0 max-h-60 w-full flex-none overflow-auto whitespace-pre-wrap text-muted [overflow-wrap:anywhere]")}>{report}</pre>
    </div>
  </main>;
}
