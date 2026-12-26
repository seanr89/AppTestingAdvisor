// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type RunnerDisplayStatus, RunnerDrawer, type RunnerLogLine } from "./RunnerDrawer";

afterEach(() => {
  cleanup();
});

const SAMPLE_LOGS: RunnerLogLine[] = [
  {
    id: 1,
    stream: "stdout",
    text: "✓ src/payment-client.test.ts (3 tests)",
    timestamp: "2026-12-26T10:00:01.000Z",
  },
  {
    id: 2,
    stream: "stderr",
    text: "Warning: coverage threshold below 80%",
    timestamp: "2026-12-26T10:00:02.000Z",
  },
  {
    id: 3,
    stream: "system",
    text: "Process exited with code 0.",
    timestamp: "2026-12-26T10:00:05.000Z",
  },
];

describe("RunnerDrawer component", () => {
  it("renders nothing when closed", () => {
    render(
      <RunnerDrawer
        isOpen={false}
        isMinimized={false}
        runId={null}
        command={null}
        status="queued"
        startedAt={null}
        finishedAt={null}
        exitCode={null}
        logs={[]}
        errorMessage={null}
        isCancelling={false}
        onCancel={vi.fn()}
        onToggleMinimize={vi.fn()}
        onClose={vi.fn()}
      />,
    );
    expect(screen.queryByTestId("runner-drawer")).toBeNull();
  });

  it("renders stdout/stderr/system styling, elapsed timer, Cancel Run button, and minimize/close controls", () => {
    const onCancel = vi.fn();
    const onToggleMinimize = vi.fn();
    const onClose = vi.fn();

    render(
      <RunnerDrawer
        isOpen
        isMinimized={false}
        runId="run-1"
        command="pnpm test --coverage"
        status="running"
        startedAt="2026-12-26T10:00:00.000Z"
        finishedAt="2026-12-26T10:01:05.000Z"
        exitCode={null}
        logs={SAMPLE_LOGS}
        errorMessage={null}
        isCancelling={false}
        onCancel={onCancel}
        onToggleMinimize={onToggleMinimize}
        onClose={onClose}
      />,
    );

    expect(screen.getByTestId("runner-status-badge").textContent).toContain("running");
    expect(screen.getByTestId("runner-elapsed-timer").textContent).toContain("01:05");
    expect(screen.getByText("$ pnpm test --coverage")).toBeTruthy();

    const logOutput = screen.getByTestId("runner-log-output");
    const stdoutLine = logOutput.querySelector('[data-stream="stdout"]');
    const stderrLine = logOutput.querySelector('[data-stream="stderr"]');
    const systemLine = logOutput.querySelector('[data-stream="system"]');

    expect(stdoutLine?.textContent).toContain("payment-client.test.ts");
    expect(stderrLine?.textContent).toContain("coverage threshold");
    expect(stderrLine?.className).toContain("text-rose-300");
    expect(systemLine?.textContent).toContain("exited with code 0");

    fireEvent.click(screen.getByRole("button", { name: "Cancel Run" }));
    expect(onCancel).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: "Minimize runner drawer" }));
    expect(onToggleMinimize).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: "Close runner drawer" }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("hides log body when minimized and renders distinct badges for all terminal statuses", () => {
    const statuses: RunnerDisplayStatus[] = ["completed", "failed", "cancelled", "timeout"];
    for (const status of statuses) {
      const { unmount } = render(
        <RunnerDrawer
          isOpen
          isMinimized
          runId="run-x"
          command="dotnet test"
          status={status}
          startedAt="2026-12-26T10:00:00.000Z"
          finishedAt="2026-12-26T10:00:09.000Z"
          exitCode={status === "completed" ? 0 : 1}
          logs={SAMPLE_LOGS}
          errorMessage={status === "failed" ? "boom" : null}
          isCancelling={false}
          onCancel={vi.fn()}
          onToggleMinimize={vi.fn()}
          onClose={vi.fn()}
        />,
      );

      expect(screen.getByTestId("runner-status-badge").textContent).toContain(status);
      expect(screen.queryByTestId("runner-log-output")).toBeNull();
      expect(screen.queryByRole("button", { name: "Cancel Run" })).toBeNull();
      expect(screen.getByRole("button", { name: "Expand runner drawer" })).toBeTruthy();
      unmount();
    }
  });
});
