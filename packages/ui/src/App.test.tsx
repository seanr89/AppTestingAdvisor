// @vitest-environment jsdom
import type {
  FileDetailResponse,
  MutationAuditResponse,
  RunLogEvent,
  TransportClient,
  WorkspaceAnalysis,
} from "@ata/shared";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { App } from "./App";
import { TransportError } from "./transport/http-client";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function makeAnalysis(files: WorkspaceAnalysis["files"], diffFileCount: number): WorkspaceAnalysis {
  return {
    schemaVersion: "1.0.0",
    workspacePath: "/repo",
    workspaceName: "polyglot-sample",
    analyzedAt: "2026-12-26T00:00:00.000Z",
    isGitRepo: true,
    gitBranch: "feature/m2-ui",
    ecosystems: ["node-ts", "dotnet"],
    reports: [
      {
        format: "istanbul-json",
        ecosystem: "node-ts",
        path: "golden-reports/coverage-final.json",
        isStale: true,
        fileCount: files.length,
      },
    ],
    summary: {
      totalFiles: files.length,
      excludedFiles: 0,
      staleFileCount: files.filter((f) => f.isCoverageStale).length,
      diffFileCount,
      totalLines: 10,
      coveredLines: 7,
      lineCoveragePct: 70,
      totalBranches: 4,
      coveredBranches: 2,
      branchCoveragePct: 50,
      highRiskSymbolCount: 1,
      untestedErrorPathCount: 1,
      zeroCoverageExportCount: 0,
      survivingMutantCount: 0,
      totalAdvisories: 1,
      ecosystems: ["node-ts", "dotnet"],
    },
    files,
    warnings: [],
    testingSetupGaps: [],
  };
}

const DIFF_FILE = {
  path: "ts-app/src/payment-client.ts",
  ecosystem: "node-ts" as const,
  commits90d: 8,
  inCurrentDiff: true,
  changedLinesInDiff: [10, 11],
  isCoverageStale: true,
  coveredLines: [1, 2],
  uncoveredLines: [10, 11],
  totalLines: 4,
  lineCoveragePct: 50,
  totalBranches: 2,
  coveredBranches: 1,
  branchCoveragePct: 50,
  branches: [],
  symbols: [],
  linkedTestFiles: [],
  survivingMutants: [],
  advisories: [],
  riskScore: 18.2,
  excluded: false,
};

const OTHER_FILE = {
  ...DIFF_FILE,
  path: "dotnet-api/DiscountCalculator.cs",
  ecosystem: "dotnet" as const,
  inCurrentDiff: false,
  changedLinesInDiff: [],
  isCoverageStale: false,
  riskScore: 11.4,
};

function makeTransport(overrides: Partial<TransportClient> = {}): TransportClient {
  return {
    getHealth: vi.fn().mockResolvedValue({ ok: true, version: "0.1.0" }),
    listRecentWorkspaces: vi.fn().mockResolvedValue([]),
    removeRecentWorkspace: vi.fn().mockResolvedValue([]),
    listDirectories: vi
      .fn()
      .mockResolvedValue({ currentPath: "/repo", parentPath: "/", entries: [] }),
    pickDirectory: vi.fn().mockResolvedValue({ cancelled: true }),
    selectWorkspace: vi.fn().mockResolvedValue(makeAnalysis([DIFF_FILE, OTHER_FILE], 1)),
    getAnalysis: vi.fn().mockResolvedValue(makeAnalysis([DIFF_FILE, OTHER_FILE], 1)),
    getFileDetail: vi.fn(),
    listRunnerCommands: vi.fn().mockResolvedValue([]),
    startCoverageRun: vi.fn(),
    startMutationAudit: vi.fn(),
    cancelRun: vi.fn(),
    subscribeRunLogs: vi.fn().mockReturnValue(() => {}),
    exportArtifact: vi.fn(),
    configureTestingSetup: vi.fn(),
    ...overrides,
  };
}

