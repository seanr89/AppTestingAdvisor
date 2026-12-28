import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import {
  buildStrykerNetCommand,
  type CheckStrykerNetAvailabilityOptions,
  checkStrykerNetAvailability,
  type RunStrykerNetOptions,
  runStrykerNetForFile,
  STRYKER_NET_SETUP_HINT,
} from "@ata/adapter-dotnet";
import {
  buildStrykerJsCommand,
  checkStrykerJsAvailability,
  type RunStrykerJsOptions,
  runStrykerJsForFile,
  STRYKER_JS_SETUP_HINT,
} from "@ata/adapter-node-ts";
import { type AdvisoryEngineInput, type AdvisorySymbolInput, rankAndAdviseFile } from "@ata/core";
import {
  type AdvisoryItem,
  type AdvisorySeverity,
  type Ecosystem,
  EcosystemSchema,
  type FileAnalysisRecord,
  type MutationAuditRequest,
  type RunStartResponse,
  type SurvivingMutant,
  type SymbolRecord,
  type WorkspaceAnalysis,
  type WorkspaceSummary,
} from "@ata/shared";
import { resolveSafeWorkspaceFilePath } from "./security.js";

const ACTIVE_MUTANT_STATUSES = new Set<SurvivingMutant["status"]>(["Survived", "NoCoverage"]);
const SEVERITY_RANK: Readonly<Record<AdvisorySeverity, number>> = {
  critical: 0,
  high: 1,
  medium: 2,
  low: 3,
};

export interface ParsedMutationAuditRequest
  extends Omit<MutationAuditRequest, "workspacePath" | "ecosystem"> {
  workspacePath?: string;
  ecosystem?: Ecosystem;
}

export interface MutationAuditOptions {
  /** Override StrykerJS availability probe for deterministic testing. */
  checkStrykerJsAvailability?: typeof checkStrykerJsAvailability;
  /** Override StrykerJS execution runner for deterministic testing. */
  runStrykerJsForFile?: typeof runStrykerJsForFile;
  /** Override Stryker.NET availability probe for deterministic testing. */
  checkStrykerNetAvailability?: typeof checkStrykerNetAvailability;
  /** Override Stryker.NET execution runner for deterministic testing. */
  runStrykerNetForFile?: typeof runStrykerNetForFile;
  /** Extra options forwarded to `runStrykerJsForFile` (e.g. injectable `runner`, `reportPath`). */
  strykerJsOptions?: Omit<RunStrykerJsOptions, "signal">;
  /** Extra options forwarded to `runStrykerNetForFile` (e.g. injectable `runner`, `reportPath`). */
  strykerNetOptions?: Omit<RunStrykerNetOptions, "signal">;
  /** Extra options forwarded to `checkStrykerNetAvailability`. */
  strykerNetAvailabilityOptions?: CheckStrykerNetAvailabilityOptions;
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

export interface MutationAuditRouteContext {
  getActiveAnalysis: () => WorkspaceAnalysis | null;
  applyFileAnalysisUpdate: (
    workspacePath: string,
    updatedFile: FileAnalysisRecord,
  ) => WorkspaceAnalysis | null;
  readJsonBody: (req: IncomingMessage) => Promise<unknown>;
  sendJson: (res: ServerResponse, statusCode: number, payload: unknown) => void;
  sendError: (res: ServerResponse, statusCode: number, error: string) => void;
  options?: MutationAuditOptions;
}

/**
 * Validates and parses a JSON body for `POST /api/mutation-audit`.
 * Accepts `MutationAuditRequest` (with `workspacePath` and `ecosystem` optional
 * because the active workspace and analyzed file record provide authoritative defaults).
 */
export function parseMutationAuditBody(
  raw: unknown,
): { ok: true; value: ParsedMutationAuditRequest } | { ok: false; error: string } {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return { ok: false, error: "Invalid mutation audit request body." };
  }

  const obj = raw as Record<string, unknown>;
  if (typeof obj.filePath !== "string" || obj.filePath.trim().length === 0) {
    return {
      ok: false,
      error: "Invalid mutation audit request: non-empty 'filePath' is required.",
    };
  }

  const parsed: ParsedMutationAuditRequest = {
    filePath: obj.filePath.trim(),
  };

