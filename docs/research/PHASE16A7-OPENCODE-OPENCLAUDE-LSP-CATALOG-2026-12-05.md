# Phase 16A.7 upstream research — built-in LSP catalog

Date: 2026-12-05

## OpenCode source reviewed

Repository: `anomalyco/opencode`
Branch: `dev`
Source tree commit observed during research: `5b2875caf8c39163786e06fdcbad434b052fed55`

Files reviewed:

- `services/site/src/docs/v1/content/lsp.mdx` — documents 34 built-in server entries, extension coverage, requirements, enable/disable semantics, and the rule that LSP is disabled unless configured.
- `packages/schema/src/config/lsp.ts` — server schema accepts argv-array `command`, optional `extensions`, `disabled`, `env` and `initialization`; top-level LSP setting accepts boolean or server map.

The published server inventory is: `astro`, `bash`, `clangd`, `csharp`, `clojure-lsp`, `dart`, `deno`, `elixir-ls`, `eslint`, `fsharp`, `gleam`, `gopls`, `haskell-language-server`, `jdtls`, `julials`, `kotlin-ls`, `lua-ls`, `nixd`, `ocaml-lsp`, `oxlint`, PHP/Intelephense, `prisma`, `pyright`, `razor`, Ruby LSP, `rust`, `sourcekit-lsp`, `svelte`, `terraform`, `tinymist`, `typescript`, `vue`, `yaml-ls`, and `zls`.

The current OpenCode source tree exposes the documentation and schema but did not expose a path-named LSP implementation module in the repository tree inspected. Consequently, the catalog inventory and config semantics above are directly sourced from OpenCode; the TermAgent launch commands are adapter mappings based on the published requirements and the corresponding servers' CLI conventions, not copied code from an inaccessible implementation module.

## OpenClaude source reviewed

Repository: `Twigpine/openclaude`, branch `main`.

Files reviewed:

- `src/services/lsp/config.ts` — currently loads LSP definitions from enabled plugins through `getPluginLspServers`; it is not a 34-entry built-in language catalog.
- `src/services/lsp/manager.ts` — keeps manager initialization state, refresh/reinitialization and server shutdown behavior, and registers passive diagnostics after initialization.
- `src/services/lsp/passiveFeedback.ts` — subscribes to `textDocument/publishDiagnostics`, validates notifications, and forwards bounded/normalized results into its diagnostic registry.
- `src/services/lsp/manager.availability.test.ts` — checks server availability changes after bounded spawn/initialization failures and restart exhaustion.

The existing TermAgent Phase 16A.1–16A.6 manager, diagnostics tracker and durable recovery already provide these lifecycle functions. Phase 16A.7 therefore adds catalog discovery/configuration, not a replacement LSP process manager or diagnostics implementation.

## TermAgent adaptation

- `src/lsp/catalog.ts` stores all 34 catalog metadata entries, extensions, command/argv defaults, requirements and install guidance.
- Discovery checks executability via filesystem access only. It inspects PATH and, for local Node tools, the workspace `node_modules/.bin` folder. It does not spawn commands. Local binaries are activated only after exact-workspace trust; globally resolved PATH binaries can be used when the user enables the catalog.
- Project-sensitive entries are gated by workspace markers (Deno, Astro, Prisma, Svelte and Vue); Vue also checks package dependencies instead of assuming every Vite project uses Vue.
- `lsp: true` and `lsp: {}` enable eligible built-ins. A map can override a built-in, disable it using `{ "id": { "disabled": true } }`, or add a custom server. An omitted LSP setting remains disabled; `false` remains a hard disable.
- The current TermAgent manager assigns one LSP server per file extension. Catalog entries with overlapping extensions are resolved deterministically; ESLint and Oxlint remain explicit opt-in supplemental servers so they do not silently displace a language server. An explicit config entry can intentionally take ownership of extensions.
- `termagent lsp list` is a read-only inventory command. It reports available/missing servers and does not start or download them. It may report a project-local binary before trust, but the runtime will not activate that binary until the canonical workspace is trusted.
- No programmatic package-manager or network installation path has been added. TermAgent may display installation guidance, but it never executes it. This keeps untrusted projects from causing dependency installation and avoids assuming that an upstream binary exists for Android/Termux ARM targets.

