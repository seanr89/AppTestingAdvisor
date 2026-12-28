import { z } from "zod";

export const EcosystemSchema = z.enum(["node-ts", "dotnet", "flutter-dart"]);
export type Ecosystem = z.infer<typeof EcosystemSchema>;

export const AdvisoryCategorySchema = z.enum([
  "untested-branch",
  "partial-branch",
  "untested-error-path",
  "boundary-risk",
  "surviving-mutant",
  "zero-coverage-export",
  "uncovered-diff-line",
]);
export type AdvisoryCategory = z.infer<typeof AdvisoryCategorySchema>;

export const AdvisorySeveritySchema = z.enum(["critical", "high", "medium", "low"]);
export type AdvisorySeverity = z.infer<typeof AdvisorySeveritySchema>;

export const TestingSetupGapCategorySchema = z.enum([
  "missing-test-script",
  "placeholder-test-script",
  "missing-test-runner",
  "missing-test-files",
  "missing-coverage-config",
  "missing-dotnet-test-project",
  "missing-dotnet-coverage-collector",
  "missing-dart-test-dependency",
  "missing-dart-analysis-options",
  "missing-ci-test-step",
]);
export type TestingSetupGapCategory = z.infer<typeof TestingSetupGapCategorySchema>;

export const TestingSetupGapSeveritySchema = z.enum(["high", "medium", "low"]);
export type TestingSetupGapSeverity = z.infer<typeof TestingSetupGapSeveritySchema>;

export const TestingSetupGapSchema = z.object({
  id: z.string().min(1),
  projectPath: z.string().min(1),
  projectName: z.string().min(1),
  ecosystem: EcosystemSchema.optional(),
  category: TestingSetupGapCategorySchema,
  severity: TestingSetupGapSeveritySchema,
  title: z.string().min(1),
  message: z.string().min(1),
  remediationHint: z.string().min(1),
});
export type TestingSetupGap = z.infer<typeof TestingSetupGapSchema>;

export const BranchKindSchema = z.enum([
  "if",
  "ternary",
  "logical-and",
  "logical-or",
  "nullish-coalescing",
  "optional-chaining",
  "switch",
  "pattern-match",
  "catch",
  "guard",
  "other",
]);
export type BranchKind = z.infer<typeof BranchKindSchema>;

export const BranchSpanSchema = z.object({
  id: z.string().min(1),
  line: z.number().int().positive(),
  column: z.number().int().nonnegative().optional(),
  endLine: z.number().int().positive().optional(),
  endColumn: z.number().int().nonnegative().optional(),
  kind: BranchKindSchema,
  expression: z.string().optional(),
  hits: z.array(z.number().int().nonnegative()),
  branchIndex: z.number().int().nonnegative().optional(),
  coveredArms: z.number().int().nonnegative(),
  totalArms: z.number().int().positive(),
  missedDescription: z.string().optional(),
  isPartial: z.boolean(),
});
export type BranchSpan = z.infer<typeof BranchSpanSchema>;

export const RiskBreakdownSchema = z.object({
  gapFactor: z.number().nonnegative(),
  complexityFactor: z.number().nonnegative(),
  churnWeight: z.number().nonnegative(),
  visibilityWeight: z.number().nonnegative(),
  uncoveredLines: z.number().int().nonnegative().optional(),
  uncoveredBranches: z.number().int().nonnegative().optional(),
  survivingMutants: z.number().int().nonnegative().optional(),
  isZeroCoveragePublic: z.boolean().optional(),
  cyclomaticComplexity: z.number().int().nonnegative().optional(),
  commits90d: z.number().int().nonnegative().optional(),
  inCurrentDiff: z.boolean().optional(),
});
export type RiskBreakdown = z.infer<typeof RiskBreakdownSchema>;

export const SymbolKindSchema = z.enum([
  "function",
  "method",
  "class",
  "endpoint",
  "route-handler",
  "constructor",
  "property",
  "arrow-function",
  "other",
]);
export type SymbolKind = z.infer<typeof SymbolKindSchema>;

export const SymbolVisibilitySchema = z.enum(["public", "internal", "private"]);
export type SymbolVisibility = z.infer<typeof SymbolVisibilitySchema>;

export const SymbolRecordSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  kind: SymbolKindSchema,
  visibility: SymbolVisibilitySchema,
  isExported: z.boolean(),
  isEndpoint: z.boolean().default(false),
  startLine: z.number().int().positive(),
  endLine: z.number().int().positive(),
  parameters: z.array(z.string()).default([]),
  cyclomaticComplexity: z.number().int().nonnegative(),
  coveredLines: z.number().int().nonnegative(),
  uncoveredLines: z.number().int().nonnegative(),
  totalLines: z.number().int().nonnegative(),
  coveredBranches: z.number().int().nonnegative(),
  uncoveredBranches: z.number().int().nonnegative(),
  totalBranches: z.number().int().nonnegative(),
  survivingMutants: z.number().int().nonnegative().default(0),
  riskScore: z.number().nonnegative(),
  riskBreakdown: RiskBreakdownSchema,
  route: z.string().optional(),
  parentName: z.string().optional(),
});
export type SymbolRecord = z.infer<typeof SymbolRecordSchema>;

export const AdvisoryItemSchema = z.object({
  id: z.string().min(1),
  filePath: z.string().min(1),
  symbolId: z.string().optional(),
  symbolName: z.string().optional(),
  category: AdvisoryCategorySchema,
  severity: AdvisorySeveritySchema,
  title: z.string().min(1),
  message: z.string().min(1),
  remediationHint: z.string().min(1),
  startLine: z.number().int().positive(),
  endLine: z.number().int().positive(),
  snippet: z.string().optional(),
  linkedTestFiles: z.array(z.string()).default([]),
  riskContribution: z.number().nonnegative().optional(),
});
export type AdvisoryItem = z.infer<typeof AdvisoryItemSchema>;

