.DEFAULT_GOAL := help

# Configurable variables
PORT ?= 4173
UI_PORT ?= 5173
REPO ?=
REPORT ?=
FORMAT ?= markdown
DIFF ?= 0
BASE ?=
FAIL_ON_HIGH_RISK ?= 0
NO_OPEN ?= 0

DEMO_REPO := fixtures/polyglot-sample
DEMO_REPORT := $(CURDIR)/fixtures/polyglot-sample/golden-reports
ANALYZER_PROJ := tools/dotnet-ast-analyzer/DotNetAstAnalyzer.csproj
CLI_ENTRY := packages/cli/dist/cli.js

.PHONY: help check-tools install build-analyzer build run demo dev scan \
	lint typecheck test check clean

help: ## Show available targets and configurable variables
	@printf "AppTestingAdvisor — Local Build & Run Targets\n\n"
	@printf "Usage:\n  make <target> [VAR=value ...]\n\n"
	@printf "Targets:\n"
	@awk 'BEGIN {FS = ":.*## "} /^[a-zA-Z0-9_-]+:.*## / {printf "  %-16s %s\n", $$1, $$2}' $(MAKEFILE_LIST)
	@printf "\nVariables:\n"
	@printf "  %-16s %s (default: %s)\n" "REPO" "Path to repository to analyze" "$(if $(REPO),$(REPO),<none>)"
	@printf "  %-16s %s (default: %s)\n" "REPORT" "Coverage report file, dir, or glob" "$(if $(REPORT),$(REPORT),<none>)"
	@printf "  %-16s %s (default: %s)\n" "PORT" "Backend HTTP/SSE port on 127.0.0.1" "$(PORT)"
	@printf "  %-16s %s (default: %s)\n" "UI_PORT" "Vite HMR port for 'make dev'" "$(UI_PORT)"
	@printf "  %-16s %s (default: %s)\n" "FORMAT" "Output format for 'make scan' (json|markdown)" "$(FORMAT)"
	@printf "  %-16s %s (default: %s)\n" "DIFF" "Set to 1 to filter 'make scan' to Git diff" "$(DIFF)"
	@printf "  %-16s %s (default: %s)\n" "BASE" "Optional base Git ref for 'make scan --diff'" "$(if $(BASE),$(BASE),<none>)"
	@printf "  %-16s %s (default: %s)\n" "FAIL_ON_HIGH_RISK" "Set to 1 to exit non-zero on high-risk gaps" "$(FAIL_ON_HIGH_RISK)"
	@printf "  %-16s %s (default: %s)\n" "NO_OPEN" "Set to 1 to skip auto-opening the browser" "$(NO_OPEN)"

check-tools: ## Verify node, pnpm, and dotnet are installed
	@command -v node >/dev/null 2>&1 || { echo "Error: 'node' (>=24) is required but not found on PATH." >&2; exit 1; }
	@command -v pnpm >/dev/null 2>&1 || { echo "Error: 'pnpm' (>=9) is required but not found on PATH." >&2; exit 1; }
	@command -v dotnet >/dev/null 2>&1 || { echo "Error: 'dotnet' (9.0/10.0 SDK) is required but not found on PATH." >&2; exit 1; }

install: check-tools ## Install Node workspace deps and restore .NET analyzer
	pnpm install
	dotnet restore $(ANALYZER_PROJ) --nologo

build-analyzer: check-tools ## Build the Roslyn C# AST analyzer
	dotnet build $(ANALYZER_PROJ) --nologo

build: build-analyzer ## Build Roslyn analyzer, TS packages, and Vite frontend
	pnpm build

run: build ## Build and launch combined local workbench (REPO=..., REPORT=..., PORT=...)
	@args="--port $(PORT)"; \
	if [ -n "$(REPO)" ]; then args="\"$(REPO)\" $$args"; fi; \
	if [ -n "$(REPORT)" ]; then args="$$args --report \"$(REPORT)\""; fi; \
	if [ "$(NO_OPEN)" = "1" ]; then args="$$args --no-open"; fi; \
	eval "exec node $(CLI_ENTRY) $$args"

