import { normalizeCoveragePath } from "@ata/core";
import {
  buildMissedBranchSummary,
  type CoverageParseOptions,
  computeBranchStats,
  computeFunctionStats,
  computeLineStats,
  type ParsedBranchHit,
  type ParsedCoverageReport,
  type ParsedFileCoverage,
  type ParsedFunctionHit,
  summarizeParsedFiles,
} from "./types.js";

interface XmlNode {
  tag: string;
  attributes: Record<string, string>;
  children: XmlNode[];
  text: string;
}

function decodeXmlEntities(raw: string): string {
  return raw
    .replace(/&#x([0-9a-fA-F]+);/g, (_match, hex: string) =>
      String.fromCodePoint(Number.parseInt(hex, 16)),
    )
    .replace(/&#([0-9]+);/g, (_match, dec: string) =>
      String.fromCodePoint(Number.parseInt(dec, 10)),
    )
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
}

function parseAttributes(attrString: string): Record<string, string> {
  const attributes: Record<string, string> = {};
  const attrRegex = /([A-Za-z_][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let match = attrRegex.exec(attrString);
  while (match !== null) {
    const key = match[1];
    const value = match[2] ?? match[3] ?? "";
    if (key !== undefined) {
      attributes[key] = decodeXmlEntities(value);
    }
    match = attrRegex.exec(attrString);
  }
  return attributes;
}

function parseXmlDocument(xml: string): XmlNode | null {
  const root: XmlNode = { tag: "#document", attributes: {}, children: [], text: "" };
  const stack: XmlNode[] = [root];

  let cursor = 0;
  const length = xml.length;

  while (cursor < length) {
    const lt = xml.indexOf("<", cursor);
    if (lt === -1) {
      const trailing = xml.slice(cursor);
      const top = stack[stack.length - 1];
      if (top !== undefined && trailing.trim().length > 0) {
        top.text += decodeXmlEntities(trailing);
      }
      break;
    }

    if (lt > cursor) {
      const textChunk = xml.slice(cursor, lt);
      const top = stack[stack.length - 1];
      if (top !== undefined && textChunk.trim().length > 0) {
        top.text += decodeXmlEntities(textChunk);
      }
    }

    // XML comments: <!-- ... -->
    if (xml.startsWith("<!--", lt)) {
      const commentEnd = xml.indexOf("-->", lt + 4);
      if (commentEnd === -1) {
        throw new Error("Invalid Cobertura XML: unterminated comment");
      }
      cursor = commentEnd + 3;
      continue;
    }

    // CDATA sections: <![CDATA[ ... ]]>
    if (xml.startsWith("<![CDATA[", lt)) {
      const cdataEnd = xml.indexOf("]]>", lt + 9);
      if (cdataEnd === -1) {
        throw new Error("Invalid Cobertura XML: unterminated CDATA section");
      }
      const top = stack[stack.length - 1];
      if (top !== undefined) {
        top.text += xml.slice(lt + 9, cdataEnd);
      }
      cursor = cdataEnd + 3;
      continue;
    }

    // Processing instructions / XML declarations / DOCTYPE
    if (xml.startsWith("<?", lt)) {
      const piEnd = xml.indexOf("?>", lt + 2);
      if (piEnd === -1) {
        throw new Error("Invalid Cobertura XML: unterminated processing instruction");
      }
      cursor = piEnd + 2;
      continue;
    }

    if (xml.startsWith("<!", lt)) {
      const declEnd = xml.indexOf(">", lt + 2);
      if (declEnd === -1) {
        throw new Error("Invalid Cobertura XML: unterminated declaration");
      }
      cursor = declEnd + 1;
      continue;
    }

    // Find tag end `>` ignoring quoted attribute values.
    let gt = lt + 1;
    let inQuote: '"' | "'" | null = null;
    while (gt < length) {
      const ch = xml[gt];
      if (inQuote !== null) {
        if (ch === inQuote) {
          inQuote = null;
        }
      } else if (ch === '"' || ch === "'") {
        inQuote = ch;
      } else if (ch === ">") {
        break;
      }
      gt += 1;
    }

    if (gt >= length) {
      throw new Error("Invalid Cobertura XML: unterminated tag");
    }

    const rawTag = xml.slice(lt + 1, gt).trim();
    cursor = gt + 1;

    if (rawTag.startsWith("/")) {
      const closeName = rawTag.slice(1).trim();
      const popped = stack[stack.length - 1];
      if (popped !== undefined && popped.tag === closeName && stack.length > 1) {
        stack.pop();
      }
      continue;
    }

    const selfClosing = rawTag.endsWith("/");
    const tagBody = selfClosing ? rawTag.slice(0, -1).trim() : rawTag;
    const spaceIdx = tagBody.search(/\s/);
    const tagName = spaceIdx === -1 ? tagBody : tagBody.slice(0, spaceIdx);
    const attrPart = spaceIdx === -1 ? "" : tagBody.slice(spaceIdx + 1);

    if (tagName.length === 0) {
      continue;
    }

    const node: XmlNode = {
      tag: tagName,
      attributes: parseAttributes(attrPart),
      children: [],
      text: "",
    };

    const parent = stack[stack.length - 1];
    if (parent !== undefined) {
      parent.children.push(node);
    }

    if (!selfClosing) {
      stack.push(node);
    }
  }

  return root.children.find((child) => child.tag === "coverage") ?? root.children[0] ?? null;
}

function getChild(node: XmlNode, tag: string): XmlNode | undefined {
  return node.children.find((child) => child.tag === tag);
}

function getChildren(node: XmlNode, tag: string): XmlNode[] {
  return node.children.filter((child) => child.tag === tag);
}

function parseConditionCoverage(
  conditionCoverage: string | undefined,
  conditionNodes: readonly XmlNode[],
): { coveredPaths: number; totalPaths: number; hits: number[] } | null {
  if (conditionCoverage !== undefined) {
    const ratioMatch = /\(\s*(\d+)\s*\/\s*(\d+)\s*\)/.exec(conditionCoverage);
    if (ratioMatch !== null) {
      const covered = Number.parseInt(ratioMatch[1] ?? "0", 10);
      const total = Number.parseInt(ratioMatch[2] ?? "0", 10);
      if (Number.isFinite(covered) && Number.isFinite(total) && total > 0) {
        const clampedCovered = Math.min(Math.max(0, covered), total);
        const hits = [
          ...new Array<number>(clampedCovered).fill(1),
          ...new Array<number>(total - clampedCovered).fill(0),
        ];
        return { coveredPaths: clampedCovered, totalPaths: total, hits };
      }
    }
  }

  if (conditionNodes.length > 0) {
    const hits = conditionNodes.map((cond) => {
      const pctRaw = cond.attributes.coverage ?? "0%";
      const pct = Number.parseFloat(pctRaw.replace("%", ""));
      return Number.isFinite(pct) && pct > 0 ? 1 : 0;
    });
    const totalPaths = hits.length;
    const coveredPaths = hits.filter((h) => h > 0).length;
    return { coveredPaths, totalPaths, hits };
  }

  return null;
}

interface MutableFileAccumulator {
  path: string;
  rawPath: string;
  wasRebased: boolean;
  lineHits: Record<number, number>;
  branchesByLine: Map<number, ParsedBranchHit>;
  functions: Map<string, ParsedFunctionHit>;
}

function parseLineNode(lineNode: XmlNode, acc: MutableFileAccumulator): void {
  const lineNumber = Number.parseInt(lineNode.attributes.number ?? "", 10);
  const hits = Number.parseInt(lineNode.attributes.hits ?? "0", 10);
  if (!Number.isFinite(lineNumber) || lineNumber <= 0) {
    return;
  }

  const normalizedHits = Number.isFinite(hits) && hits > 0 ? hits : 0;
  const existingHits = acc.lineHits[lineNumber];
  if (existingHits === undefined || normalizedHits > existingHits) {
    acc.lineHits[lineNumber] = normalizedHits;
  }

  const isBranch = lineNode.attributes.branch?.toLowerCase() === "true";
  if (!isBranch) {
    return;
  }

  const conditionsContainer = getChild(lineNode, "conditions");
  const conditionNodes =
    conditionsContainer !== undefined ? getChildren(conditionsContainer, "condition") : [];

  const parsedCond = parseConditionCoverage(
    lineNode.attributes["condition-coverage"],
    conditionNodes,
  );
  if (parsedCond === null) {
    return;
  }

  const existingBranch = acc.branchesByLine.get(lineNumber);
  if (
    existingBranch !== undefined &&
    existingBranch.coveredPaths >= parsedCond.coveredPaths &&
    existingBranch.totalPaths >= parsedCond.totalPaths
  ) {
    return;
  }

  const isPartial = parsedCond.coveredPaths > 0 && parsedCond.coveredPaths < parsedCond.totalPaths;
  const missingBranchesAttr = lineNode.attributes["missing-branches"];

  const branch: ParsedBranchHit = {
    id: `${acc.path}:b:${lineNumber}`,
    line: lineNumber,
    kind: "other",
    rawType: "cobertura-cond",
    hits: parsedCond.hits,
    totalPaths: parsedCond.totalPaths,
    coveredPaths: parsedCond.coveredPaths,
    isPartial,
  };

  if (missingBranchesAttr !== undefined && missingBranchesAttr.trim().length > 0 && isPartial) {
    branch.missedSummary = `Missing branch arm(s): ${missingBranchesAttr.trim()} (${parsedCond.coveredPaths}/${parsedCond.totalPaths})`;
  } else {
    const summary = buildMissedBranchSummary("other", parsedCond.hits);
    if (summary !== undefined) {
      branch.missedSummary = summary;
    }
  }

  acc.branchesByLine.set(lineNumber, branch);
}

/**
 * Parses a Cobertura XML report (`<sources>`, `<class filename>`, `<lines><line ...>`)
 * into a normalized {@link ParsedCoverageReport}.
 */
export function parseCoberturaXml(
  xml: string,
  options: CoverageParseOptions = {},
): ParsedCoverageReport {
  const warnings: string[] = [];
  const unmatchedPaths: string[] = [];
  const unmatchedStrategy = options.unmatchedStrategy ?? "skip";

  const root = parseXmlDocument(xml);
  if (root === null || root.tag !== "coverage") {
    throw new Error("Invalid Cobertura XML: missing <coverage> root element");
  }

  const sourcesNode = getChild(root, "sources");
  const sources =
    sourcesNode !== undefined
      ? getChildren(sourcesNode, "source")
          .map((node) => node.text.trim())
          .filter((src) => src.length > 0)
      : [];

  const fileMap = new Map<string, MutableFileAccumulator>();
  const packagesNode = getChild(root, "packages");
  const packageNodes = packagesNode !== undefined ? getChildren(packagesNode, "package") : [];

  for (const pkgNode of packageNodes) {
    const classesNode = getChild(pkgNode, "classes");
    const classNodes = classesNode !== undefined ? getChildren(classesNode, "class") : [];

    for (const classNode of classNodes) {
      const filename = classNode.attributes.filename?.trim();
      if (filename === undefined || filename.length === 0) {
        warnings.push("Skipped Cobertura <class> element without filename attribute");
        continue;
      }

      const normalizedPath = normalizeCoveragePath(filename);
      let resolvedPath = normalizedPath;
      let wasRebased = false;

      if (options.pathRebaser !== undefined) {
        const rebased =
          options.pathRebaser.rebaseCobertura !== undefined
            ? options.pathRebaser.rebaseCobertura(filename, sources)
            : options.pathRebaser.rebase(filename);
        if (rebased === null) {
          unmatchedPaths.push(filename);
          if (unmatchedStrategy === "skip") {
            continue;
          }
        } else {
          resolvedPath = rebased;
          wasRebased = rebased !== normalizedPath;
        }
      }

      let acc = fileMap.get(resolvedPath);
      if (acc === undefined) {
        acc = {
          path: resolvedPath,
          rawPath: filename,
          wasRebased,
          lineHits: {},
          branchesByLine: new Map(),
          functions: new Map(),
        };
        fileMap.set(resolvedPath, acc);
      }

      // Parse methods first to record function names/start lines/hits.
      const methodsNode = getChild(classNode, "methods");
      const methodNodes = methodsNode !== undefined ? getChildren(methodsNode, "method") : [];
      const classLinesNode = getChild(classNode, "lines");
      const classLineNodes =
        classLinesNode !== undefined ? getChildren(classLinesNode, "line") : [];

      for (const methodNode of methodNodes) {
        const methodName = methodNode.attributes.name?.trim() || "(anonymous)";
        const methodLinesNode = getChild(methodNode, "lines");
        const methodLineNodes =
          methodLinesNode !== undefined ? getChildren(methodLinesNode, "line") : [];

        let startLine = Number.POSITIVE_INFINITY;
        let maxHits = 0;

        for (const mLine of methodLineNodes) {
          const lineNum = Number.parseInt(mLine.attributes.number ?? "", 10);
          const lineHits = Number.parseInt(mLine.attributes.hits ?? "0", 10);
          if (Number.isFinite(lineNum) && lineNum > 0 && lineNum < startLine) {
            startLine = lineNum;
          }
          if (Number.isFinite(lineHits) && lineHits > maxHits) {
            maxHits = lineHits;
          }
          // If class-level <lines> is empty, fold method lines into the file.
          if (classLineNodes.length === 0) {
            parseLineNode(mLine, acc);
          }
        }

        const fnLine = Number.isFinite(startLine) ? startLine : 1;
        const fnKey = `${methodName}@${fnLine}`;
        const existingFn = acc.functions.get(fnKey);
        if (existingFn !== undefined) {
          existingFn.hits = Math.max(existingFn.hits, maxHits);
        } else {
          acc.functions.set(fnKey, {
            id: fnKey,
            name: methodName,
            line: fnLine,
            hits: maxHits,
          });
        }
      }

      for (const lineNode of classLineNodes) {
        parseLineNode(lineNode, acc);
      }
    }
  }

  const files: ParsedFileCoverage[] = [];
  for (const acc of fileMap.values()) {
    const branches = [...acc.branchesByLine.values()].sort((a, b) => a.line - b.line);
    const functions = [...acc.functions.values()].sort((a, b) => {
      if (a.line !== b.line) {
        return a.line - b.line;
      }
      return a.name.localeCompare(b.name);
    });

    const lineStats = computeLineStats(acc.lineHits);
    const branchStats = computeBranchStats(branches);
    const functionStats = computeFunctionStats(functions);

    files.push({
      path: acc.path,
      rawPath: acc.rawPath,
      wasRebased: acc.wasRebased,
      format: "cobertura-xml",
      lineHits: acc.lineHits,
      ...lineStats,
      branches,
      ...branchStats,
      functions,
      ...functionStats,
    });
  }

  files.sort((a, b) => a.path.localeCompare(b.path));

  return {
    format: "cobertura-xml",
    ecosystem: "node-ts",
    reportPath: options.reportPath,
    files,
    summary: summarizeParsedFiles(files),
    unmatchedPaths,
    warnings,
  };
}
