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
    listDirectories: vi.fn().mockResolvedValue({
      currentPath: "/Users/dev/repos",
      parentPath: "/Users/dev",
      entries: [],
    }),
    pickDirectory: vi.fn().mockResolvedValue({ cancelled: true }),
    selectWorkspace: vi.fn(),
    getAnalysis: vi.fn(),
    getFileDetail: vi.fn(),
    startCoverageRun: vi.fn(),
    startMutationAudit: vi.fn(),
    cancelRun: vi.fn(),
    subscribeRunLogs: vi.fn(() => () => {}),
    exportArtifact: vi.fn(),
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
