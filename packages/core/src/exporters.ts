import type {
  AdvisoryItem,
  AdvisorySeverity,
  BranchSpan,
  Ecosystem,
  FileAnalysisRecord,
  SurvivingMutant,
  SymbolRecord,
  WorkspaceAnalysis,
} from "@ata/shared";

export interface MarkdownChecklistOptions {
  /** Scope the checklist to a single workspace-relative file path. */
  filePath?: string;
  /** Scope the checklist to files in the current Git diff. */
  diffOnly?: boolean;
}

export interface LinkedTestSnippet {
  /** Workspace-relative path to the linked test file. */
  path: string;
  /** Raw source content of the linked test file. */
  content: string;
}

export interface TargetedAgentPromptOptions {
  /** Target symbol ID (or exact name) inside the file. */
  symbolId?: string;
  /** Up to 2 linked test files to include concise convention excerpts from. */
  linkedTestSnippets?: readonly LinkedTestSnippet[];
  /** Soft/hard byte budget for the generated prompt (defaults to 3800 bytes). */
  maxBytes?: number;
}

const DEFAULT_AGENT_PROMPT_MAX_BYTES = 3800;
const MAX_SOURCE_EXCERPT_LINES = 50;
const MAX_SOURCE_EXCERPT_CHARS = 1500;
const MAX_TEST_SNIPPET_CHARS = 650;
const MAX_LINKED_TEST_SNIPPETS = 2;

const SEVERITY_RANK: Readonly<Record<AdvisorySeverity, number>> = {
  critical: 0,
  high: 1,
  medium: 2,
  low: 3,
};

function normalizePosixPath(value: string): string {
  return value
    .trim()
    .replace(/\\/g, "/")
    .replace(/^(?:\.\/)+/, "");
}

function formatEcosystemBadge(ecosystem: Ecosystem): string {
  switch (ecosystem) {
    case "dotnet":
      return "`.NET`";
    case "flutter-dart":
      return "`Flutter/Dart`";
    default:
      return "`Node/TS`";
  }
}

function formatLineRange(startLine: number, endLine: number): string {
  return startLine === endLine ? `L${startLine}` : `L${startLine}-L${endLine}`;
}

function formatCompactLineRanges(lines: readonly number[]): string {
  if (lines.length === 0) {
    return "none";
  }
  const sorted = [...new Set(lines)].filter((n) => n > 0).sort((a, b) => a - b);
  const ranges: string[] = [];
  let start = sorted[0] as number;
  let prev = start;

  for (let i = 1; i < sorted.length; i += 1) {
    const current = sorted[i] as number;
    if (current === prev + 1) {
      prev = current;
      continue;
    }
    ranges.push(formatLineRange(start, prev));
    start = current;
    prev = current;
  }
  ranges.push(formatLineRange(start, prev));
  return ranges.join(", ");
}

function sortFilesByRisk(files: readonly FileAnalysisRecord[]): FileAnalysisRecord[] {
  return [...files].sort((a, b) => {
    if (b.riskScore !== a.riskScore) {
      return b.riskScore - a.riskScore;
    }
    return a.path.localeCompare(b.path);
  });
}

function sortAdvisories(advisories: readonly AdvisoryItem[]): AdvisoryItem[] {
  return [...advisories].sort((a, b) => {
    const sevDiff = SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity];
    if (sevDiff !== 0) {
      return sevDiff;
    }
    if (a.startLine !== b.startLine) {
      return a.startLine - b.startLine;
    }
    return a.title.localeCompare(b.title);
  });
}

