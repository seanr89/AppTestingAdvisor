#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
GOLDEN_DIR="${SCRIPT_DIR}/golden-reports"
TS_APP_DIR="${SCRIPT_DIR}/ts-app"
DOTNET_DIR="${SCRIPT_DIR}/dotnet-api"
DOTNET_RESULTS_DIR="${DOTNET_DIR}/TestResults"

mkdir -p "${GOLDEN_DIR}"

echo "==> Running ts-app (Vitest + Istanbul coverage)..."
if [ ! -d "${TS_APP_DIR}/node_modules" ]; then
  (cd "${TS_APP_DIR}" && pnpm install --ignore-workspace)
fi
(cd "${TS_APP_DIR}" && pnpm build && pnpm test:coverage)

cp "${TS_APP_DIR}/coverage/coverage-final.json" "${GOLDEN_DIR}/coverage-final.json"
cp "${TS_APP_DIR}/coverage/lcov.info" "${GOLDEN_DIR}/lcov.info"

echo "==> Running dotnet-api (xUnit + Coverlet coverage)..."
rm -rf "${DOTNET_RESULTS_DIR}"
dotnet test "${DOTNET_DIR}/DotNetApi.sln" \
  --settings "${DOTNET_DIR}/coverlet.runsettings" \
  --collect:"XPlat Code Coverage" \
  --results-directory "${DOTNET_RESULTS_DIR}"

COBERTURA_FILE="$(find "${DOTNET_RESULTS_DIR}" -name 'coverage.cobertura.xml' | head -n 1)"
COVERLET_JSON_FILE="$(find "${DOTNET_RESULTS_DIR}" -name 'coverage.json' | head -n 1)"

if [ -z "${COBERTURA_FILE}" ] || [ ! -f "${COBERTURA_FILE}" ]; then
  echo "ERROR: coverage.cobertura.xml was not generated" >&2
  exit 1
fi

if [ -z "${COVERLET_JSON_FILE}" ] || [ ! -f "${COVERLET_JSON_FILE}" ]; then
  echo "ERROR: coverage.json was not generated" >&2
  exit 1
fi

cp "${COBERTURA_FILE}" "${GOLDEN_DIR}/coverage.cobertura.xml"
cp "${COVERLET_JSON_FILE}" "${GOLDEN_DIR}/coverage.json"

echo "==> Updated golden reports in ${GOLDEN_DIR}:"
ls -lh "${GOLDEN_DIR}"
