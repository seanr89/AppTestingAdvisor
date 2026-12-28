import type {
  DirectoryEntry,
  DirectoryListing,
  Ecosystem,
  FileAnalysisRecord,
  SurvivingMutant,
  TestingSetupGapCategory,
  WorkspaceAnalysis,
  WorkspaceSummary,
} from "./schema.js";

export type { DirectoryEntry, DirectoryListing };

export type ExportFormat = "markdown" | "json" | "agent-prompt";

export type RunMode = "coverage" | "mutation";

export type RunStatus = "queued" | "running" | "completed" | "failed" | "cancelled";

export type SourceLanguage =
  "typescript" | "javascript" | "csharp" | "dart" | "json" | "xml" | "text";

export interface PathMapping {
  from: string;
  to: string;
}

export interface RecentWorkspace {
  path: string;
  name: string;
  lastOpenedAt: string;
  ecosystems: Ecosystem[];
}

export interface WorkspaceSelectRequest {
  path: string;
  diffOnly?: boolean;
  baseBranch?: string;
  reportPaths?: string[];
  pathMappings?: PathMapping[];
}

export interface DirectoryListRequest {
  path?: string;
}

export type DirectoryListResponse = DirectoryListing;

export interface PickDirectoryRequest {
  initialPath?: string;
}

export interface PickDirectoryResponse {
  cancelled: boolean;
  path?: string;
  unavailable?: boolean;
  reason?: string;
}

export interface FileDetailResponse {
  file: FileAnalysisRecord;
  content: string;
  language: SourceLanguage;
}

export interface DetectedRunnerCommand {
  label: string;
  ecosystem: Ecosystem;
  projectPath: string;
  displayCommand: string;
}

export interface RunCommandsResponse {
  commands: DetectedRunnerCommand[];
}

export interface RunStartRequest {
  workspacePath: string;
  ecosystem?: Ecosystem;
  projectPath?: string;
  filePath?: string;
  mode?: RunMode;
  /** Optional explicit user override command string (safely parsed with no shell interpolation). */
  command?: string;
}

export interface RunStartResponse {
  runId: string;
  command: string;
  status: RunStatus;
  startedAt: string;
}

export interface RunCancelResponse {
  ok: boolean;
  runId: string;
}

export interface RunLogEvent {
  runId: string;
  type: "stdout" | "stderr" | "status" | "complete" | "error";
  timestamp: string;
  line?: string;
  status?: RunStatus;
  exitCode?: number | null;
  message?: string;
}

export interface MutationAuditRequest {
  workspacePath: string;
  filePath: string;
  ecosystem: Ecosystem;
  projectPath?: string;
}

export interface MutationAuditUnavailableResponse {
  status: "unavailable";
  available: false;
  setupHint: string;
  filePath: string;
  ecosystem: Ecosystem;
}

export interface MutationAuditCompletedResponse extends RunStartResponse {
  status: "completed";
  available: true;
  filePath: string;
  ecosystem: Ecosystem;
  file: FileAnalysisRecord;
  survivingMutants: SurvivingMutant[];
  mutantsCount: number;
  reportPath: string;
  summary: WorkspaceSummary;
}

export type MutationAuditResponse =
  MutationAuditUnavailableResponse | MutationAuditCompletedResponse;

export interface ExportRequest {
  workspacePath: string;
  format: ExportFormat;
  filePath?: string;
  symbolId?: string;
  diffOnly?: boolean;
}

export interface ExportResponse {
  format: ExportFormat;
  content: string;
  filename?: string;
}

export interface ConfigureTestingSetupRequest {
  workspacePath: string;
  category: TestingSetupGapCategory;
  projectPath: string;
  projectName?: string;
  ecosystem?: Ecosystem;
  diffOnly?: boolean;
}

export interface ConfigureTestingSetupResponse {
  applied: boolean;
  summary: string;
  createdFiles: string[];
  modifiedFiles: string[];
  nextSteps: string[];
  analysis: WorkspaceAnalysis;
}

export interface HealthResponse {
  ok: boolean;
  version: string;
  workspacePath?: string;
}

/**
 * Transport-decoupled client interface used by `@ata/ui`.
 * Implemented over localhost HTTP/SSE today; replaceable by a Tauri v2 IPC bridge later.
 */
export interface TransportClient {
  getHealth(): Promise<HealthResponse>;
  listRecentWorkspaces(): Promise<RecentWorkspace[]>;
  removeRecentWorkspace(workspacePath: string): Promise<RecentWorkspace[]>;
  listDirectories(request?: DirectoryListRequest): Promise<DirectoryListResponse>;
  pickDirectory(request?: PickDirectoryRequest): Promise<PickDirectoryResponse>;
  selectWorkspace(request: WorkspaceSelectRequest): Promise<WorkspaceAnalysis>;
  getAnalysis(workspacePath: string, options?: { diffOnly?: boolean }): Promise<WorkspaceAnalysis>;
  getFileDetail(workspacePath: string, filePath: string): Promise<FileDetailResponse>;
  listRunnerCommands(workspacePath: string): Promise<DetectedRunnerCommand[]>;
  startCoverageRun(request: RunStartRequest): Promise<RunStartResponse>;
  startMutationAudit(request: MutationAuditRequest): Promise<MutationAuditResponse>;
  cancelRun(runId: string): Promise<RunCancelResponse>;
  subscribeRunLogs(
    runId: string,
    onEvent: (event: RunLogEvent) => void,
    onError?: (error: Error) => void,
  ): () => void;
  exportArtifact(request: ExportRequest): Promise<ExportResponse>;
  configureTestingSetup(
    request: ConfigureTestingSetupRequest,
  ): Promise<ConfigureTestingSetupResponse>;
}