demo: ## Build and launch workbench on the seeded polyglot fixture
	@$(MAKE) --no-print-directory run REPO="$(DEMO_REPO)" REPORT="$(DEMO_REPORT)" PORT="$(PORT)" NO_OPEN="$(NO_OPEN)"

dev: build ## Start backend (127.0.0.1:PORT) and Vite HMR UI (127.0.0.1:UI_PORT) together
	@echo "Starting backend on http://127.0.0.1:$(PORT) and Vite UI on http://127.0.0.1:$(UI_PORT) ..."
	@echo "Press Ctrl-C to stop both processes."
	@set -eu; \
	backend_pid=""; \
	ui_pid=""; \
	ATA_SESSION_TOKEN="$$(node -e "process.stdout.write(require('node:crypto').randomBytes(32).toString('hex'))")"; \
	ATA_BACKEND_PORT="$(PORT)"; \
	ATA_ALLOWED_ORIGINS="http://127.0.0.1:$(UI_PORT),http://localhost:$(UI_PORT)"; \
	export ATA_SESSION_TOKEN ATA_BACKEND_PORT ATA_ALLOWED_ORIGINS; \
	cleanup() { \
		trap - INT TERM EXIT; \
		if [ -n "$$ui_pid" ]; then kill "$$ui_pid" 2>/dev/null || true; fi; \
		if [ -n "$$backend_pid" ]; then kill "$$backend_pid" 2>/dev/null || true; fi; \
		wait 2>/dev/null || true; \
	}; \
	trap cleanup INT TERM EXIT; \
	if [ -n "$(REPO)" ] && [ -n "$(REPORT)" ]; then \
		node $(CLI_ENTRY) "$(REPO)" --report "$(REPORT)" --port $(PORT) --no-open & \
	elif [ -n "$(REPO)" ]; then \
		node $(CLI_ENTRY) "$(REPO)" --port $(PORT) --no-open & \
	elif [ -n "$(REPORT)" ]; then \
		node $(CLI_ENTRY) --report "$(REPORT)" --port $(PORT) --no-open & \
	else \
		node $(CLI_ENTRY) --port $(PORT) --no-open & \
	fi; \
	backend_pid=$$!; \
	pnpm --filter @ata/ui dev --port $(UI_PORT) & \
	ui_pid=$$!; \
	wait "$$backend_pid" "$$ui_pid"

scan: check-tools ## Run headless CLI scan (REPO=..., FORMAT=json|markdown, DIFF=1)
	@$(MAKE) --no-print-directory build >&2
	@args="scan"; \
	if [ -n "$(REPO)" ]; then args="$$args \"$(REPO)\""; fi; \
	if [ -n "$(REPORT)" ]; then args="$$args --report \"$(REPORT)\""; fi; \
	if [ "$(DIFF)" = "1" ]; then args="$$args --diff"; fi; \
	if [ -n "$(BASE)" ]; then args="$$args --base \"$(BASE)\""; fi; \
	if [ "$(FAIL_ON_HIGH_RISK)" = "1" ]; then args="$$args --fail-on-high-risk"; fi; \
	args="$$args --format \"$(FORMAT)\""; \
	eval "exec node $(CLI_ENTRY) $$args"

lint: check-tools ## Run Biome lint/format checks
	pnpm lint

typecheck: check-tools ## Run TypeScript typechecking across all packages
	pnpm typecheck

test: build-analyzer ## Run Vitest suite (builds Roslyn analyzer first)
	pnpm test

check: build-analyzer lint typecheck test ## Run full verification suite (analyzer, lint, typecheck, test)

clean: ## Remove build outputs (dist, tsbuildinfo, .NET bin/obj)
	rm -rf tools/dotnet-ast-analyzer/bin tools/dotnet-ast-analyzer/obj
	find packages -maxdepth 2 -type d -name dist -exec rm -rf {} +
	find packages -maxdepth 2 -type f -name '*.tsbuildinfo' -delete
	rm -f tsconfig.tsbuildinfo