  if (obj.workspacePath !== undefined) {
    if (typeof obj.workspacePath !== "string" || obj.workspacePath.trim().length === 0) {
      return {
        ok: false,
        error: "Invalid mutation audit request: 'workspacePath' must be a non-empty string.",
      };
    }
    parsed.workspacePath = obj.workspacePath.trim();
  }

  if (obj.ecosystem !== undefined) {
    const parsedEco = EcosystemSchema.safeParse(obj.ecosystem);
    if (!parsedEco.success) {
      return {
        ok: false,
        error:
          'Invalid mutation audit request: "ecosystem" must be "node-ts", "dotnet", or "flutter-dart".',
      };
    }
    parsed.ecosystem = parsedEco.data;
  }

  if (obj.projectPath !== undefined) {
    if (typeof obj.projectPath !== "string" || obj.projectPath.trim().length === 0) {
      return {
        ok: false,
        error: "Invalid mutation audit request: 'projectPath' must be a non-empty string.",
      };
    }
    parsed.projectPath = obj.projectPath.trim();
  }

  return { ok: true, value: parsed };
}

function findEnclosingSymbol(
  symbols: readonly SymbolRecord[],
  startLine: number,
  endLine: number,
  preferredId?: string,
  preferredName?: string,
): SymbolRecord | undefined {
  if (preferredId !== undefined) {
    const byId = symbols.find((s) => s.id === preferredId && s.kind !== "class");
    if (byId !== undefined) {
      return byId;
    }
  }
  if (preferredName !== undefined) {
    const byName = symbols.find((s) => s.name === preferredName && s.kind !== "class");
    if (byName !== undefined) {
      return byName;
    }
  }

  let best: SymbolRecord | undefined;
  let bestSpan = Number.POSITIVE_INFINITY;
  for (const sym of symbols) {
    if (sym.kind === "class") {
      continue;
    }
    if (startLine <= sym.endLine && endLine >= sym.startLine) {
      const span = sym.endLine - sym.startLine;
      const containsFully = startLine >= sym.startLine && endLine <= sym.endLine;
      if (containsFully && span < bestSpan) {
        best = sym;
        bestSpan = span;
      } else if (best === undefined) {
        best = sym;
      }
    }
  }
  return best;
}

function toPosixRelative(rootDir: string, absoluteFilePath: string): string {
  return path.relative(rootDir, absoluteFilePath).replace(/\\/g, "/");
}

function hasLocalStrykerJs(dirPath: string): boolean {
  const binName = process.platform === "win32" ? "stryker.cmd" : "stryker";
  if (existsSync(path.join(dirPath, "node_modules", ".bin", binName))) {
    return true;
  }
  const pkgPath = path.join(dirPath, "package.json");
  if (!existsSync(pkgPath)) {
    return false;
  }
  try {
    const pkg = JSON.parse(readFileSync(pkgPath, "utf8")) as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };
    return (
      pkg.devDependencies?.["@stryker-mutator/core"] !== undefined ||
      pkg.dependencies?.["@stryker-mutator/core"] !== undefined
    );
  } catch {
    return false;
  }
}

function hasLocalStrykerNetManifest(dirPath: string): boolean {
  const candidates = [
    path.join(dirPath, ".config", "dotnet-tools.json"),
    path.join(dirPath, "dotnet-tools.json"),
  ];
  for (const manifestPath of candidates) {
    if (!existsSync(manifestPath)) {
      continue;
    }
    try {
      const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as {
        tools?: Record<string, unknown>;
      };
      if (manifest.tools && "dotnet-stryker" in manifest.tools) {
        return true;
      }
    } catch {
      // Ignore malformed manifest.
    }
  }
  return false;
}

/**
 * Walks upward from `path.dirname(fileAbsPath)` stopping strictly below `workspaceRoot`
 * to detect a subproject directory containing a local Stryker installation/manifest.
 * Pure filesystem inspection — never spawns subprocesses.
 */