describe("App Git Diff Only toggle", () => {
  it("calls transport.getAnalysis with diffOnly when toggling between All Files and Git Diff Only", async () => {
    const allAnalysis = makeAnalysis([DIFF_FILE, OTHER_FILE], 1);
    const diffAnalysis = makeAnalysis([DIFF_FILE], 1);

    const getAnalysis = vi
      .fn<TransportClient["getAnalysis"]>()
      .mockImplementation((_path, options) =>
        Promise.resolve(options?.diffOnly ? diffAnalysis : allAnalysis),
      );

    render(<App transport={makeTransport({ getAnalysis })} />);

    // Wait for initial load
    await waitFor(() => {
      expect(screen.getByText("payment-client.ts")).toBeTruthy();
      expect(screen.getByText("DiscountCalculator.cs")).toBeTruthy();
    });

    // Workspace header highlights stale files clearly
    expect(screen.getByTestId("workspace-stale-badge").textContent).toContain("1 Stale File");

    // Toggle to Git Diff Only
    fireEvent.click(screen.getByRole("button", { name: /Git Diff Only/i }));

    await waitFor(() => {
      expect(getAnalysis).toHaveBeenCalledWith("/repo", { diffOnly: true });
      expect(screen.getByText("payment-client.ts")).toBeTruthy();
      expect(screen.queryByText("DiscountCalculator.cs")).toBeNull();
    });

    // Toggle back to All Files
    fireEvent.click(screen.getByRole("button", { name: "All Files" }));

    await waitFor(() => {
      expect(getAnalysis).toHaveBeenCalledWith("/repo", { diffOnly: false });
      expect(screen.getByText("DiscountCalculator.cs")).toBeTruthy();
    });
  });
});

describe("App Export Checklist & Copy Agent Prompt (T15)", () => {
  it("exports workspace markdown checklist and shows clipboard fallback modal when clipboard API is unavailable", async () => {
    Object.defineProperty(navigator, "clipboard", {
      value: undefined,
      configurable: true,
    });

    const exportArtifact = vi.fn<TransportClient["exportArtifact"]>().mockResolvedValue({
      format: "markdown",
      filename: "ata-review-checklist.md",
      content: "- [ ] Add catch test for payment-client.ts",
    });

    render(<App transport={makeTransport({ exportArtifact })} />);

    await waitFor(() => {
      expect(screen.getByText("payment-client.ts")).toBeTruthy();
    });

    fireEvent.click(screen.getByRole("button", { name: "Export Checklist" }));

    await waitFor(() => {
      expect(exportArtifact).toHaveBeenCalledWith({
        workspacePath: "/repo",
        format: "markdown",
        diffOnly: false,
      });
      expect(screen.getByTestId("export-preview-modal").textContent).toContain(
        "ata-review-checklist.md",
      );
      expect(screen.getByTestId("app-toast").textContent).toContain("preview modal");
    });

    fireEvent.click(screen.getByRole("button", { name: "Close export preview" }));
    expect(screen.queryByTestId("export-preview-modal")).toBeNull();
  });

  it("copies targeted file agent prompt with Copied! confirmation and exports file-level checklist", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });

    const fileDetail: FileDetailResponse = {
      file: DIFF_FILE,
      language: "typescript",
      content: "export function pay() { return true; }",
    };

    const exportArtifact = vi
      .fn<TransportClient["exportArtifact"]>()
      .mockImplementation((request) =>
        Promise.resolve({
          format: request.format,
          filename:
            request.format === "agent-prompt"
              ? "payment-client.ts-agent-prompt.md"
              : "payment-client.ts-checklist.md",
          content:
            request.format === "agent-prompt"
              ? "# Add Vitest unit test for pay()"
              : "- [ ] Test pay()",
        }),
      );

    render(
      <App
        transport={makeTransport({
          getFileDetail: vi.fn().mockResolvedValue(fileDetail),
          exportArtifact,
        })}
      />,
    );

    await waitFor(() => {
      expect(screen.getByText("payment-client.ts")).toBeTruthy();
    });

    // Open SourceInspector for payment-client.ts
    fireEvent.click(screen.getByText("payment-client.ts"));

    await waitFor(() => {
      expect(screen.getByTestId("advisory-panel")).toBeTruthy();
    });

    // Copy targeted agent prompt
    fireEvent.click(screen.getByRole("button", { name: "Copy Agent Prompt" }));

    await waitFor(() => {
      expect(exportArtifact).toHaveBeenCalledWith({
        workspacePath: "/repo",
        format: "agent-prompt",
        filePath: "ts-app/src/payment-client.ts",
      });
      expect(writeText).toHaveBeenCalledWith("# Add Vitest unit test for pay()");
      expect(screen.getByRole("button", { name: "Copied!" })).toBeTruthy();
    });

    // File-level Export Checklist from AdvisoryPanel action bar
    const actionBar = screen.getByTestId("advisory-action-bar");
    const fileExportBtn = Array.from(actionBar.querySelectorAll("button")).find((btn) =>
      btn.textContent?.includes("Export Checklist"),
    );
    expect(fileExportBtn).toBeTruthy();
    if (fileExportBtn) {
      fireEvent.click(fileExportBtn);
    }

    await waitFor(() => {
      expect(exportArtifact).toHaveBeenCalledWith({
        workspacePath: "/repo",
        format: "markdown",
        filePath: "ts-app/src/payment-client.ts",
        diffOnly: false,
      });
    });
  });
});

