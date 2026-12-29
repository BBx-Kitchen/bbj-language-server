# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Overview

A Langium-based language server for BBj (BASIS Business Language) powering both a VS Code extension and an IntelliJ plugin through a single shared language server. The BBj language is **case-insensitive**.

## Build & Test Commands

All commands run from `bbj-vscode/`:

```bash
npm run langium:generate       # Regenerate AST/grammar from bbj.langium (run after grammar changes)
npm test                       # Run all tests (vitest); BBj/Java-dependent tests are skipped unless BBj is reachable
npm run test:bbj               # Run all tests incl. BBj-side tests (RUN_BBJ_TESTS=1); needs java-interop up on :5008
npx vitest run <file>          # Run a single test file, e.g. npx vitest run test/validation.test.ts
npm run interop-harness -- --host … --port …   # Java interop test harness against a live interop peer (writes tools/interop-test-harness/report.html)
```

Java interop (from `java-interop/`):
```bash
./gradlew build
./gradlew run                  # Starts socket service on localhost:5008
```

IntelliJ plugin (from `bbj-intellij/`):
```bash
./gradlew build
```
Build `bbj-vscode` first — `./gradlew build` (or `buildPlugin`) fails fast if `bbj-vscode/out/language/main.cjs` is missing; any host JDK works, since the toolchain JDK (21 for bbj-intellij) is provisioned automatically.

### CI gates

Every pull request to `main` and every push to `main` runs `.github/workflows/build.yml`: build, `npm run lint`,
`npm run typecheck:test`, then `npm test`, then (pull requests only) packages a test VSIX — any failing step fails
the PR. `.github/workflows/workflow-hygiene.yml` runs three dependency-free checkers from the
repo root on every push and pull request to `main`; run them locally before pushing a workflow
change:
```bash
node bbj-vscode/tools/check-workflow-secrets.mjs .github/workflows .github/actions/*        # no inline secrets in run: bodies
node bbj-vscode/tools/check-gradle-wrapper.mjs                                              # wrapper checksum pinned and validated
node bbj-vscode/tools/check-action-pins-and-permissions.mjs                                 # actions SHA-pinned, least-privilege permissions
```

## Architecture

### Langium Pipeline

The language server follows Langium's architecture with custom service overrides registered via dependency injection in `bbj-vscode/src/language/bbj-module.ts`. Key services:

- **Grammar**: `src/language/bbj.langium` — complete BBj syntax definition. Changes here require `npm run langium:generate` to regenerate `src/language/generated/` (AST types in `ast.ts`, grammar in `grammar.ts`, DI module in `module.ts`). Never edit generated files directly.
- **Java interop**: Java class data arriving from the interop peer must pass through `java-peer-guard.ts` (bounds, escapes, validates) before it reaches the AST, hover, or completion.
- **Javadoc**: `services.java.JavadocProvider` is injected per services set; there is no static singleton.
- **Shared with IntelliJ**: the TextMate grammars (`syntaxes/`) and language configurations are copied byte-identically into the IntelliJ plugin by `bbj-intellij/build.gradle.kts`'s `copyTextMateBundle` task, so a change affects both IDEs.

### AST Type Constants

Langium 4.x uses `ClassName` (the string type constant) for `$type` checks. For example: `$type: JavaClass` (not a string literal). Use `isXxx()` type guard functions from `generated/ast.ts` for runtime type checks.

### Shell and File-Access Rules

The Claude Code permission hooks block reads of `.env` and other secret-bearing files, and they cannot tell a scoped search from a secret read when a shell command is opaque. A chained `cd … && grep …`, a relative path, or a bare recursive `grep -r`/`find`/`cat` over a directory trips that block and forces a manual approval prompt. To keep the hooks quiet and the run autonomous:

- **Search and read with the built-in tools first:** use `Grep` for content search, `Glob` for file discovery, and `Read` for file contents. Only fall back to shell `grep`/`find`/`cat` when a built-in tool genuinely cannot do the job (for example a pipeline into another program).
- **Every shell path is absolute and complete.** Name the exact file or the exact directory from the repo root (`/home/coder/repos/bbj-language-server/...`); never rely on the current working directory, and never use `.`/`..` or `~` shortcuts as the search target.
- **Never chain `cd` with `grep`, `find`, `cat`, `sed`, `head`, or `tail`.** Run the command directly against the absolute path instead of changing directory first. `cd` is acceptable only in front of a build tool that needs its project directory (`cd /home/coder/repos/bbj-language-server/bbj-intellij && ./gradlew …`, `npm --prefix …` is preferred where the tool supports it).
- **No blind recursive scans.** `grep -r` and `find` over a directory sweep secret files by accident; scope the target to the specific files or subtree needed (`--include` / `-name` filters, or the `Grep` tool with a `glob`), and never point any read at `.env*`, `*.pem`, `*.key`, or credential stores.
- **Scope commit staging the same way:** `git add <exact path>` only, never `git add -A` or `git add .`.
