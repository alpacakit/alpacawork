import { describe, expect, it, vi } from "vitest";
import { render } from "@testing-library/react";
import { BUILTIN_ADAPTER_IDS } from "@alpacawork/contract/agent-adapters";
import { AgentMark } from "@/components/ui/agent-mark";
import { modelAgent } from "@/domain/agent-mark";

vi.mock("@/data/queries", () => ({ useServerSettings: () => ({ data: undefined }) }));

describe("AgentMark", () => {
  const mark = (props: Parameters<typeof AgentMark>[0]) => render(<AgentMark {...props} />).container.querySelector("svg")!;
  it("never dims a kind's logo, and shows OpenCode's larger one only where there is room for it", () => {
    for (const name of BUILTIN_ADAPTER_IDS) for (const roomy of [true, false])
      expect(mark({ name, roomy, className: "opacity-50" }).classList).not.toContain("opacity-50");
    expect(mark({ name: "opencode", roomy: true }).innerHTML).not.toBe(mark({ name: "opencode" }).innerHTML);
  });
  it("gives each kind a drawing of its own, its other agents too, and letters to an unknown name", () => {
    const drawings = BUILTIN_ADAPTER_IDS.map(kind => mark({ name: kind }));
    expect(drawings.some(svg => svg.querySelector("text"))).toBe(false);
    expect(new Set(drawings.map(svg => svg.innerHTML)).size).toBe(BUILTIN_ADAPTER_IDS.length);
    const alias = mark({ name: "agy-fast", kind: "agy", label: true });
    expect(alias.querySelector("image")!.getAttribute("href")).toBe(mark({ name: "agy" }).querySelector("image")!.getAttribute("href"));
    expect(alias.getAttribute("aria-label")).toBe("agy-fast");
    // The name for a pointer is a `title` attribute round the drawing, which every screen's tips can read.
    expect(alias.closest("[title]")?.getAttribute("title")).toBe("agy-fast");
    expect(alias.querySelector("title")).toBeNull();
    // Codex wears OpenAI's mark (a drawing), not its app's picture.
    expect(mark({ name: "codex" }).querySelector("path")?.getAttribute("d")).toMatch(/^M9\.205 8\.658v-2\.26/);
    expect(mark({ name: "house-bot" }).textContent).toBe("HB");
  });
});

describe("modelAgent", () => {
  it("names the agent whose setting offers the model, then the kind whose models it is, else none", () => {
    const agents = { inkling: { adapter: "pi", params: { model: ["inkling-2-mini"] } } };
    expect(modelAgent("inkling-2-mini", agents)).toEqual({ name: "inkling", kind: "pi" });
    expect(modelAgent("opus(medium)", agents)).toEqual({ name: "claude", kind: "claude" });
    expect(modelAgent("gpt-6.2-sol", agents)).toEqual({ name: "codex", kind: "codex" });
    expect(modelAgent("mystery-7b", agents)).toBeNull();
  });
  it("recognizes provider-qualified models when the configured value includes a variant", () => {
    const agents = {
      pi: { params: { model: ["glm-5.3"] } },
      opencode: { params: { model: ["opencode-go/glm-5.3#high", "opencode-go/grok-4.7#low"] } },
    };
    expect(modelAgent("opencode-go/glm-5.3", agents)).toEqual({ name: "opencode", kind: "opencode" });
    expect(modelAgent("opencode-go/grok-4.7", agents)).toEqual({ name: "opencode", kind: "opencode" });
    expect(modelAgent("grok-4.7", agents)).toEqual({ name: "grok", kind: "grok" });
    expect(modelAgent("glm-5.3", agents)).toEqual({ name: "pi", kind: "pi" });
  });
});