describe("App Run Coverage Now & Live SSE Runner Drawer (T16)", () => {
  it("streams live stdout/stderr logs and auto-refreshes workspace analysis on completion to clear stale badge", async () => {
    const staleAnalysis = makeAnalysis([DIFF_FILE, OTHER_FILE], 1);
    const freshAnalysis = makeAnalysis([{ ...DIFF_FILE, isCoverageStale: false }, OTHER_FILE], 1);
    freshAnalysis.reports = freshAnalysis.reports.map((r) => ({ ...r, isStale: false }));
    freshAnalysis.summary = { ...freshAnalysis.summary, staleFileCount: 0 };

    let emitEvent: ((event: RunLogEvent) => void) | null = null;
    const unsubscribe = vi.fn();

    const getAnalysis = vi
      .fn<TransportClient["getAnalysis"]>()
      .mockResolvedValueOnce(staleAnalysis)
      .mockResolvedValueOnce(freshAnalysis);

    const startCoverageRun = vi.fn<TransportClient["startCoverageRun"]>().mockResolvedValue({
      runId: "run-101",
      command: "pnpm test --coverage",
      status: "running",
      startedAt: "2026-12-26T10:30:00.000Z",
    });

    const subscribeRunLogs = vi
      .fn<TransportClient["subscribeRunLogs"]>()
      .mockImplementation((_runId, onEvent) => {
        emitEvent = onEvent;
        return unsubscribe;
      });

    render(
      <App
        transport={makeTransport({
          getAnalysis,
          startCoverageRun,
          subscribeRunLogs,
        })}
      />,
    );

    await waitFor(() => {
      expect(screen.getByTestId("workspace-stale-badge").textContent).toContain("1 Stale File");
    });

    fireEvent.click(screen.getByRole("button", { name: "Run Coverage Now" }));

    await waitFor(() => {
      expect(startCoverageRun).toHaveBeenCalledWith({
        workspacePath: "/repo",
        mode: "coverage",
      });
      expect(subscribeRunLogs).toHaveBeenCalledWith(
        "run-101",
        expect.any(Function),
        expect.any(Function),
      );
      expect(screen.getByTestId("runner-drawer")).toBeTruthy();
      expect(screen.getByTestId("runner-status-badge").textContent).toContain("running");
    });

    act(() => {
      emitEvent?.({
        runId: "run-101",
        type: "stdout",
        timestamp: "2026-12-26T10:30:01.000Z",
        line: "Executing Vitest suite...",
      });
      emitEvent?.({
        runId: "run-101",
        type: "stderr",
        timestamp: "2026-12-26T10:30:02.000Z",
        line: "stderr diagnostic note",
      });
    });

    const logBox = screen.getByTestId("runner-log-output");
    expect(logBox.textContent).toContain("Executing Vitest suite...");
    expect(logBox.textContent).toContain("stderr diagnostic note");

    // Emit completion -> triggers automatic workspace refresh & clears stale badge
    act(() => {
      emitEvent?.({
        runId: "run-101",
        type: "complete",
        timestamp: "2026-12-26T10:30:04.000Z",
        status: "completed",
        exitCode: 0,
        message: "Process exited with code 0.",
      });
    });

    await waitFor(() => {
      expect(screen.getByTestId("runner-status-badge").textContent).toContain("completed");
      expect(getAnalysis).toHaveBeenCalledTimes(2);
      expect(screen.queryByTestId("workspace-stale-badge")).toBeNull();
      expect(screen.getByText("Reports Fresh")).toBeTruthy();
      expect(screen.getByTestId("app-toast").textContent).toContain("analysis refreshed");
      expect(unsubscribe).toHaveBeenCalled();
    });
  });

  it("cancels an active coverage run via transport.cancelRun and updates drawer status", async () => {
    let emitEvent: ((event: RunLogEvent) => void) | null = null;
    const cancelRun = vi.fn<TransportClient["cancelRun"]>().mockResolvedValue({
      ok: true,
      runId: "run-202",
    });

    render(
      <App
        transport={makeTransport({
          startCoverageRun: vi.fn().mockResolvedValue({
            runId: "run-202",
            command: "dotnet test --collect",
            status: "running",
            startedAt: "2026-12-26T10:35:00.000Z",
          }),
          cancelRun,
          subscribeRunLogs: vi.fn().mockImplementation((_runId, onEvent) => {
            emitEvent = onEvent;
            return () => {};
          }),
        })}
      />,
    );

    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Run Coverage Now" })).toBeTruthy();
    });

    fireEvent.click(screen.getByRole("button", { name: "Run Coverage Now" }));

    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Cancel Run" })).toBeTruthy();
    });

    fireEvent.click(screen.getByRole("button", { name: "Cancel Run" }));

    await waitFor(() => {
      expect(cancelRun).toHaveBeenCalledWith("run-202");
    });

    act(() => {
      emitEvent?.({
        runId: "run-202",
        type: "complete",
        timestamp: "2026-12-26T10:35:03.000Z",
        status: "cancelled",
        message: "Run cancelled.",
      });
    });

    await waitFor(() => {
      expect(screen.getByTestId("runner-status-badge").textContent).toContain("cancelled");
      expect(screen.queryByRole("button", { name: "Cancel Run" })).toBeNull();
    });
  });

  it("lets users pick a specific polyglot runner, replays it via Re-run, and surfaces 400 custom command errors inline", async () => {
    let emitEvent: ((event: RunLogEvent) => void) | null = null;
    const listRunnerCommands = vi.fn().mockResolvedValue([
      {
        label: "Vitest coverage (ts-app)",
        ecosystem: "node-ts" as const,
        projectPath: "ts-app",
        displayCommand: "npx vitest run --coverage",
      },
      {
        label: "dotnet test coverage (dotnet-api)",
        ecosystem: "dotnet" as const,
        projectPath: "dotnet-api",
        displayCommand: 'dotnet test DotNetApi.sln "--collect:XPlat Code Coverage"',
      },
    ]);

    const startCoverageRun = vi
      .fn<TransportClient["startCoverageRun"]>()
      .mockResolvedValueOnce({
        runId: "run-dotnet-1",
        command: 'dotnet test DotNetApi.sln "--collect:XPlat Code Coverage"',
        status: "running",
        startedAt: "2026-12-28T10:00:00.000Z",
      })
      .mockResolvedValueOnce({
        runId: "run-dotnet-2",
        command: 'dotnet test DotNetApi.sln "--collect:XPlat Code Coverage"',
        status: "running",
        startedAt: "2026-12-28T10:01:00.000Z",
      })
      .mockRejectedValueOnce(
        new TransportError(
          'Command override contains forbidden shell metacharacter ";".',
          400,
          "/api/runs",
        ),
      );

    render(
      <App
        transport={makeTransport({
          listRunnerCommands,
          startCoverageRun,
          subscribeRunLogs: vi.fn().mockImplementation((_runId, onEvent) => {
            emitEvent = onEvent;
            return () => {};
          }),
        })}
      />,
    );

    await waitFor(() => {
      expect(listRunnerCommands).toHaveBeenCalledWith("/repo");
    });

    // Open split-button menu and choose the dotnet-api runner
    fireEvent.click(
      screen.getByRole("button", { name: "Select coverage runner or custom command" }),
    );
    fireEvent.click(screen.getByRole("menuitem", { name: /dotnet test coverage \(dotnet-api\)/i }));

    await waitFor(() => {
      expect(startCoverageRun).toHaveBeenCalledWith({
        workspacePath: "/repo",
        mode: "coverage",
        ecosystem: "dotnet",
        projectPath: "dotnet-api",
      });
    });

    // Fail the run so Re-run becomes available
    act(() => {
      emitEvent?.({
        runId: "run-dotnet-1",
        type: "complete",
        timestamp: "2026-12-28T10:00:05.000Z",
        status: "failed",
        exitCode: 1,
        message: "Test run failed.",
      });
    });

    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Re-run" })).toBeTruthy();
    });

    // Re-run replays the exact dotnet-api request
    fireEvent.click(screen.getByRole("button", { name: "Re-run" }));

    await waitFor(() => {
      expect(startCoverageRun).toHaveBeenNthCalledWith(2, {
        workspacePath: "/repo",
        mode: "coverage",
        ecosystem: "dotnet",
        projectPath: "dotnet-api",
      });
    });

    // Finish the second run so the dropdown is enabled again
    act(() => {
      emitEvent?.({
        runId: "run-dotnet-2",
        type: "complete",
        timestamp: "2026-12-28T10:01:05.000Z",
        status: "completed",
        exitCode: 0,
      });
    });

    await waitFor(() => {
      const trigger = screen.getByRole("button", {
        name: "Select coverage runner or custom command",
      }) as HTMLButtonElement;
      expect(trigger.disabled).toBe(false);
    });

    // Enter an unsafe custom command and verify the 400 error renders inline
    fireEvent.click(
      screen.getByRole("button", { name: "Select coverage runner or custom command" }),
    );
    fireEvent.click(screen.getByRole("menuitem", { name: /Custom command/i }));
    fireEvent.change(screen.getByLabelText("Custom coverage command"), {
      target: { value: "vitest; echo pwned" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Run Command" }));

    await waitFor(() => {
      expect(screen.getByTestId("custom-command-error").textContent).toContain(
        'forbidden shell metacharacter ";"',
      );
    });
  });
});