export const MutantStatusSchema = z.enum([
  "Killed",
  "Survived",
  "Timeout",
  "NoCoverage",
  "RuntimeError",
  "CompileError",
  "Ignored",
  "Pending",
]);
export type MutantStatus = z.infer<typeof MutantStatusSchema>;

export const SurvivingMutantSchema = z.object({
  id: z.string().min(1),
  mutatorName: z.string().min(1),
  status: MutantStatusSchema,
  original: z.string().optional(),
  replacement: z.string().optional(),
  description: z.string().optional(),
  startLine: z.number().int().positive(),
  startColumn: z.number().int().nonnegative().optional(),
  endLine: z.number().int().positive(),
  endColumn: z.number().int().nonnegative().optional(),
  symbolId: z.string().optional(),
  symbolName: z.string().optional(),
});
export type SurvivingMutant = z.infer<typeof SurvivingMutantSchema>;

export const CoverageReportFormatSchema = z.enum([
  "istanbul-json",
  "lcov",
  "cobertura-xml",
  "coverlet-json",
]);
export type CoverageReportFormat = z.infer<typeof CoverageReportFormatSchema>;

export const CoverageReportInfoSchema = z.object({
  format: CoverageReportFormatSchema,
  ecosystem: EcosystemSchema,
  path: z.string().min(1),
  generatedAt: z.string().optional(),
  rebasedFrom: z.string().optional(),
  isStale: z.boolean().default(false),
  fileCount: z.number().int().nonnegative().default(0),
});
export type CoverageReportInfo = z.infer<typeof CoverageReportInfoSchema>;

export const WorkspaceSummarySchema = z.object({
  totalFiles: z.number().int().nonnegative(),
  excludedFiles: z.number().int().nonnegative(),
  staleFileCount: z.number().int().nonnegative(),
  diffFileCount: z.number().int().nonnegative(),
  totalLines: z.number().int().nonnegative(),
  coveredLines: z.number().int().nonnegative(),
  lineCoveragePct: z.number().min(0).max(100),
  totalBranches: z.number().int().nonnegative(),
  coveredBranches: z.number().int().nonnegative(),
  branchCoveragePct: z.number().min(0).max(100),
  highRiskSymbolCount: z.number().int().nonnegative(),
  untestedErrorPathCount: z.number().int().nonnegative(),
  zeroCoverageExportCount: z.number().int().nonnegative(),
  survivingMutantCount: z.number().int().nonnegative(),
  totalAdvisories: z.number().int().nonnegative(),
  ecosystems: z.array(EcosystemSchema),
});
export type WorkspaceSummary = z.infer<typeof WorkspaceSummarySchema>;

export const FileAnalysisRecordSchema = z.object({
  path: z.string().min(1),
  ecosystem: EcosystemSchema,
  sourceRebasedFrom: z.string().optional(),
  commits90d: z.number().int().nonnegative(),
  inCurrentDiff: z.boolean(),
  changedLinesInDiff: z.array(z.number().int().positive()).default([]),
  isCoverageStale: z.boolean(),
  coverageReportPath: z.string().optional(),
  sourceMtimeMs: z.number().nonnegative().optional(),
  reportMtimeMs: z.number().nonnegative().optional(),
  coveredLines: z.array(z.number().int().positive()),
  uncoveredLines: z.array(z.number().int().positive()),
  lineHits: z.record(z.string(), z.number().int().nonnegative()).optional(),
  totalLines: z.number().int().nonnegative(),
  lineCoveragePct: z.number().min(0).max(100),
  totalBranches: z.number().int().nonnegative(),
  coveredBranches: z.number().int().nonnegative(),
  branchCoveragePct: z.number().min(0).max(100),
  branches: z.array(BranchSpanSchema),
  symbols: z.array(SymbolRecordSchema),
  linkedTestFiles: z.array(z.string()),
  survivingMutants: z.array(SurvivingMutantSchema).default([]),
  advisories: z.array(AdvisoryItemSchema),
  riskScore: z.number().nonnegative(),
  topAdvisoryCategory: AdvisoryCategorySchema.optional(),
  excluded: z.boolean().default(false),
  exclusionReason: z.string().optional(),
});
export type FileAnalysisRecord = z.infer<typeof FileAnalysisRecordSchema>;

export const WorkspaceAnalysisSchema = z.object({
  schemaVersion: z.literal("1.0.0").default("1.0.0"),
  workspacePath: z.string().min(1),
  workspaceName: z.string().min(1),
  analyzedAt: z.string().min(1),
  isGitRepo: z.boolean().default(false),
  gitBranch: z.string().optional(),
  ecosystems: z.array(EcosystemSchema),
  reports: z.array(CoverageReportInfoSchema),
  summary: WorkspaceSummarySchema,
  files: z.array(FileAnalysisRecordSchema),
  warnings: z.array(z.string()).default([]),
  testingSetupGaps: z.array(TestingSetupGapSchema).default([]),
});
export type WorkspaceAnalysis = z.infer<typeof WorkspaceAnalysisSchema>;

export const DirectoryEntrySchema = z.object({
  name: z.string().min(1),
  path: z.string().min(1),
  isDirectory: z.boolean(),
  isGitRepo: z.boolean().optional(),
  detectedEcosystems: z.array(EcosystemSchema).optional(),
});
export type DirectoryEntry = z.infer<typeof DirectoryEntrySchema>;

export const DirectoryListingSchema = z.object({
  currentPath: z.string().min(1),
  parentPath: z.string().nullable(),
  entries: z.array(DirectoryEntrySchema),
});
export type DirectoryListing = z.infer<typeof DirectoryListingSchema>;