function findSubprojectWithLocalStryker(
  workspaceRoot: string,
  fileAbsPath: string,
  ecosystem: Ecosystem,
): string | null {
  const resolvedRoot = path.resolve(workspaceRoot);
  let current = path.dirname(path.resolve(fileAbsPath));

  while (current !== resolvedRoot && current.startsWith(`${resolvedRoot}${path.sep}`)) {
    const found =
      ecosystem === "node-ts" ? hasLocalStrykerJs(current) : hasLocalStrykerNetManifest(current);
    if (found) {
      return current;
    }
    const parent = path.dirname(current);
    if (parent === current) {
      break;
    }
    current = parent;
  }

  return null;
}

function dedupeAdvisories(items: readonly AdvisoryItem[]): AdvisoryItem[] {
  const byKey = new Map<string, AdvisoryItem>();
  for (const item of items) {
    const key = `${item.category}|${item.startLine}|${item.endLine}|${item.symbolId ?? ""}|${item.id}`;
    if (!byKey.has(key)) {
      byKey.set(key, item);
    }
  }

  return [...byKey.values()].sort((a, b) => {
    const sevDiff = SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity];
    if (sevDiff !== 0) {
      return sevDiff;
    }
    if (a.startLine !== b.startLine) {
      return a.startLine - b.startLine;
    }
    if (a.endLine !== b.endLine) {
      return a.endLine - b.endLine;
    }
    const catDiff = a.category.localeCompare(b.category);
    if (catDiff !== 0) {
      return catDiff;
    }
    return a.id.localeCompare(b.id);
  });
}

function mergeSurvivingMutants(
  incomingMutants: readonly SurvivingMutant[],
  symbols: readonly SymbolRecord[],
): SurvivingMutant[] {
  const byId = new Map<string, SurvivingMutant>();
  for (const mutant of incomingMutants) {
    if (!ACTIVE_MUTANT_STATUSES.has(mutant.status)) {
      continue;
    }
    const enclosing = findEnclosingSymbol(
      symbols,
      mutant.startLine,
      mutant.endLine,
      mutant.symbolId,
      mutant.symbolName,
    );
    const enriched: SurvivingMutant = {
      ...mutant,
      ...(mutant.symbolId === undefined && enclosing !== undefined
        ? { symbolId: enclosing.id }
        : {}),
      ...(mutant.symbolName === undefined && enclosing !== undefined
        ? { symbolName: enclosing.name }
        : {}),
    };
    byId.set(enriched.id, enriched);
  }
  return [...byId.values()];
}

/**
 * Merges Stryker surviving mutants into an existing {@link FileAnalysisRecord} and
 * re-runs `rankAndAdviseFile` so symbol/file risk scores, risk breakdowns, and
 * `surviving-mutant` advisories update cleanly while preserving prior
 * `untested-error-path` advisories that are not stored separately on `FileAnalysisRecord`.
 */