describe("App Run Mutation Audit (T18)", () => {
  it("shows loading state and displays non-fatal setup notice banner when Stryker is unavailable", async () => {
    const setupHint =
      "StrykerJS is not installed in this workspace. Install it with: pnpm add -D @stryker-mutator/core @stryker-mutator/vitest-runner";

    let resolveAudit: ((value: MutationAuditResponse) => void) | null = null;
    const startMutationAudit = vi.fn<TransportClient["startMutationAudit"]>().mockImplementation(
      () =>
        new Promise<MutationAuditResponse>((resolve) => {
          resolveAudit = resolve;
        }),
    );

    const fileDetail: FileDetailResponse = {
      file: DIFF_FILE,
      language: "typescript",
      content: "export function pay() { return true; }",
    };

    render(
      <App
        transport={makeTransport({
          getFileDetail: vi.fn().mockResolvedValue(fileDetail),
          startMutationAudit,
        })}
      />,
    );

    await waitFor(() => {
      expect(screen.getByText("payment-client.ts")).toBeTruthy();
    });

    fireEvent.click(screen.getByText("payment-client.ts"));

    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Run Mutation Audit" })).toBeTruthy();
    });

    fireEvent.click(screen.getByRole("button", { name: "Run Mutation Audit" }));

    await waitFor(() => {
      expect(startMutationAudit).toHaveBeenCalledWith({
        workspacePath: "/repo",
        filePath: "ts-app/src/payment-client.ts",
        ecosystem: "node-ts",
      });
      const loadingBtn = screen.getByRole("button", {
        name: "Running Audit…",
      }) as HTMLButtonElement;
      expect(loadingBtn.disabled).toBe(true);
    });

    act(() => {
      resolveAudit?.({
        status: "unavailable",
        available: false,
        setupHint,
        filePath: "ts-app/src/payment-client.ts",
        ecosystem: "node-ts",
      });
    });

    await waitFor(() => {
      const banner = screen.getByTestId("mutation-unavailable-banner");
      expect(banner.textContent).toContain(setupHint);
      expect(screen.getByRole("button", { name: "Run Mutation Audit" })).toBeTruthy();
    });

    fireEvent.click(screen.getByRole("button", { name: "Dismiss mutation audit notice" }));
    expect(screen.queryByTestId("mutation-unavailable-banner")).toBeNull();
  });

  it("refreshes analysis and fileDetail on completion to show surviving-mutant gutter markers, elevated Risk Score, and advisory", async () => {
    const cleanFile = {
      ...DIFF_FILE,
      path: "ts-app/src/eligibility.ts",
      isCoverageStale: false,
      coveredLines: [1, 2, 3],
      uncoveredLines: [],
      totalLines: 3,
      lineCoveragePct: 100,
      totalBranches: 2,
      coveredBranches: 2,
      branchCoveragePct: 100,
      riskScore: 0,
      survivingMutants: [],
      advisories: [],
    };

    const mutatedFile = {
      ...cleanFile,
      riskScore: 9.4,
      survivingMutants: [
        {
          id: "ts-eq-1",
          mutatorName: "EqualityOperator",
          status: "Survived" as const,
          original: "age >= 18",
          replacement: "age > 18",
          description: "Boundary flip survived: age >= 18 -> age > 18",
          startLine: 2,
          endLine: 2,
          symbolName: "isEligible",
        },
      ],
      advisories: [
        {
          id: "adv-mut-1",
          filePath: "ts-app/src/eligibility.ts",
          symbolName: "isEligible",
          category: "surviving-mutant" as const,
          severity: "high" as const,
          title: "Surviving mutant: EqualityOperator (age >= 18 -> age > 18)",
          message: "Tests passed when age >= 18 was mutated to age > 18.",
          remediationHint: "Add a boundary test asserting isEligible(18) === true.",
          startLine: 2,
          endLine: 2,
          linkedTestFiles: [],
        },
      ],
    };

    const initialAnalysis = makeAnalysis([cleanFile], 0);
    const updatedAnalysis = makeAnalysis([mutatedFile], 0);
    updatedAnalysis.summary = {
      ...updatedAnalysis.summary,
      survivingMutantCount: 1,
      totalAdvisories: 1,
    };

    const eligibilitySource = [
      "export function isEligible(age: number): boolean {",
      "  return age >= 18;",
      "}",
    ].join("\n");

    const getAnalysis = vi
      .fn<TransportClient["getAnalysis"]>()
      .mockResolvedValueOnce(initialAnalysis)
      .mockResolvedValueOnce(updatedAnalysis);

    const getFileDetail = vi
      .fn<TransportClient["getFileDetail"]>()
      .mockResolvedValueOnce({
        file: cleanFile,
        language: "typescript",
        content: eligibilitySource,
      })
      .mockResolvedValueOnce({
        file: mutatedFile,
        language: "typescript",
        content: eligibilitySource,
      });

    const startMutationAudit = vi.fn<TransportClient["startMutationAudit"]>().mockResolvedValue({
      runId: "mut-1",
      command: "npx --no-install stryker run --mutate ts-app/src/eligibility.ts",
      status: "completed",
      startedAt: "2026-12-26T10:40:00.000Z",
      available: true,
      filePath: "ts-app/src/eligibility.ts",
      ecosystem: "node-ts",
      file: mutatedFile,
      survivingMutants: mutatedFile.survivingMutants,
      mutantsCount: 1,
      reportPath: "reports/mutation/mutation.json",
      summary: updatedAnalysis.summary,
    });

    render(
      <App
        transport={makeTransport({
          getAnalysis,
          getFileDetail,
          startMutationAudit,
        })}
      />,
    );

    await waitFor(() => {
      expect(screen.getByText("eligibility.ts")).toBeTruthy();
    });

    fireEvent.click(screen.getByText("eligibility.ts"));

    await waitFor(() => {
      expect(screen.getByTestId("advisory-empty-state")).toBeTruthy();
      expect(screen.queryByTestId("mutant-gutter-line-2")).toBeNull();
    });

    fireEvent.click(screen.getByRole("button", { name: "Run Mutation Audit" }));

    await waitFor(() => {
      expect(startMutationAudit).toHaveBeenCalledWith({
        workspacePath: "/repo",
        filePath: "ts-app/src/eligibility.ts",
        ecosystem: "node-ts",
      });
      expect(getAnalysis).toHaveBeenCalledTimes(2);
      expect(getFileDetail).toHaveBeenCalledTimes(2);
      expect(screen.getByTestId("mutant-gutter-line-2")).toBeTruthy();
      expect(screen.getByTestId("mutant-inline-callout").textContent).toContain(
        "age >= 18 -> age > 18",
      );
      expect(screen.getByTestId("advisory-group-surviving-mutant").textContent).toContain(
        "age >= 18 -> age > 18",
      );
      expect(screen.getByText("9.4")).toBeTruthy();
    });
  });
});

