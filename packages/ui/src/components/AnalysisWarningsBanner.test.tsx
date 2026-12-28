// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { AnalysisWarningsBanner } from "./AnalysisWarningsBanner";

afterEach(() => {
  cleanup();
});

describe("AnalysisWarningsBanner", () => {
  it("renders nothing when there are no warnings", () => {
    const { container } = render(<AnalysisWarningsBanner warnings={[]} />);
    expect(container.firstChild).toBeNull();
  });

  it("starts collapsed with first warning preview and +N more pill, then expands to show all warnings", () => {
    const warnings = [
      "Roslyn analyzer DLL not found; fell back to regex metadata for dotnet-api.",
      "Skipped unparseable Cobertura file at reports/broken.xml: unexpected EOF.",
      "Coverage report coverage/lcov.info contained 2 files outside workspace root.",
    ];

    render(<AnalysisWarningsBanner warnings={warnings} />);

    const banner = screen.getByTestId("analysis-warnings-banner");
    const toggle = screen.getByRole("button");

    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(banner.textContent).toContain(warnings[0]);
    expect(banner.textContent).toContain("+2 more");
    expect(screen.queryByTestId("analysis-warnings-list")).toBeNull();

    fireEvent.click(toggle);

    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    const list = screen.getByTestId("analysis-warnings-list");
    expect(toggle.getAttribute("aria-controls")).toBe(list.id);
    expect(banner.textContent).toContain("Analysis Warnings");
    expect(banner.textContent).toContain("3 warnings");
    for (const warning of warnings) {
      expect(list.textContent).toContain(warning);
    }

    fireEvent.click(toggle);

    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByTestId("analysis-warnings-list")).toBeNull();
  });

  it("expands a single long warning without showing a +N more pill", () => {
    const longWarning = `Roslyn fallback triggered: ${"detailed diagnostic context ".repeat(8).trim()}`;
    render(<AnalysisWarningsBanner warnings={[longWarning]} />);

    const banner = screen.getByTestId("analysis-warnings-banner");
    const toggle = screen.getByRole("button");

    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(banner.textContent).not.toContain("more");

    fireEvent.click(toggle);

    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(banner.textContent).toContain("1 warning");
    expect(screen.getByTestId("analysis-warnings-list").textContent).toContain(longWarning);
  });
});