export function applySurvivingMutantsToFile(
  existingFile: FileAnalysisRecord,
  incomingMutants: readonly SurvivingMutant[],
): FileAnalysisRecord {
  const survivingMutants = mergeSurvivingMutants(incomingMutants, existingFile.symbols);

  const symbolInputs: AdvisorySymbolInput[] = existingFile.symbols.map((sym) => ({
    id: sym.id,
    name: sym.name,
    kind: sym.kind,
    visibility: sym.visibility,
    isExported: sym.isExported,
    isEndpoint: sym.isEndpoint,
    ...(sym.route !== undefined ? { route: sym.route } : {}),
    ...(sym.parentName !== undefined ? { parentName: sym.parentName } : {}),
    startLine: sym.startLine,
    endLine: sym.endLine,
    parameters: sym.parameters,
    cyclomaticComplexity: sym.cyclomaticComplexity,
    coveredLines: sym.coveredLines,
    uncoveredLines: sym.uncoveredLines,
    totalLines: sym.totalLines,
    coveredBranches: sym.coveredBranches,
    uncoveredBranches: sym.uncoveredBranches,
    totalBranches: sym.totalBranches,
    survivingMutants: 0,
  }));

  const engineInput: AdvisoryEngineInput = {
    relativePath: existingFile.path,
    ecosystem: existingFile.ecosystem,
    ...(existingFile.sourceRebasedFrom !== undefined
      ? { sourceRebasedFrom: existingFile.sourceRebasedFrom }
      : {}),
    gitChurn90d: existingFile.commits90d,
    changedLinesInDiff: existingFile.changedLinesInDiff,
    isCoverageStale: existingFile.isCoverageStale,
    ...(existingFile.coverageReportPath !== undefined
      ? { coverageReportPath: existingFile.coverageReportPath }
      : {}),
    ...(existingFile.sourceMtimeMs !== undefined
      ? { sourceMtimeMs: existingFile.sourceMtimeMs }
      : {}),
    ...(existingFile.reportMtimeMs !== undefined
      ? { reportMtimeMs: existingFile.reportMtimeMs }
      : {}),
    executedLines: existingFile.coveredLines,
    uncoveredLines: existingFile.uncoveredLines,
    ...(existingFile.lineHits !== undefined ? { lineHits: existingFile.lineHits } : {}),
    totalLines: existingFile.totalLines,
    lineCoveragePct: existingFile.lineCoveragePct,
    totalBranches: existingFile.totalBranches,
    coveredBranches: existingFile.coveredBranches,
    branchCoveragePct: existingFile.branchCoveragePct,
    branches: existingFile.branches,
    symbols: symbolInputs,
    linkedTestFiles: existingFile.linkedTestFiles,
    survivingMutants,
    excluded: existingFile.excluded,
    ...(existingFile.exclusionReason !== undefined
      ? { exclusionReason: existingFile.exclusionReason }
      : {}),
  };

  const reRanked = rankAndAdviseFile(engineInput);

  // Preserve prior `untested-error-path` advisories because raw `uncoveredErrorPaths`
  // are not persisted on `FileAnalysisRecord`.
  const symbolRiskById = new Map<string, number>();
  for (const sym of reRanked.symbols) {
    symbolRiskById.set(sym.id, sym.riskScore);
  }
  const preservedErrorAdvisories: AdvisoryItem[] = existingFile.advisories
    .filter((adv) => adv.category === "untested-error-path")
    .map((adv) => {
      const updatedRisk = adv.symbolId !== undefined ? symbolRiskById.get(adv.symbolId) : undefined;
      if (updatedRisk !== undefined && updatedRisk > 0) {
        return { ...adv, riskContribution: updatedRisk };
      }
      return adv;
    });

  const advisories = dedupeAdvisories([...reRanked.advisories, ...preservedErrorAdvisories]);
  const topAdvisoryCategory = advisories[0]?.category;

  const updated: FileAnalysisRecord = {
    ...reRanked,
    survivingMutants,
    advisories,
  };
  if (topAdvisoryCategory !== undefined) {
    updated.topAdvisoryCategory = topAdvisoryCategory;
  } else {
    delete updated.topAdvisoryCategory;
  }

  return updated;
}

function formatDisplayCommand(
  ecosystem: Ecosystem,
  projectRoot: string,
  relativeFile: string,
  options?: MutationAuditOptions,
): string {
  try {
    if (ecosystem === "node-ts") {
      const cmd = buildStrykerJsCommand(projectRoot, relativeFile, {
        configPath: options?.strykerJsOptions?.configPath,
        reporters: options?.strykerJsOptions?.reporters,
      });
      return [cmd.command, ...cmd.args].join(" ");
    }
    const cmd = buildStrykerNetCommand(projectRoot, relativeFile, {
      dotnetCommand: options?.strykerNetOptions?.dotnetCommand,
      configPath: options?.strykerNetOptions?.configPath,
      outputPath: options?.strykerNetOptions?.outputPath,
    });
    return [cmd.command, ...cmd.args].join(" ");
  } catch {
    return ecosystem === "node-ts"
      ? `npx --no-install stryker run --mutate ${relativeFile}`
      : `dotnet stryker --mutate ${relativeFile} --reporter json`;
  }
}

/**
 * Handles `POST /api/mutation-audit`.
 * Host, Origin, and session token checks are enforced by the server's `isMutating` guard.
 */