function formatSingleLine(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

function byteLength(text: string): number {
  return Buffer.byteLength(text, "utf8");
}

function truncateText(text: string, maxChars: number): string {
  if (text.length <= maxChars) {
    return text;
  }
  if (maxChars <= 3) {
    return text.slice(0, Math.max(0, maxChars));
  }
  const sliced = text.slice(0, maxChars - 16);
  const lastNewline = sliced.lastIndexOf("\n");
  const cut = lastNewline > maxChars * 0.5 ? sliced.slice(0, lastNewline) : sliced;
  return `${cut}\n// ...truncated`;
}

function inferCodeFenceLanguage(filePath: string, ecosystem?: Ecosystem): string {
  const lower = filePath.toLowerCase();
  if (lower.endsWith(".dart")) {
    return "dart";
  }
  if (lower.endsWith(".cs")) {
    return "csharp";
  }
  if (lower.endsWith(".tsx")) {
    return "tsx";
  }
  if (lower.endsWith(".ts") || lower.endsWith(".mts") || lower.endsWith(".cts")) {
    return "ts";
  }
  if (lower.endsWith(".jsx")) {
    return "jsx";
  }
  if (lower.endsWith(".js") || lower.endsWith(".mjs") || lower.endsWith(".cjs")) {
    return "js";
  }
  if (ecosystem === "dotnet") {
    return "csharp";
  }
  if (ecosystem === "flutter-dart") {
    return "dart";
  }
  return "ts";
}

/**
 * Detects the likely target test framework from ecosystem metadata and linked test snippets.
 */
export function detectTestFrameworkHint(
  ecosystem: Ecosystem,
  linkedTestSnippets: readonly LinkedTestSnippet[] = [],
): string {
  const combined = linkedTestSnippets.map((s) => s.content).join("\n");

  if (ecosystem === "dotnet") {
    const hasXunit =
      /\bXunit\b/.test(combined) ||
      /\[\s*(?:Fact|Theory)\b/.test(combined) ||
      /\bAssert\./.test(combined);
    const hasNunit =
      /\bNUnit\b/.test(combined) || /\[\s*(?:Test|TestCase|TestFixture)\b/.test(combined);
    if (hasXunit && !hasNunit) {
      return "xUnit";
    }
    if (hasNunit && !hasXunit) {
      return "NUnit";
    }
    return "xUnit / NUnit";
  }

  if (ecosystem === "flutter-dart") {
    const hasFlutterTest = /package:flutter_test\/flutter_test\.dart/.test(combined);
    const hasPackageTest = /package:test\/test\.dart/.test(combined);
    const hasMocktail = /package:mocktail\/mocktail\.dart/.test(combined);
    const hasMockito = /package:mockito\//.test(combined);
    const runner =
      hasFlutterTest && !hasPackageTest
        ? "flutter_test"
        : hasPackageTest && !hasFlutterTest
          ? "package:test"
          : "flutter_test / package:test";
    const mocks: string[] = [];
    if (hasMocktail) {
      mocks.push("mocktail");
    }
    if (hasMockito) {
      mocks.push("mockito");
    }
    return mocks.length > 0 ? `${runner} + ${mocks.join("/")}` : runner;
  }

  const hasVitest = /\bfrom\s+["']vitest["']/.test(combined) || /\bvi\./.test(combined);
  const hasJest = /\bfrom\s+["']@jest\//.test(combined) || /\bjest\./.test(combined);
  if (hasVitest && !hasJest) {
    return "Vitest";
  }
  if (hasJest && !hasVitest) {
    return "Jest";
  }
  return "Vitest / Jest";
}

/**
 * Selects the requested symbol or falls back to the highest-risk symbol in a file.
 */
export function selectTargetSymbol(
  file: FileAnalysisRecord,
  symbolId?: string,
): SymbolRecord | undefined {
  if (symbolId && symbolId.trim().length > 0) {
    const target = symbolId.trim();
    const byId = file.symbols.find((s) => s.id === target);
    if (byId) {
      return byId;
    }
    return file.symbols.find((s) => s.name === target);
  }

  const risky = [...file.symbols]
    .filter((s) => s.riskScore > 0)
    .sort((a, b) => {
      if (b.riskScore !== a.riskScore) {
        return b.riskScore - a.riskScore;
      }
      return a.startLine - b.startLine;
    });
  return risky[0];
}

function extractNumberedSourceExcerpt(
  sourceContent: string,
  startLine: number,
  endLine: number,
  maxLines: number,
  maxChars: number,
): { startLine: number; endLine: number; text: string } {
  const lines = sourceContent.replace(/\r\n/g, "\n").split("\n");
  const totalLines = lines.length;
  const clampedStart = Math.max(1, Math.min(startLine, totalLines));
  const clampedEnd = Math.max(clampedStart, Math.min(endLine, totalLines));

  const limitedEnd = Math.min(clampedEnd, clampedStart + maxLines - 1);
  const numbered: string[] = [];
  for (let lineNo = clampedStart; lineNo <= limitedEnd; lineNo += 1) {
    numbered.push(`${String(lineNo).padStart(3, " ")}| ${lines[lineNo - 1] ?? ""}`);
  }
  if (limitedEnd < clampedEnd) {
    numbered.push(`... (${clampedEnd - limitedEnd} more lines omitted)`);
  }

  const joined = truncateText(numbered.join("\n"), maxChars);
  return {
    startLine: clampedStart,
    endLine: limitedEnd,
    text: joined,
  };
}

function extractTestExcerpt(snippet: LinkedTestSnippet, maxChars: number): string {
  const normalized = snippet.content.replace(/\r\n/g, "\n").trim();
  return truncateText(normalized, maxChars);
}

function isInSymbolRange(
  startLine: number,
  endLine: number,
  symbol: SymbolRecord | undefined,
): boolean {
  if (!symbol) {
    return true;
  }
  return startLine <= symbol.endLine && endLine >= symbol.startLine;
}

/**
 * Formats a {@link WorkspaceAnalysis} (optionally scoped to a single file or Git diff)
 * as a GitHub-flavored Markdown review checklist ordered by `riskScore` descending.
 */
export function formatMarkdownChecklist(
  analysis: WorkspaceAnalysis,
  options: MarkdownChecklistOptions = {},
): string {
  const normalizedTarget = options.filePath ? normalizePosixPath(options.filePath) : undefined;

  let files = analysis.files;
  if (normalizedTarget !== undefined) {
    files = files.filter((file) => normalizePosixPath(file.path) === normalizedTarget);
  }
  if (options.diffOnly) {
    files = files.filter((file) => file.inCurrentDiff);
  }

  const orderedFiles = sortFilesByRisk(files);
  const lines: string[] = [];

  if (normalizedTarget !== undefined) {
    lines.push(`# TestBrief Review Checklist — \`${normalizedTarget}\``);
  } else {
    lines.push("# TestBrief Review Checklist");
  }
  lines.push("");

  const totalAdvisories = orderedFiles.reduce((sum, file) => sum + file.advisories.length, 0);
  const totalLines = orderedFiles.reduce((sum, file) => sum + file.totalLines, 0);
  const coveredLines = orderedFiles.reduce((sum, file) => sum + file.coveredLines.length, 0);
  const totalBranches = orderedFiles.reduce((sum, file) => sum + file.totalBranches, 0);
  const coveredBranches = orderedFiles.reduce((sum, file) => sum + file.coveredBranches, 0);
  const linePct = totalLines > 0 ? ((coveredLines / totalLines) * 100).toFixed(1) : "100.0";
  const branchPct =
    totalBranches > 0 ? ((coveredBranches / totalBranches) * 100).toFixed(1) : "100.0";

  const scopeBits: string[] = [`Workspace: **${analysis.workspaceName}**`];
  if (analysis.gitBranch) {
    scopeBits.push(`Branch: \`${analysis.gitBranch}\``);
  }
  if (options.diffOnly) {
    scopeBits.push("Scope: **Git diff only**");
  }
  lines.push(scopeBits.join(" | "));
  lines.push(
    `Files: **${orderedFiles.length}** | Open advisories: **${totalAdvisories}** | Line coverage: **${linePct}%** | Branch coverage: **${branchPct}%**`,
  );
  lines.push("");

  if (normalizedTarget === undefined && analysis.testingSetupGaps.length > 0) {
    lines.push("## Testing Setup Gaps");
    lines.push("");
    for (const gap of analysis.testingSetupGaps) {
      const ecoPart = gap.ecosystem ? ` (${formatEcosystemBadge(gap.ecosystem)})` : "";
      lines.push(
        `- [ ] **[${gap.severity.toUpperCase()}]** \`${gap.projectPath}\`${ecoPart} — ${formatSingleLine(gap.title)}: ${formatSingleLine(gap.message)}`,
      );
      lines.push(`  - Hint: ${formatSingleLine(gap.remediationHint)}`);
    }
    lines.push("");
  }

  if (orderedFiles.length === 0) {
    lines.push("_No matching files found for the selected checklist scope._");
    return `${lines.join("\n")}\n`;
  }

  const filesWithGaps = orderedFiles.filter((file) => file.advisories.length > 0);
  const cleanFileCount = orderedFiles.length - filesWithGaps.length;

  if (filesWithGaps.length === 0) {
    if (normalizedTarget !== undefined) {
      const target = orderedFiles[0] as FileAnalysisRecord;
      lines.push(`## \`${target.path}\``);
      lines.push(
        `${formatEcosystemBadge(target.ecosystem)} | Risk: **${target.riskScore.toFixed(2)}** | Lines: **${target.lineCoveragePct.toFixed(1)}%** | Branches: **${target.branchCoveragePct.toFixed(1)}%**`,
      );
      lines.push("");
    }
    lines.push("_No testing gaps detected in the selected scope._");
    return `${lines.join("\n")}\n`;
  }

  for (const file of filesWithGaps) {
    const metaBits: string[] = [
      formatEcosystemBadge(file.ecosystem),
      `Risk: **${file.riskScore.toFixed(2)}**`,
      `Lines: **${file.lineCoveragePct.toFixed(1)}%**`,
      `Branches: **${file.branchCoveragePct.toFixed(1)}%**`,
    ];
    if (file.inCurrentDiff) {
      metaBits.push("`Diff`");
    }
    if (file.isCoverageStale) {
      metaBits.push("`Stale coverage`");
    }

    lines.push(`## \`${file.path}\``);
    lines.push(metaBits.join(" | "));
    lines.push("");

    for (const advisory of sortAdvisories(file.advisories)) {
      const range = formatLineRange(advisory.startLine, advisory.endLine);
      const title = formatSingleLine(advisory.title);
      const hint = formatSingleLine(advisory.remediationHint);
      lines.push(
        `- [ ] **[${advisory.severity.toUpperCase()}]** \`${range}\` (\`${advisory.category}\`) — ${title}`,
      );
      lines.push(`  - Hint: ${hint}`);
    }
    lines.push("");
  }

  if (cleanFileCount > 0) {
    lines.push(
      `_${cleanFileCount} clean file${cleanFileCount === 1 ? "" : "s"} with 0 open advisories omitted._`,
    );
  }

  return `${lines.join("\n").trimEnd()}\n`;
}

function renderPrompt(params: {
  file: FileAnalysisRecord;
  framework: string;
  targetSymbol?: SymbolRecord;
  sourceExcerpt: { startLine: number; endLine: number; text: string };
  advisories: readonly AdvisoryItem[];
  partialBranches: readonly BranchSpan[];
  survivingMutants: readonly SurvivingMutant[];
  uncoveredLines: readonly number[];
  testSnippets: ReadonlyArray<{ path: string; text: string }>;
  omittedTestNote?: string;
}): string {
  const {
    file,
    framework,
    targetSymbol,
    sourceExcerpt,
    advisories,
    partialBranches,
    survivingMutants,
    uncoveredLines,
    testSnippets,
    omittedTestNote,
  } = params;

  const sections: string[] = [];
  const ecoLabel =
    file.ecosystem === "dotnet"
      ? ".NET (C#)"
      : file.ecosystem === "flutter-dart"
        ? "Flutter / Dart"
        : "Node/TypeScript";
  const targetLabel = targetSymbol
    ? `\`${targetSymbol.name}\` (${formatLineRange(targetSymbol.startLine, targetSymbol.endLine)})`
    : `\`${file.path}\` (${formatLineRange(sourceExcerpt.startLine, sourceExcerpt.endLine)})`;

  sections.push(
    [
      `# Add Targeted Tests: ${targetLabel}`,
      `File: \`${file.path}\` | Ecosystem: **${ecoLabel}** | Framework: **${framework}** | Risk: **${file.riskScore.toFixed(2)}** | Lines: **${file.lineCoveragePct.toFixed(1)}%** | Branches: **${file.branchCoveragePct.toFixed(1)}%**`,
    ].join("\n"),
  );

  // Source excerpt.
  const srcLang = inferCodeFenceLanguage(file.path, file.ecosystem);
  sections.push(
    [
      `## Source Excerpt (\`${file.path}\` ${formatLineRange(sourceExcerpt.startLine, sourceExcerpt.endLine)})`,
      `\`\`\`${srcLang}`,
      sourceExcerpt.text,
      "```",
    ].join("\n"),
  );

  // Gaps section.
  const gapLines: string[] = [];
  if (uncoveredLines.length > 0) {
    gapLines.push(`- Uncovered lines: ${formatCompactLineRanges(uncoveredLines)}`);
  }
  for (const advisory of advisories) {
    const range = formatLineRange(advisory.startLine, advisory.endLine);
    gapLines.push(
      `- [${advisory.severity.toUpperCase()}] \`${range}\` (${advisory.category}): ${formatSingleLine(advisory.title)} — ${formatSingleLine(advisory.remediationHint)}`,
    );
  }
  for (const branch of partialBranches) {
    const detail = branch.missedDescription
      ? formatSingleLine(branch.missedDescription)
      : branch.expression
        ? formatSingleLine(branch.expression)
        : "untested branch arm";
    gapLines.push(
      `- Partial branch \`L${branch.line}\` (${branch.kind}, ${branch.coveredArms}/${branch.totalArms} arms hit): ${detail}`,
    );
  }
  for (const mutant of survivingMutants) {
    const range = formatLineRange(mutant.startLine, mutant.endLine);
    const diff =
      mutant.original !== undefined && mutant.replacement !== undefined
        ? ` \`${mutant.original}\` -> \`${mutant.replacement}\``
        : "";
    const desc = mutant.description ? ` — ${formatSingleLine(mutant.description)}` : "";
    gapLines.push(`- Surviving mutant \`${range}\` (${mutant.mutatorName})${diff}${desc}`);
  }

  if (gapLines.length === 0) {
    gapLines.push("- No open coverage gaps or surviving mutants recorded for this target.");
  }
  sections.push(["## Gaps to Cover", ...gapLines].join("\n"));

  // Linked test conventions.
  const testSection: string[] = ["## Existing Test Conventions"];
  if (testSnippets.length > 0) {
    for (const snippet of testSnippets) {
      const testLang = inferCodeFenceLanguage(snippet.path, file.ecosystem);
      testSection.push(`### \`${snippet.path}\``, `\`\`\`${testLang}`, snippet.text, "```");
    }
  } else if (omittedTestNote) {
    testSection.push(omittedTestNote);
  } else if (file.linkedTestFiles.length > 0) {
    testSection.push(
      `Linked test files: ${file.linkedTestFiles
        .slice(0, MAX_LINKED_TEST_SNIPPETS)
        .map((p) => `\`${p}\``)
        .join(", ")} (no snippet attached).`,
    );
  } else {
    testSection.push(
      `No linked test file found. Create a new ${framework} test file following repository conventions.`,
    );
  }
  sections.push(testSection.join("\n"));

  sections.push(
    `## Task\nWrite focused ${framework} unit tests that cover the listed gaps above, match the repository's existing style/assertions, and avoid unrelated production changes.`,
  );

  return `${sections.join("\n\n")}\n`;
}

/**
 * Builds a compact, high-signal coding-agent prompt (typically < 4 KB) containing:
 * ecosystem/framework hint, target symbol or advisory excerpt, exact missed branches /
 * untested error paths / surviving mutants, and up to 2 concise linked test snippets.
 */
export function buildTargetedAgentPrompt(
  file: FileAnalysisRecord,
  sourceContent: string,
  options: TargetedAgentPromptOptions = {},
): string {
  const maxBytes = options.maxBytes ?? DEFAULT_AGENT_PROMPT_MAX_BYTES;
  const rawSnippets = (options.linkedTestSnippets ?? []).slice(0, MAX_LINKED_TEST_SNIPPETS);
  const framework = detectTestFrameworkHint(file.ecosystem, rawSnippets);
  const targetSymbol = selectTargetSymbol(file, options.symbolId);

  const sortedAdvisories = sortAdvisories(file.advisories);
  const scopedAdvisories = targetSymbol
    ? sortedAdvisories.filter(
        (a) =>
          a.symbolId === targetSymbol.id ||
          a.symbolName === targetSymbol.name ||
          isInSymbolRange(a.startLine, a.endLine, targetSymbol),
      )
    : sortedAdvisories;
  const selectedAdvisories = scopedAdvisories.length > 0 ? scopedAdvisories : sortedAdvisories;

  const partialBranches = file.branches.filter(
    (b) => b.isPartial && isInSymbolRange(b.line, b.endLine ?? b.line, targetSymbol),
  );
  // Avoid repeating partial branches verbatim when already captured by a partial-branch advisory on the same line.
  const partialBranchAdvisoryLines = new Set(
    selectedAdvisories.filter((a) => a.category === "partial-branch").map((a) => a.startLine),
  );
  const extraPartialBranches = partialBranches.filter(
    (b) => !partialBranchAdvisoryLines.has(b.line),
  );

  const survivingMutants = file.survivingMutants.filter(
    (m) =>
      m.status === "Survived" &&
      (targetSymbol
        ? m.symbolId === targetSymbol.id ||
          m.symbolName === targetSymbol.name ||
          isInSymbolRange(m.startLine, m.endLine, targetSymbol)
        : true),
  );

  const scopedUncoveredLines = targetSymbol
    ? file.uncoveredLines.filter((l) => l >= targetSymbol.startLine && l <= targetSymbol.endLine)
    : file.uncoveredLines;

  let excerptStart = 1;
  let excerptEnd = 40;
  if (targetSymbol) {
    excerptStart = Math.max(1, targetSymbol.startLine - 1);
    excerptEnd = targetSymbol.endLine + 1;
  } else if (selectedAdvisories[0]) {
    excerptStart = Math.max(1, selectedAdvisories[0].startLine - 5);
    excerptEnd = selectedAdvisories[0].endLine + 10;
  } else if (survivingMutants[0]) {
    excerptStart = Math.max(1, survivingMutants[0].startLine - 5);
    excerptEnd = survivingMutants[0].endLine + 10;
  }

  let sourceMaxLines = MAX_SOURCE_EXCERPT_LINES;
  let sourceMaxChars = MAX_SOURCE_EXCERPT_CHARS;
  let testMaxChars = MAX_TEST_SNIPPET_CHARS;
  let advisoryLimit = selectedAdvisories.length;
  let branchLimit = extraPartialBranches.length;
  let mutantLimit = survivingMutants.length;
  let testSnippets = rawSnippets.map((snippet) => ({
    path: snippet.path,
    text: extractTestExcerpt(snippet, testMaxChars),
  }));

  const build = (omittedTestNote?: string): string =>
    renderPrompt({
      file,
      framework,
      targetSymbol,
      sourceExcerpt: extractNumberedSourceExcerpt(
        sourceContent,
        excerptStart,
        excerptEnd,
        sourceMaxLines,
        sourceMaxChars,
      ),
      advisories: selectedAdvisories.slice(0, advisoryLimit),
      partialBranches: extraPartialBranches.slice(0, branchLimit),
      survivingMutants: survivingMutants.slice(0, mutantLimit),
      uncoveredLines: scopedUncoveredLines,
      testSnippets,
      omittedTestNote,
    });

  let prompt = build();
  if (byteLength(prompt) <= maxBytes) {
    return prompt;
  }

  // Pass 1: tighten linked test snippets.
  for (const budget of [400, 220]) {
    testMaxChars = budget;
    testSnippets = rawSnippets.map((snippet) => ({
      path: snippet.path,
      text: extractTestExcerpt(snippet, testMaxChars),
    }));
    prompt = build();
    if (byteLength(prompt) <= maxBytes) {
      return prompt;
    }
  }

  // Pass 2: tighten source excerpt.
  for (const [maxLines, maxChars] of [
    [35, 1000],
    [22, 650],
  ] as const) {
    sourceMaxLines = maxLines;
    sourceMaxChars = maxChars;
    prompt = build();
    if (byteLength(prompt) <= maxBytes) {
      return prompt;
    }
  }

  // Pass 3: keep top 5 advisories/branches/mutants.
  advisoryLimit = Math.min(advisoryLimit, 5);
  branchLimit = Math.min(branchLimit, 5);
  mutantLimit = Math.min(mutantLimit, 5);
  prompt = build();
  if (byteLength(prompt) <= maxBytes) {
    return prompt;
  }

  // Pass 4: drop to 1 test snippet, then path-only reference if still over budget.
  if (testSnippets.length > 1) {
    testSnippets = testSnippets.slice(0, 1);
    prompt = build();
    if (byteLength(prompt) <= maxBytes) {
      return prompt;
    }
  }

  testSnippets = [];
  const omittedNote =
    rawSnippets.length > 0
      ? `Linked test files (omitted to fit budget): ${rawSnippets.map((s) => `\`${s.path}\``).join(", ")}.`
      : undefined;
  prompt = build(omittedNote);
  if (byteLength(prompt) <= maxBytes) {
    return prompt;
  }

  // Final safeguard: trim to top 3 findings and compact source excerpt.
  advisoryLimit = Math.min(advisoryLimit, 3);
  branchLimit = Math.min(branchLimit, 2);
  mutantLimit = Math.min(mutantLimit, 3);
  sourceMaxLines = 15;
  sourceMaxChars = 400;
  return build(omittedNote);
}

/**
 * Serializes a {@link WorkspaceAnalysis} as stable, pretty-printed JSON.
 */
export function formatWorkspaceJson(analysis: WorkspaceAnalysis): string {
  return `${JSON.stringify(analysis, null, 2)}\n`;
}