describe("App TestingSetupBanner", () => {
  it("renders missing testing setup gaps with project paths and remediation hints", async () => {
    const analysis: WorkspaceAnalysis = {
      ...makeAnalysis([], 0),
      testingSetupGaps: [
        {
          id: "placeholder-test-script:ts-app",
          projectPath: "ts-app",
          projectName: "ts-app",
          ecosystem: "node-ts",
          category: "placeholder-test-script",
          severity: "high",
          title: "Placeholder test script",
          message: 'Project "ts-app" has a placeholder "test" script.',
          remediationHint: 'Replace scripts.test with "vitest run".',
        },
        {
          id: "missing-dotnet-test-project:dotnet-api",
          projectPath: "dotnet-api",
          projectName: "DotNetApi",
          ecosystem: "dotnet",
          category: "missing-dotnet-test-project",
          severity: "high",
          title: "Missing .NET test project",
          message: "No companion test project found.",
          remediationHint: "Create a test project with xUnit and coverlet.collector.",
        },
      ],
    };

    render(
      <App
        transport={makeTransport({
          getAnalysis: vi.fn().mockResolvedValue(analysis),
        })}
      />,
    );

    const banner = await screen.findByTestId("testing-setup-banner");
    expect(banner.textContent).toContain("Missing Testing Setup");
    expect(banner.textContent).toContain("2 gaps");
    expect(banner.textContent).toContain("Placeholder test script");
    expect(banner.textContent).toContain("ts-app");
    expect(banner.textContent).toContain('Replace scripts.test with "vitest run".');
    expect(banner.textContent).toContain("Missing .NET test project");
    expect(banner.textContent).toContain("dotnet-api");

    fireEvent.click(screen.getByRole("button", { name: /Missing Testing Setup/i }));
    expect(banner.textContent).not.toContain("Placeholder test script");
  });

  it("triggers configureTestingSetup when clicking Configure and refreshes the banner", async () => {
    const initialAnalysis: WorkspaceAnalysis = {
      ...makeAnalysis([], 0),
      testingSetupGaps: [
        {
          id: "placeholder-test-script:ts-app",
          projectPath: "ts-app",
          projectName: "ts-app",
          ecosystem: "node-ts",
          category: "placeholder-test-script",
          severity: "high",
          title: "Placeholder test script",
          message: 'Project "ts-app" has a placeholder "test" script.',
          remediationHint: 'Replace scripts.test with "vitest run".',
        },
      ],
    };

    const refreshedAnalysis: WorkspaceAnalysis = {
      ...makeAnalysis([], 0),
      testingSetupGaps: [],
    };

    const configureTestingSetup = vi
      .fn<TransportClient["configureTestingSetup"]>()
      .mockResolvedValue({
        applied: true,
        summary: 'Configured scripts.test as "vitest run" in ts-app/package.json.',
        createdFiles: [],
        modifiedFiles: ["ts-app/package.json"],
        nextSteps: ["Run `pnpm install` to install added devDependencies."],
        analysis: refreshedAnalysis,
      });

    render(
      <App
        transport={makeTransport({
          getAnalysis: vi.fn().mockResolvedValue(initialAnalysis),
          configureTestingSetup,
        })}
      />,
    );

    const configureButton = await screen.findByRole("button", {
      name: "Configure Placeholder test script for ts-app",
    });
    fireEvent.click(configureButton);

    await waitFor(() => {
      expect(configureTestingSetup).toHaveBeenCalledWith({
        workspacePath: "/repo",
        category: "placeholder-test-script",
        projectPath: "ts-app",
        projectName: "ts-app",
        ecosystem: "node-ts",
        diffOnly: false,
      });
      expect(screen.queryByTestId("testing-setup-banner")).toBeNull();
      expect(screen.getByTestId("app-toast").textContent).toContain(
        'Configured scripts.test as "vitest run" in ts-app/package.json.',
      );
    });
  });
});