## Validation

Phase 16A.7 tests exercise the 34-entry inventory, no-spawn discovery, project-local executable resolution, `lsp: true`, object overrides, explicit disable entries, Deno project-marker selection, extension precedence, and CLI inventory behavior. See the focused test report in the phase completion document.

## Launch-command correction: Razor

The original catalog mapping used `razor-language-server`, which did not have a verified standalone executable contract. The current `dotnet/roslyn` `roslyn-language-server` README documents a .NET tool that supports both C# and Razor, uses standard LSP over stdio, supports `--autoLoadProjects`, and requires the .NET 10 runtime. The Razor catalog entry now uses `roslyn-language-server --stdio --autoLoadProjects` for `.razor`/`.cshtml`, rather than advertising an unverified command. The C# entry remains separately mapped to `csharp-ls` for `.cs`/`.csx`; these remain distinct catalog entries so TermAgent's one-server-per-extension rule is preserved.

This launch-command correction is an adapter choice supported by the Roslyn README, not a claim that OpenCode's private runtime launches it the same way. See <https://github.com/dotnet/roslyn/blob/main/src/LanguageServer/roslyn-language-server/README.md>.

## Termux package-manager verification (2026-12-05)

The official `termux/termux-packages` repository tree was inspected at commit `7624b41fe75c04119e82fc9adb4630b08f60d32e`. The following current package recipes were present:

- `packages/libllvm/clang.subpackage.sh` — defines the `clang` subpackage, includes `bin/clang*`, and replaces the former standalone `clangd` package.
- `packages/dart/build.sh` — builds the Dart SDK used by `dart language-server`.
- `packages/deno/build.sh` — builds and installs the `deno` executable.
- `packages/gleam/build.sh` — builds and installs `gleam`.
- `packages/golang/build.sh` and `packages/gopls/build.sh` — provide the Go toolchain and `gopls` executable.
- `packages/lua-language-server/build.sh` — installs the `lua-language-server` launcher and runtime files.
- `packages/rust/build.sh` and `packages/rust-analyzer/build.sh` — provide the Rust toolchain/source package and `rust-analyzer` executable.
- `packages/swift/build.sh` — explicitly enables and installs the SourceKit LSP component.
- `packages/tinymist/build.sh` — builds and installs `tinymist`.
- `packages/zls/build.sh` — builds and installs `zls`.
- `packages/nodejs-lts/build.sh` and `packages/npm/build.sh` — package Node.js LTS and npm separately.
- `packages/ruby/build.sh` — provides Ruby for RubyGems-based language-server installation.

TermAgent maps these verified package relationships to Termux hints (for example, `clang` instead of the obsolete `clangd` package name, and `swift` for SourceKit LSP). It deliberately does not advertise the Kotlin SDK package as though it installed `kotlin-language-server`.

TermAgent now detects Termux using Termux-specific environment markers (`PREFIX` under `/data/data/com.termux/files/usr`, `TERMUX_VERSION`, or `TERMUX_APP__PACKAGE_NAME`) instead of assuming that every Linux host is Termux. The read-only `lsp list` command surfaces verified `pkg install` hints for supported catalog mappings and adds `nodejs-lts` plus the separate `npm` package, or `ruby`, prerequisites ahead of matching npm/gem instructions. It never runs these commands. Device ABI support and the actual installed package set still need physical Termux acceptance.

## Validation update

The focused Phase 16A LSP compatibility set was rerun after this Termux integration: 76/76 tests passed, including a CLI sentinel regression proving that `termagent lsp list` does not execute a discovered language-server binary. No repository-wide test suite was run.