export async function handleMutationAuditRoute(
  req: IncomingMessage,
  res: ServerResponse,
  method: string,
  url: URL,
  ctx: MutationAuditRouteContext,
): Promise<boolean> {
  if (method !== "POST" || url.pathname !== "/api/mutation-audit") {
    return false;
  }

  const activeAnalysis = ctx.getActiveAnalysis();
  if (activeAnalysis === null) {
    ctx.sendError(res, 404, "No active workspace selected.");
    return true;
  }

  let rawBody: unknown;
  try {
    rawBody = await ctx.readJsonBody(req);
  } catch (error) {
    ctx.sendError(res, 400, error instanceof Error ? error.message : "Invalid request body.");
    return true;
  }

  const parsed = parseMutationAuditBody(rawBody);
  if (!parsed.ok) {
    ctx.sendError(res, 400, parsed.error);
    return true;
  }

  const request = parsed.value;
  if (request.workspacePath !== undefined) {
    const resolvedRequested = path.resolve(request.workspacePath);
    const resolvedActive = path.resolve(activeAnalysis.workspacePath);
    if (resolvedRequested !== resolvedActive) {
      ctx.sendError(
        res,
        400,
        `Requested workspacePath does not match the active workspace (${activeAnalysis.workspacePath}).`,
      );
      return true;
    }
  }

  const safeFile = resolveSafeWorkspaceFilePath(activeAnalysis.workspacePath, request.filePath);
  if (!safeFile.ok) {
    ctx.sendError(res, safeFile.reason === "traversal" ? 403 : 400, safeFile.message);
    return true;
  }

  const fileRecord = activeAnalysis.files.find((file) => file.path === safeFile.relativePosixPath);
  if (fileRecord === undefined) {
    ctx.sendError(
      res,
      404,
      `File not found in active workspace analysis: ${safeFile.relativePosixPath}`,
    );
    return true;
  }

  if (request.ecosystem !== undefined && request.ecosystem !== fileRecord.ecosystem) {
    ctx.sendError(
      res,
      400,
      `Requested ecosystem "${request.ecosystem}" does not match file ecosystem "${fileRecord.ecosystem}" for ${fileRecord.path}.`,
    );
    return true;
  }

  let projectRoot = activeAnalysis.workspacePath;
  let relativeFile = fileRecord.path;

  if (request.projectPath !== undefined && request.projectPath !== ".") {
    const safeProject = resolveSafeWorkspaceFilePath(
      activeAnalysis.workspacePath,
      request.projectPath,
    );
    if (!safeProject.ok) {
      ctx.sendError(res, safeProject.reason === "traversal" ? 403 : 400, safeProject.message);
      return true;
    }
    const relFromProject = toPosixRelative(safeProject.absolutePath, safeFile.absolutePath);
    if (
      relFromProject.length === 0 ||
      relFromProject.startsWith("..") ||
      path.isAbsolute(relFromProject)
    ) {
      ctx.sendError(
        res,
        400,
        `Target file "${fileRecord.path}" is not inside requested projectPath "${safeProject.relativePosixPath}".`,
      );
      return true;
    }
    projectRoot = safeProject.absolutePath;
    relativeFile = relFromProject;
  }

  const ecosystem = fileRecord.ecosystem;
  const startedAt = new Date().toISOString();
  const runId = `mut-${randomUUID()}`;
  const opts = ctx.options;

  const sendUnavailable = (setupHint: string): void => {
    const payload: MutationAuditUnavailableResponse = {
      status: "unavailable",
      available: false,
      setupHint,
      filePath: fileRecord.path,
      ecosystem,
    };
    ctx.sendJson(res, 200, payload);
  };

  if (ecosystem === "flutter-dart") {
    sendUnavailable(
      "Mutation testing is not supported for Flutter/Dart in TestBrief V1. Use `flutter test --coverage` or `dart test --coverage=coverage` and `flutter analyze` / `dart analyze` instead.",
    );
    return true;
  }

  try {
    let survivingMutants: SurvivingMutant[];
    let reportPath: string;
    let displayCommand: string;

    if (ecosystem === "node-ts") {
      const checkJs = opts?.checkStrykerJsAvailability ?? checkStrykerJsAvailability;
      const runJs = opts?.runStrykerJsForFile ?? runStrykerJsForFile;

      let availability = await checkJs(projectRoot);
      if (!availability.available && request.projectPath === undefined) {
        const subproject = findSubprojectWithLocalStryker(
          activeAnalysis.workspacePath,
          safeFile.absolutePath,
          "node-ts",
        );
        if (subproject !== null) {
          projectRoot = subproject;
          relativeFile = toPosixRelative(subproject, safeFile.absolutePath);
          availability = {
            available: true,
            command: "npx",
            args: ["--no-install", "stryker"],
          };
        }
      }

      if (!availability.available) {
        sendUnavailable(availability.setupHint ?? STRYKER_JS_SETUP_HINT);
        return true;
      }

      displayCommand = formatDisplayCommand(ecosystem, projectRoot, relativeFile, opts);
      const runResult = await runJs(projectRoot, relativeFile, {
        ...opts?.strykerJsOptions,
        skipAvailabilityCheck: opts?.strykerJsOptions?.skipAvailabilityCheck ?? true,
      });

      if (runResult.setupHint !== undefined && runResult.mutants.length === 0) {
        sendUnavailable(runResult.setupHint);
        return true;
      }

      survivingMutants = runResult.survivingMutants;
      reportPath = runResult.reportPath;
    } else {
      const checkNet = opts?.checkStrykerNetAvailability ?? checkStrykerNetAvailability;
      const runNet = opts?.runStrykerNetForFile ?? runStrykerNetForFile;

      const availabilityOpts: CheckStrykerNetAvailabilityOptions = {
        ...(opts?.strykerNetOptions?.dotnetCommand !== undefined
          ? { dotnetCommand: opts.strykerNetOptions.dotnetCommand }
          : {}),
        ...(opts?.strykerNetOptions?.runner !== undefined
          ? { runner: opts.strykerNetOptions.runner }
          : {}),
        ...opts?.strykerNetAvailabilityOptions,
      };

      let availability = await checkNet(projectRoot, availabilityOpts);
      if (!availability.available && request.projectPath === undefined) {
        const subproject = findSubprojectWithLocalStryker(
          activeAnalysis.workspacePath,
          safeFile.absolutePath,
          "dotnet",
        );
        if (subproject !== null) {
          projectRoot = subproject;
          relativeFile = toPosixRelative(subproject, safeFile.absolutePath);
          availability = {
            available: true,
            command: opts?.strykerNetOptions?.dotnetCommand ?? "dotnet",
            args: ["stryker"],
            scope: "local",
          };
        }
      }

      if (!availability.available) {
        sendUnavailable(availability.setupHint ?? STRYKER_NET_SETUP_HINT);
        return true;
      }

      displayCommand = formatDisplayCommand(ecosystem, projectRoot, relativeFile, opts);
      const runResult = await runNet(projectRoot, relativeFile, {
        ...opts?.strykerNetOptions,
        skipAvailabilityCheck: opts?.strykerNetOptions?.skipAvailabilityCheck ?? true,
      });

      if (runResult.setupHint !== undefined && runResult.mutants.length === 0) {
        sendUnavailable(runResult.setupHint);
        return true;
      }

      survivingMutants = runResult.survivingMutants;
      reportPath = runResult.reportPath;
    }

    const updatedFile = applySurvivingMutantsToFile(fileRecord, survivingMutants);
    const updatedWorkspace = ctx.applyFileAnalysisUpdate(activeAnalysis.workspacePath, updatedFile);
    const latestFile =
      updatedWorkspace?.files.find((file) => file.path === updatedFile.path) ?? updatedFile;
    const summary = updatedWorkspace?.summary ?? activeAnalysis.summary;

    const response: MutationAuditCompletedResponse = {
      runId,
      command: displayCommand,
      status: "completed",
      startedAt,
      available: true,
      filePath: latestFile.path,
      ecosystem: latestFile.ecosystem,
      file: latestFile,
      survivingMutants: latestFile.survivingMutants,
      mutantsCount: latestFile.survivingMutants.length,
      reportPath,
      summary,
    };
    ctx.sendJson(res, 200, response);
  } catch (error) {
    const message = error instanceof Error ? error.message : "Mutation audit failed.";
    const statusCode = /timed out/i.test(message) ? 504 : 500;
    ctx.sendJson(res, statusCode, {
      status: "failed",
      error: message,
      filePath: fileRecord.path,
      ecosystem,
    });
  }

  return true;
}