describe("App expandable warnings and report diagnostics", () => {
  it("expands all analysis warnings and opens loaded coverage report diagnostics popover", async () => {
    const analysis: WorkspaceAnalysis = {
      ...makeAnalysis([DIFF_FILE, OTHER_FILE], 1),
      warnings: [
        "Roslyn analyzer fallback used for dotnet-api.",
        "Skipped malformed coverage report at reports/legacy.xml.",
      ],
      reports: [
        {
          format: "istanbul-json",
          ecosystem: "node-ts",
          path: "golden-reports/coverage-final.json",
          generatedAt: "2026-12-26T00:00:00.000Z",
          isStale: true,
          fileCount: 2,
        },
        {
          format: "lcov",
          ecosystem: "node-ts",
          path: "ts-app/coverage/lcov.info",
          isStale: false,
          fileCount: 1,
        },
      ],
      summary: {
        ...makeAnalysis([DIFF_FILE, OTHER_FILE], 1).summary,
        excludedFiles: 4,
      },
    };

    render(
      <App
        transport={makeTransport({
          getAnalysis: vi.fn().mockResolvedValue(analysis),
        })}
      />,
    );

    const warningsBanner = await screen.findByTestId("analysis-warnings-banner");
    expect(warningsBanner.textContent).toContain("+1 more");
    expect(warningsBanner.textContent).not.toContain("Skipped malformed coverage report");

    const warningToggle = warningsBanner.querySelector("button");
    expect(warningToggle).toBeTruthy();
    if (warningToggle) {
      fireEvent.click(warningToggle);
    }

    await waitFor(() => {
      expect(warningsBanner.textContent).toContain("Roslyn analyzer fallback used for dotnet-api.");
      expect(warningsBanner.textContent).toContain(
        "Skipped malformed coverage report at reports/legacy.xml.",
      );
    });

    const diagnosticsTrigger = screen.getByTestId("report-diagnostics-trigger");
    fireEvent.click(diagnosticsTrigger);

    const panel = screen.getByTestId("report-diagnostics-panel");
    expect(panel.textContent).toContain("golden-reports/coverage-final.json");
    expect(panel.textContent).toContain("ts-app/coverage/lcov.info");
    expect(panel.textContent).toContain("Excluded noise files");
    expect(panel.textContent).toContain("4");
  });
});

