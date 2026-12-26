import { createPathRebaser, normalizeCoveragePath, type PathRebaser } from "@ata/core";
import {
  buildBranchHitsFromPoints,
  computeTruncatedPct,
  computeTruncatedRate,
  mergeBranchPoints,
  mergeLineHits,
  summarizeBranches,
  summarizeLineHits,
} from "./coverage-math.js";
import { foldDotNetMethodEntries } from "./state-machine-demangler.js";
import type {
  DotNetBranchPoint,
  DotNetCoverageReport,
  DotNetFileCoverage,
  DotNetParseOptions,
  RawDotNetMethodEntry,
} from "./types.js";

interface XmlNode {
  tag: string;
  attributes: Record<string, string>;
  children: XmlNode[];
  text: string;
}

function decodeXmlEntities(value: string): string {
  return value.replace(/&(#x[0-9a-fA-F]+|#\d+|lt|gt|amp|quot|apos);/g, (match, entity: string) => {
    switch (entity) {
      case "lt":
        return "<";
      case "gt":
        return ">";
      case "amp":
        return "&";
      case "quot":
        return '"';
      case "apos":
        return "'";
      default: {
        if (entity.startsWith("#x")) {
          const code = Number.parseInt(entity.slice(2), 16);
          return Number.isNaN(code) ? match : String.fromCodePoint(code);
        }
        if (entity.startsWith("#")) {
          const code = Number.parseInt(entity.slice(1), 10);
          return Number.isNaN(code) ? match : String.fromCodePoint(code);
        }
        return match;
      }
    }
  });
}

