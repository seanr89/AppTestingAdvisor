import { accessSync, constants } from "node:fs";
import path from "node:path";

export interface DartSdkProbeResult {
  hasFlutter: boolean;
  hasDart: boolean;
  setupHint?: string;
}

function isExecutableOnPath(binaryName: string, envPath: string): boolean {
  if (envPath.trim().length === 0) {
    return false;
  }
  const delimiter = process.platform === "win32" ? ";" : path.delimiter;
  const extensions = process.platform === "win32" ? [".bat", ".cmd", ".exe", ""] : [""];
  const dirs = envPath.split(delimiter).filter((d) => d.length > 0);

  for (const dir of dirs) {
    for (const ext of extensions) {
      const candidate = path.join(dir, `${binaryName}${ext}`);
      try {
        accessSync(candidate, constants.X_OK);
        return true;
      } catch {
        // Keep checking remaining PATH entries.
      }
    }
  }
  return false;
}

/**
 * Fast, non-spawning check for `flutter` and `dart` executables on `PATH`.
 * Never throws; returns a structured `setupHint` when a requested SDK is missing.
 */
export function detectDartFlutterSdkOnPath(
  envPath: string = process.env.PATH ?? "",
  options: { requireFlutter?: boolean } = {},
): DartSdkProbeResult {
  const hasFlutter = isExecutableOnPath("flutter", envPath);
  const hasDart = isExecutableOnPath("dart", envPath);

  if (options.requireFlutter && !hasFlutter) {
    return {
      hasFlutter,
      hasDart,
      setupHint:
        "Flutter SDK (`flutter`) was not found on PATH. Static analysis and coverage ingestion still work from existing lcov.info reports; install Flutter (https://docs.flutter.dev/get-started/install) to run `flutter test --coverage` or `flutter analyze`.",
    };
  }

  if (!options.requireFlutter && !hasDart && !hasFlutter) {
    return {
      hasFlutter,
      hasDart,
      setupHint:
        "Dart SDK (`dart`) was not found on PATH. Coverage ingestion still works from existing lcov.info reports; install Dart (https://dart.dev/get-dart) to run `dart test` or `dart analyze`.",
    };
  }

  return { hasFlutter, hasDart };
}