describe("App clickable KPI cards", () => {
  it("filters Priority Queue when clicking Uncovered Branches or High-Risk Items KPI cards and resets cleanly", async () => {
    const cleanFile = {
      ...DIFF_FILE,
      path: "ts-app/src/clean.ts",
      inCurrentDiff: false,
      changedLinesInDiff: [],
      isCoverageStale: false,
      uncoveredLines: [],
      coveredLines: [1, 2, 3, 4],
      lineCoveragePct: 100,
      totalBranches: 2,
      coveredBranches: 2,
      branchCoveragePct: 100,
      riskScore: 0,
    };
    const branchOnlyFile = {
      ...DIFF_FILE,
      path: "ts-app/src/partial.ts",
      inCurrentDiff: false,
      changedLinesInDiff: [],
      isCoverageStale: false,
      uncoveredLines: [],
      coveredLines: [1, 2, 3, 4],
      lineCoveragePct: 100,
      totalBranches: 4,
      coveredBranches: 3,
      branchCoveragePct: 75,
      riskScore: 4.5,
    };
    const analysis = makeAnalysis([DIFF_FILE, branchOnlyFile, cleanFile], 1);

    render(
      <App
        transport={makeTransport({
          getAnalysis: vi.fn().mockResolvedValue(analysis),
        })}
      />,
    );

    await waitFor(() => {
      expect(screen.getByText("payment-client.ts")).toBeTruthy();
      expect(screen.getByText("partial.ts")).toBeTruthy();
      expect(screen.getByText("clean.ts")).toBeTruthy();
    });

    const uncoveredKpi = screen.getByRole("button", { name: /Uncovered Branches/i });
    const highRiskKpi = screen.getByRole("button", { name: /High-Risk Items/i });
    const analyzedFilesKpi = screen.getByRole("button", { name: /Analyzed Files/i });

    // Click Uncovered Branches KPI -> hides clean.ts
    fireEvent.click(uncoveredKpi);
    expect(uncoveredKpi.getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByText("payment-client.ts")).toBeTruthy();
    expect(screen.getByText("partial.ts")).toBeTruthy();
    expect(screen.queryByText("clean.ts")).toBeNull();

    // Click High-Risk Items KPI -> keeps only payment-client.ts
    fireEvent.click(highRiskKpi);
    expect(highRiskKpi.getAttribute("aria-pressed")).toBe("true");
    expect(uncoveredKpi.getAttribute("aria-pressed")).toBe("false");
    expect(screen.getByText("payment-client.ts")).toBeTruthy();
    expect(screen.queryByText("partial.ts")).toBeNull();
    expect(screen.queryByText("clean.ts")).toBeNull();

    // Click Reset Filters -> restores all 3 rows
    fireEvent.click(screen.getByRole("button", { name: /Reset Filters/i }));
    expect(highRiskKpi.getAttribute("aria-pressed")).toBe("false");
    expect(screen.getByText("clean.ts")).toBeTruthy();
    expect(screen.getByText("partial.ts")).toBeTruthy();

    // Click High-Risk Items again, then click Analyzed Files KPI to reset
    fireEvent.click(highRiskKpi);
    expect(screen.queryByText("clean.ts")).toBeNull();
    fireEvent.click(analyzedFilesKpi);
    expect(screen.getByText("clean.ts")).toBeTruthy();
  });
});
