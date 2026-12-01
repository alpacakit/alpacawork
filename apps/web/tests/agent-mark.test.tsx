import { describe, expect, it, vi } from "vitest";
import { render } from "@testing-library/react";
import { BUILTIN_ADAPTER_IDS } from "@alpacawork/contract/agent-adapters";
import { AgentMark } from "@/components/ui/agent-mark";
import { modelAgent } from "@/domain/agent-mark";

vi.mock("@/data/queries", () => ({ useServerSettings: () => ({ data: undefined }) }));

describe("AgentMark", () => {
  const mark = (props: Parameters<typeof AgentMark>[0]) => render(<AgentMark {...props} />).container.querySelector("svg")!;
  it("shows a maker's logo, undimmed and in its own inks, only where there is room for it", () => {
    for (const name of ["opencode", "pi"]) {
      const logo = mark({ name, roomy: true, className: "opacity-50" }), small = mark({ name });
      expect(logo.classList).not.toContain("opacity-50");
      expect([...logo.querySelectorAll("path")].every(path => path.getAttribute("style"))).toBe(true);
      expect(small.innerHTML).not.toBe(logo.innerHTML);
    }
    expect(mark({ name: "claude", roomy: true, className: "opacity-50" }).classList).toContain("opacity-50");
  });
  it("gives each kind a drawing of its own, its other agents too, and letters to an unknown name", () => {
    const drawings = BUILTIN_ADAPTER_IDS.map(kind => mark({ name: kind }));
    expect(drawings.some(svg => svg.querySelector("text"))).toBe(false);
    expect(new Set(drawings.map(svg => svg.innerHTML)).size).toBe(BUILTIN_ADAPTER_IDS.length);
    const alias = mark({ name: "agy-fast", kind: "agy", label: true });
    expect(alias.querySelector("path")!.getAttribute("d")).toBe(mark({ name: "agy" }).querySelector("path")!.getAttribute("d"));
    expect(alias.getAttribute("aria-label")).toBe("agy-fast");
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