function parseAttributes(rawAttrs: string): Record<string, string> {
  const attributes: Record<string, string> = {};
  const attrRe = /([A-Za-z_][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  for (const match of rawAttrs.matchAll(attrRe)) {
    const key = match[1];
    const value = match[2] ?? match[3] ?? "";
    if (key) {
      attributes[key] = decodeXmlEntities(value);
    }
  }
  return attributes;
}

/**
 * Minimal deterministic XML parser tailored for Cobertura coverage reports.
 * Handles XML declarations, comments, CDATA, nested elements, self-closing tags,
 * single/double-quoted attributes, and standard/numeric XML entities.
 */
function parseXmlDocument(xml: string): XmlNode | null {
  const stack: XmlNode[] = [];
  let root: XmlNode | null = null;
  let pos = 0;
  const len = xml.length;

  while (pos < len) {
    const lt = xml.indexOf("<", pos);
    if (lt === -1) {
      const trailing = xml.slice(pos);
      const top = stack[stack.length - 1];
      if (top && trailing.trim().length > 0) {
        top.text += decodeXmlEntities(trailing);
      }
      break;
    }

    if (lt > pos) {
      const textChunk = xml.slice(pos, lt);
      const top = stack[stack.length - 1];
      if (top && textChunk.trim().length > 0) {
        top.text += decodeXmlEntities(textChunk);
      }
    }

    // Comment <!-- ... -->
    if (xml.startsWith("<!--", lt)) {
      const end = xml.indexOf("-->", lt + 4);
      if (end === -1) {
        break;
      }
      pos = end + 3;
      continue;
    }

    // CDATA <![CDATA[ ... ]]>
    if (xml.startsWith("<![CDATA[", lt)) {
      const end = xml.indexOf("]]>", lt + 9);
      if (end === -1) {
        break;
      }
      const top = stack[stack.length - 1];
      if (top) {
        top.text += xml.slice(lt + 9, end);
      }
      pos = end + 3;
      continue;
    }

    // Processing instruction <?xml ... ?> or DOCTYPE <!DOCTYPE ...>
    if (xml.startsWith("<?", lt)) {
      const end = xml.indexOf("?>", lt + 2);
      if (end === -1) {
        break;
      }
      pos = end + 2;
      continue;
    }
    if (xml.startsWith("<!", lt)) {
      const end = xml.indexOf(">", lt + 2);
      if (end === -1) {
        break;
      }
      pos = end + 1;
      continue;
    }

    // Find tag closing '>' while respecting quoted attribute strings.
    let gt = -1;
    let quote: string | null = null;
    for (let i = lt + 1; i < len; i++) {
      const ch = xml[i];
      if (quote !== null) {
        if (ch === quote) {
          quote = null;
        }
      } else if (ch === '"' || ch === "'") {
        quote = ch;
      } else if (ch === ">") {
        gt = i;
        break;
      }
    }
    if (gt === -1) {
      break;
    }

    const rawTag = xml.slice(lt + 1, gt).trim();
    pos = gt + 1;

    if (rawTag.startsWith("/")) {
      const closeName = rawTag.slice(1).trim();
      while (stack.length > 0) {
        const popped = stack.pop();
        if (popped?.tag === closeName) {
          break;
        }
      }
      continue;
    }

    const isSelfClosing = rawTag.endsWith("/");
    const content = isSelfClosing ? rawTag.slice(0, -1).trim() : rawTag;
    const spaceIdx = content.search(/\s/);
    const tagName = spaceIdx === -1 ? content : content.slice(0, spaceIdx);
    const attrString = spaceIdx === -1 ? "" : content.slice(spaceIdx + 1);

    const node: XmlNode = {
      tag: tagName,
      attributes: parseAttributes(attrString),
      children: [],
      text: "",
    };

    const parent = stack[stack.length - 1];
    if (parent) {
      parent.children.push(node);
    } else if (root === null) {
      root = node;
    }

    if (!isSelfClosing) {
      stack.push(node);
    }
  }

  return root;
}

function getChildrenByTag(node: XmlNode, tag: string): XmlNode[] {
  return node.children.filter((child) => child.tag === tag);
}

function parseConditionCoverageRatio(raw?: string): { covered: number; total: number } | null {
  if (!raw) {
    return null;
  }
  const match = /\((\d+)\s*\/\s*(\d+)\)/.exec(raw);
  if (!match?.[1] || !match[2]) {
    return null;
  }
  const covered = Number.parseInt(match[1], 10);
  const total = Number.parseInt(match[2], 10);
  if (!Number.isInteger(covered) || !Number.isInteger(total) || total <= 0) {
    return null;
  }
  return { covered, total };
}

function parsePercentage(raw?: string): number | null {
  if (!raw) {
    return null;
  }
  const match = /([\d.]+)\s*%/.exec(raw);
  if (!match?.[1]) {
    return null;
  }
  const value = Number.parseFloat(match[1]);
  return Number.isFinite(value) ? value : null;
}

function parseMissingBranches(raw?: string): number[] | undefined {
  if (!raw || raw.trim().length === 0) {
    return undefined;
  }
  const parsed = raw
    .split(/[\s,;]+/)
    .map((part) => Number.parseInt(part, 10))
    .filter((num) => Number.isInteger(num));
  return parsed.length > 0 ? parsed : undefined;
}

function parseCoberturaLineBranchPoints(
  lineNode: XmlNode,
  lineNumber: number,
): DotNetBranchPoint[] {
  const isBranchAttr = (lineNode.attributes.branch ?? "").toLowerCase();
  const isBranch = isBranchAttr === "true" || isBranchAttr === "1";
  const ratio = parseConditionCoverageRatio(lineNode.attributes["condition-coverage"]);
  const missingBranches = parseMissingBranches(lineNode.attributes["missing-branches"]);
  const conditionsWrapper = getChildrenByTag(lineNode, "conditions")[0];
  const conditionNodes = conditionsWrapper ? getChildrenByTag(conditionsWrapper, "condition") : [];

  if (!isBranch && !ratio && conditionNodes.length === 0) {
    return [];
  }

  if (conditionNodes.length > 0) {
    // Infer arms per condition when condition-coverage provides an exact denominator.
    const defaultArmsPerCondition =
      ratio !== null &&
      ratio.total >= conditionNodes.length &&
      ratio.total % conditionNodes.length === 0
        ? ratio.total / conditionNodes.length
        : 2;

    const points: DotNetBranchPoint[] = [];
    let remainingCovered = ratio?.covered;

    for (let i = 0; i < conditionNodes.length; i++) {
      const cond = conditionNodes[i];
      if (!cond) {
        continue;
      }
      const offsetRaw = cond.attributes.number;
      const offsetNum = offsetRaw !== undefined ? Number.parseInt(offsetRaw, 10) : undefined;
      const offset = offsetNum !== undefined && Number.isInteger(offsetNum) ? offsetNum : undefined;
      const pct = parsePercentage(cond.attributes.coverage);
      const totalArms = defaultArmsPerCondition;
      let coveredArms = 0;

      if (pct !== null) {
        coveredArms = Math.round((pct / 100) * totalArms);
      } else if (remainingCovered !== undefined) {
        coveredArms = Math.min(totalArms, remainingCovered);
        remainingCovered -= coveredArms;
      }

      coveredArms = Math.max(0, Math.min(totalArms, coveredArms));
      points.push({
        line: lineNumber,
        ...(offset !== undefined ? { offset } : {}),
        hits: coveredArms > 0 ? 1 : 0,
        coveredArms,
        totalArms,
        ...(i === 0 && missingBranches ? { missingBranches } : {}),
      });
    }

    // Reconcile rounding discrepancy if condition-coverage gave an exact total.
    if (ratio !== null) {
      const sumTotal = points.reduce((sum, pt) => sum + pt.totalArms, 0);
      const sumCovered = points.reduce((sum, pt) => sum + pt.coveredArms, 0);
      if (sumTotal === ratio.total && sumCovered === ratio.covered) {
        return points;
      }
      // Fall back to exact single line-level point if condition percentages don't sum cleanly.
      if (sumTotal !== ratio.total || sumCovered !== ratio.covered) {
        return [
          {
            line: lineNumber,
            hits: ratio.covered > 0 ? 1 : 0,
            coveredArms: Math.max(0, Math.min(ratio.total, ratio.covered)),
            totalArms: ratio.total,
            ...(missingBranches ? { missingBranches } : {}),
          },
        ];
      }
    }

    return points;
  }

  if (ratio !== null) {
    return [
      {
        line: lineNumber,
        hits: ratio.covered > 0 ? 1 : 0,
        coveredArms: Math.max(0, Math.min(ratio.total, ratio.covered)),
        totalArms: ratio.total,
        ...(missingBranches ? { missingBranches } : {}),
      },
    ];
  }

  return [];
}

function parseCoberturaLines(linesNode: XmlNode | undefined): {
  lineHits: Record<number, number>;
  branchPoints: DotNetBranchPoint[];
} {
  const lineHits: Record<number, number> = {};
  const branchPoints: DotNetBranchPoint[] = [];

  if (!linesNode) {
    return { lineHits, branchPoints };
  }

  for (const lineNode of getChildrenByTag(linesNode, "line")) {
    const numberRaw = lineNode.attributes.number;
    const hitsRaw = lineNode.attributes.hits ?? "0";
    const lineNumber = numberRaw !== undefined ? Number.parseInt(numberRaw, 10) : Number.NaN;
    const hits = Number.parseInt(hitsRaw, 10);

    if (!Number.isInteger(lineNumber) || lineNumber <= 0) {
      continue;
    }

    const normalizedHits = Number.isInteger(hits) && hits > 0 ? hits : 0;
    const existingHits = lineHits[lineNumber];
    lineHits[lineNumber] =
      existingHits === undefined ? normalizedHits : Math.max(existingHits, normalizedHits);

    const parsedBranches = parseCoberturaLineBranchPoints(lineNode, lineNumber);
    if (parsedBranches.length > 0) {
      branchPoints.push(...parsedBranches);
    }
  }

  return { lineHits, branchPoints };
}

function parseOptionalNumber(raw?: string): number | undefined {
  if (raw === undefined || raw.trim().length === 0) {
    return undefined;
  }
  const value = Number.parseFloat(raw);
  return Number.isFinite(value) ? value : undefined;
}

function parseCoberturaTimestamp(raw?: string): string | undefined {
  if (!raw || raw.trim().length === 0) {
    return undefined;
  }
  const numeric = Number(raw.trim());
  if (!Number.isFinite(numeric) || numeric <= 0) {
    return undefined;
  }
  const ms = numeric < 1e12 ? numeric * 1000 : numeric;
  return new Date(ms).toISOString();
}

function resolvePathRebaser(options: DotNetParseOptions): PathRebaser | null {
  if (options.pathRebaser) {
    return options.pathRebaser;
  }
  if (options.workspaceFiles) {
    return createPathRebaser(options.workspaceFiles, options.explicitMappings);
  }
  return null;
}

function parseCoberturaFilePath(
  filename: string,
  sources: readonly string[],
  rebaser: PathRebaser | null,
): { path: string; sourceRebasedFrom?: string; isRebased: boolean } {
  const normalizedRaw = normalizeCoveragePath(filename);
  if (rebaser) {
    const rebased = rebaser.rebaseCobertura(filename, sources);
    if (rebased !== null) {
      const candidateFrom =
        sources.length > 0
          ? `${normalizeCoveragePath(sources[0] ?? "").replace(/\/+$/, "")}/${normalizedRaw.replace(/^\/+/, "")}`
          : normalizedRaw;
      return {
        path: rebased,
        sourceRebasedFrom: candidateFrom,
        isRebased: true,
      };
    }
  }
  return {
    path: normalizedRaw,
    isRebased: false,
  };
}

interface RawFileBucket {
  path: string;
  sourceRebasedFrom?: string;
  isRebased: boolean;
  entries: RawDotNetMethodEntry[];
  extraLineHits: Record<number, number>;
  extraBranchPoints: DotNetBranchPoint[];
}

/**
 * Parses a Coverlet Cobertura XML coverage report (`coverage.cobertura.xml`), rebasing file
 * paths via `@ata/core`'s `PathRebaser.rebaseCobertura` and folding C# compiler-generated
 * state-machine/closure classes back into their declaring parent methods.
 */
export function parseCoberturaXml(
  xml: string,
  options: DotNetParseOptions = {},
): DotNetCoverageReport {
  const trimmed = xml.trim();
  if (trimmed.length === 0) {
    throw new Error("Cobertura XML input is empty.");
  }

  const root = parseXmlDocument(trimmed);
  if (root?.tag !== "coverage") {
    throw new Error("Invalid Cobertura XML: expected root <coverage> element.");
  }

  const mergeStrategy = options.mergeStrategy ?? "sum";
  const rebaser = resolvePathRebaser(options);
  const generatedAt = parseCoberturaTimestamp(root.attributes.timestamp);

  const sources: string[] = [];
  for (const sourcesNode of getChildrenByTag(root, "sources")) {
    for (const sourceNode of getChildrenByTag(sourcesNode, "source")) {
      const text = sourceNode.text.trim();
      if (text.length > 0) {
        sources.push(normalizeCoveragePath(text));
      }
    }
  }

  const fileBuckets = new Map<string, RawFileBucket>();
  const unmatchedSet = new Set<string>();

  for (const packagesNode of getChildrenByTag(root, "packages")) {
    for (const packageNode of getChildrenByTag(packagesNode, "package")) {
      for (const classesNode of getChildrenByTag(packageNode, "classes")) {
        for (const classNode of getChildrenByTag(classesNode, "class")) {
          const className = classNode.attributes.name ?? "";
          const filename = classNode.attributes.filename ?? "";
          if (filename.length === 0) {
            continue;
          }

          const resolved = parseCoberturaFilePath(filename, sources, rebaser);
          if (rebaser && !resolved.isRebased) {
            unmatchedSet.add(resolved.path);
          }

          let bucket = fileBuckets.get(resolved.path);
          if (!bucket) {
            bucket = {
              path: resolved.path,
              ...(resolved.sourceRebasedFrom !== undefined
                ? { sourceRebasedFrom: resolved.sourceRebasedFrom }
                : {}),
              isRebased: resolved.isRebased,
              entries: [],
              extraLineHits: {},
              extraBranchPoints: [],
            };
            fileBuckets.set(resolved.path, bucket);
          }

          const methodsWrapper = getChildrenByTag(classNode, "methods")[0];
          const methodNodes = methodsWrapper ? getChildrenByTag(methodsWrapper, "method") : [];
          const coveredByMethods = new Set<number>();

          for (const methodNode of methodNodes) {
            const methodName = methodNode.attributes.name ?? "";
            const signature = methodNode.attributes.signature;
            const complexity = parseOptionalNumber(methodNode.attributes.complexity);
            const linesNode = getChildrenByTag(methodNode, "lines")[0];
            const parsed = parseCoberturaLines(linesNode);

            for (const lineStr of Object.keys(parsed.lineHits)) {
              coveredByMethods.add(Number(lineStr));
            }

            bucket.entries.push({
              className,
              methodName,
              ...(signature !== undefined ? { signature } : {}),
              ...(complexity !== undefined ? { complexity } : {}),
              lineHits: parsed.lineHits,
              branchPoints: parsed.branchPoints,
            });
          }

          const classLinesNode = getChildrenByTag(classNode, "lines")[0];
          const classParsed = parseCoberturaLines(classLinesNode);

          if (methodNodes.length === 0) {
            const complexity = parseOptionalNumber(classNode.attributes.complexity);
            bucket.entries.push({
              className,
              methodName: "",
              ...(complexity !== undefined ? { complexity } : {}),
              lineHits: classParsed.lineHits,
              branchPoints: classParsed.branchPoints,
            });
          } else {
            // Preserve any line present only on <class><lines> without double-counting method lines.
            for (const [lineStr, hits] of Object.entries(classParsed.lineHits)) {
              const lineNum = Number(lineStr);
              if (!coveredByMethods.has(lineNum)) {
                mergeLineHits(bucket.extraLineHits, { [lineNum]: hits }, mergeStrategy);
              }
            }
            const extraBranches = classParsed.branchPoints.filter(
              (pt) => !coveredByMethods.has(pt.line),
            );
            if (extraBranches.length > 0) {
              bucket.extraBranchPoints = mergeBranchPoints(
                bucket.extraBranchPoints,
                extraBranches,
                mergeStrategy,
              );
            }
          }
        }
      }
    }
  }

  const files: DotNetFileCoverage[] = [];
  let totalLines = 0;
  let coveredLines = 0;
  let totalBranches = 0;
  let coveredBranches = 0;

  for (const bucket of fileBuckets.values()) {
    const folded = foldDotNetMethodEntries(bucket.entries, mergeStrategy);
    const mergedFileLineHits = mergeLineHits(
      { ...folded.lineHits },
      bucket.extraLineHits,
      mergeStrategy,
    );
    const lineSummary = summarizeLineHits(mergedFileLineHits);

    const existingBranchPoints = folded.branches.flatMap((b) => b.points);
    const allBranchPoints = mergeBranchPoints(
      existingBranchPoints,
      bucket.extraBranchPoints,
      mergeStrategy,
    );
    const branches = buildBranchHitsFromPoints(allBranchPoints);
    const branchSummary = summarizeBranches(branches);

    totalLines += lineSummary.totalLines;
    coveredLines += lineSummary.coveredLines.length;
    totalBranches += branchSummary.totalBranches;
    coveredBranches += branchSummary.coveredBranches;

    files.push({
      path: bucket.path,
      ...(bucket.sourceRebasedFrom !== undefined
        ? { sourceRebasedFrom: bucket.sourceRebasedFrom }
        : {}),
      isRebased: bucket.isRebased,
      lineHits: lineSummary.sortedLineHits,
      coveredLines: lineSummary.coveredLines,
      uncoveredLines: lineSummary.uncoveredLines,
      totalLines: lineSummary.totalLines,
      lineRate: lineSummary.lineRate,
      lineCoveragePct: lineSummary.lineCoveragePct,
      branches,
      coveredBranches: branchSummary.coveredBranches,
      totalBranches: branchSummary.totalBranches,
      branchRate: branchSummary.branchRate,
      branchCoveragePct: branchSummary.branchCoveragePct,
      methods: folded.methods,
      ...(folded.complexity !== undefined ? { complexity: folded.complexity } : {}),
    });
  }

  files.sort((a, b) => a.path.localeCompare(b.path));

  return {
    format: "cobertura-xml",
    ecosystem: "dotnet",
    ...(options.reportPath ? { reportPath: options.reportPath } : {}),
    ...(generatedAt ? { generatedAt } : {}),
    sources,
    files,
    unmatchedFiles: [...unmatchedSet].sort(),
    totalLines,
    coveredLines,
    lineRate: computeTruncatedRate(coveredLines, totalLines),
    lineCoveragePct: computeTruncatedPct(coveredLines, totalLines),
    totalBranches,
    coveredBranches,
    branchRate: computeTruncatedRate(coveredBranches, totalBranches),
    branchCoveragePct: computeTruncatedPct(coveredBranches, totalBranches),
  };
}
