// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import type { TransportClient } from "@ata/shared";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WorkspacePickerModal } from "./WorkspacePickerModal";

afterEach(cleanup);

function createMockTransport(overrides: Partial<TransportClient> = {}): TransportClient {
  return {
    getHealth: vi.fn().mockResolvedValue({ ok: true, version: "0.1.0" }),
    listRecentWorkspaces: vi.fn().mockResolvedValue([]),
    removeRecentWorkspace: vi.fn().mockResolvedValue([]),
    listDirectories: vi.fn().mockResolvedValue({
      currentPath: "/Users/dev/repos",
      parentPath: "/Users/dev",
      entries: [],
    }),
    pickDirectory: vi.fn().mockResolvedValue({ cancelled: true }),
    selectWorkspace: vi.fn(),
    getAnalysis: vi.fn(),
    getFileDetail: vi.fn(),
    listRunnerCommands: vi.fn().mockResolvedValue([]),
    startCoverageRun: vi.fn(),
    startMutationAudit: vi.fn(),
    cancelRun: vi.fn(),
    subscribeRunLogs: vi.fn(() => () => {}),
    exportArtifact: vi.fn(),
    configureTestingSetup: vi.fn(),
    ...overrides,
  };
}

describe("WorkspacePickerModal native folder picker", () => {
  it("opens the native folder picker and selects the chosen workspace", async () => {
    const pickDirectory = vi.fn().mockResolvedValue({
      cancelled: false,
      path: "/Users/dev/repos/MyApp",
    });
    const transport = createMockTransport({ pickDirectory });
    const onSelectWorkspace = vi.fn().mockResolvedValue(undefined);
    const onClose = vi.fn();

    render(
      <WorkspacePickerModal
        isOpen
        activeWorkspacePath="/Users/dev/repos"
        transport={transport}
        onClose={onClose}
        onSelectWorkspace={onSelectWorkspace}
      />,
    );

    const button = await screen.findByRole("button", { name: /Choose Folder/i });
    fireEvent.click(button);

    await waitFor(() => {
      expect(pickDirectory).toHaveBeenCalledWith({ initialPath: "/Users/dev/repos" });
      expect(onSelectWorkspace).toHaveBeenCalledWith("/Users/dev/repos/MyApp");
      expect(onClose).toHaveBeenCalledTimes(1);
    });
  });

  it("stays open without error when user cancels the OS dialog", async () => {
    const pickDirectory = vi.fn().mockResolvedValue({ cancelled: true });
    const transport = createMockTransport({ pickDirectory });
    const onSelectWorkspace = vi.fn();
    const onClose = vi.fn();

    render(
      <WorkspacePickerModal
        isOpen
        activeWorkspacePath="/Users/dev/repos"
        transport={transport}
        onClose={onClose}
        onSelectWorkspace={onSelectWorkspace}
      />,
    );

    fireEvent.click(await screen.findByRole("button", { name: /Choose Folder/i }));

    await waitFor(() => expect(pickDirectory).toHaveBeenCalledTimes(1));
    expect(onSelectWorkspace).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("shows a non-fatal hint when native folder picker is unavailable", async () => {
    const pickDirectory = vi.fn().mockResolvedValue({
      cancelled: true,
      unavailable: true,
      reason: "Native folder picker requires 'zenity' or 'kdialog' on Linux.",
    });
    const transport = createMockTransport({ pickDirectory });

    render(
      <WorkspacePickerModal
        isOpen
        activeWorkspacePath="/Users/dev/repos"
        transport={transport}
        onClose={vi.fn()}
        onSelectWorkspace={vi.fn()}
      />,
    );

    fireEvent.click(await screen.findByRole("button", { name: /Choose Folder/i }));

    const notice = await screen.findByRole("status");
    expect(notice).toHaveTextContent(/zenity/i);
  });
});

describe("WorkspacePickerModal footer overflow protection", () => {
  it("constrains grid columns and truncates long selected paths without clipping footer actions", async () => {
    const longPath =
      "/Users/developer/Documents/engineering/monorepos/very-long-organization-name/AppTestingAdvisor/fixtures/polyglot-sample/packages/deeply-nested-workspace";
    const transport = createMockTransport({
      listDirectories: vi.fn().mockResolvedValue({
        currentPath: longPath,
        parentPath: "/Users/developer/Documents",
        entries: [],
      }),
    });

    const { container } = render(
      <WorkspacePickerModal
        isOpen
        activeWorkspacePath={longPath}
        transport={transport}
        onClose={vi.fn()}
        onSelectWorkspace={vi.fn()}
      />,
    );

    const selectedLabel = await screen.findByText(`Selected: ${longPath}`);
    expect(selectedLabel).toHaveAttribute("title", longPath);
    expect(selectedLabel).toHaveClass("min-w-0", "flex-1", "truncate");

    const cancelButton = screen.getByRole("button", { name: "Cancel" });
    const openButton = screen.getByRole("button", { name: "Open This Folder" });
    expect(cancelButton).toHaveClass("shrink-0", "whitespace-nowrap");
    expect(openButton).toHaveClass("shrink-0", "whitespace-nowrap");

    const sidebar = container.querySelector("aside");
    expect(sidebar).toHaveClass("min-w-0");

    const directoryColumn = sidebar?.nextElementSibling;
    expect(directoryColumn).toHaveClass("min-w-0");
  });
});

describe("WorkspacePickerModal recent workspace removal", () => {
  it("removes a recent workspace immediately without opening it and displays empty state once cleared", async () => {
    const recentItem = {
      path: "/Users/dev/repos/TempFixture",
      name: "TempFixture",
      lastOpenedAt: "2026-12-28T10:00:00.000Z",
      ecosystems: ["node-ts" as const],
    };
    const removeRecentWorkspace = vi.fn().mockResolvedValue([]);
    const onSelectWorkspace = vi.fn();
    const transport = createMockTransport({
      listRecentWorkspaces: vi.fn().mockResolvedValue([recentItem]),
      removeRecentWorkspace,
    });

    render(
      <WorkspacePickerModal
        isOpen
        activeWorkspacePath="/Users/dev/repos/Other"
        transport={transport}
        onClose={vi.fn()}
        onSelectWorkspace={onSelectWorkspace}
      />,
    );

    const removeButton = await screen.findByRole("button", {
      name: "Remove TempFixture from recent workspaces",
    });
    fireEvent.click(removeButton);

    await waitFor(() => {
      expect(removeRecentWorkspace).toHaveBeenCalledWith("/Users/dev/repos/TempFixture");
      expect(screen.getByText("No recent workspaces yet.")).toBeInTheDocument();
    });
    expect(onSelectWorkspace).not.toHaveBeenCalled();
  });

  it("shows an error alert and preserves the list when removeRecentWorkspace fails", async () => {
    const recentItem = {
      path: "/Users/dev/repos/KeepMe",
      name: "KeepMe",
      lastOpenedAt: "2026-12-28T10:00:00.000Z",
      ecosystems: ["dotnet" as const],
    };
    const removeRecentWorkspace = vi
      .fn()
      .mockRejectedValue(new Error("Forbidden: missing or invalid session token."));
    const transport = createMockTransport({
      listRecentWorkspaces: vi.fn().mockResolvedValue([recentItem]),
      removeRecentWorkspace,
    });

    render(
      <WorkspacePickerModal
        isOpen
        activeWorkspacePath="/Users/dev/repos/Other"
        transport={transport}
        onClose={vi.fn()}
        onSelectWorkspace={vi.fn()}
      />,
    );

    const removeButton = await screen.findByRole("button", {
      name: "Remove KeepMe from recent workspaces",
    });
    fireEvent.click(removeButton);

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(/missing or invalid session token/i);
    expect(screen.getByText("KeepMe")).toBeInTheDocument();
  });
});
