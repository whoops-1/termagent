import path from 'node:path'
import process from 'node:process'
import { promises as fs } from 'node:fs'
import type { LspServerDefinition } from './manager.js'

/**
 * Built-in LSP metadata adapted from OpenCode's published LSP catalog.
 * TermAgent deliberately does not download or install any of these programs.
 */
export interface LspCatalogEntry {
  id: string
  title: string
  command: string
  args: string[]
  extensions: Record<string, string>
  requirement: string
  install: string
  localDependency?: boolean
  projectMarkers?: string[]
  projectDependencies?: string[]
  supplemental?: boolean
  platforms?: string[]
  /** Verified package names in the official Termux repositories, when available. */
  termuxPackages?: string[]
}

export interface LspCatalogStatus {
  id: string
  title: string
  extensions: string[]
  command: string
  available: boolean
  eligible: boolean
  executable?: string
  requirement: string
  install: string
  reason?: string
  enabled: boolean
  supplemental?: boolean
  termuxInstall?: string
}

const languageMap = (extensions: string[], languageId: string): Record<string, string> =>
  Object.fromEntries(extensions.map(extension => [extension, languageId]))

const entries: LspCatalogEntry[] = [
  { id: 'astro', title: 'Astro', command: 'astro-ls', args: ['--stdio'], extensions: languageMap(['.astro'], 'astro'), requirement: 'Astro project and @astrojs/language-server', install: 'npm install --save-dev @astrojs/language-server', localDependency: true, projectMarkers: ['astro.config.mjs', 'astro.config.js', 'astro.config.ts'] },
  { id: 'bash', title: 'Bash', command: 'bash-language-server', args: ['start'], extensions: languageMap(['.sh', '.bash', '.zsh', '.ksh'], 'shellscript'), requirement: 'bash-language-server executable', install: 'npm install --global bash-language-server' },
  { id: 'clangd', title: 'C / C++', command: 'clangd', args: [], extensions: { '.c': 'c', '.cpp': 'cpp', '.cc': 'cpp', '.cxx': 'cpp', '.c++': 'cpp', '.h': 'cpp', '.hpp': 'cpp', '.hh': 'cpp', '.hxx': 'cpp', '.h++': 'cpp' }, requirement: 'clangd executable (often packaged with LLVM/Clang)', install: 'Install LLVM/Clang with clangd included', termuxPackages: ['clang'] },
  { id: 'csharp', title: 'C#', command: 'csharp-ls', args: [], extensions: languageMap(['.cs', '.csx'], 'csharp'), requirement: '.NET SDK and csharp-ls', install: 'Install the .NET SDK, then install csharp-ls as a .NET tool' },
  { id: 'clojure-lsp', title: 'Clojure', command: 'clojure-lsp', args: [], extensions: languageMap(['.clj', '.cljs', '.cljc', '.edn'], 'clojure'), requirement: 'clojure-lsp executable', install: 'Install clojure-lsp for your platform' },
  { id: 'dart', title: 'Dart', command: 'dart', args: ['language-server', '--protocol=lsp'], extensions: languageMap(['.dart'], 'dart'), requirement: 'Dart SDK', install: 'Install the Dart SDK', termuxPackages: ['dart'] },
  { id: 'deno', title: 'Deno', command: 'deno', args: ['lsp'], extensions: languageMap(['.ts', '.tsx', '.js', '.jsx', '.mjs'], 'typescript'), requirement: 'Deno executable and deno.json/deno.jsonc project marker', install: 'Install Deno; Deno projects are detected from deno.json or deno.jsonc', projectMarkers: ['deno.json', 'deno.jsonc'], termuxPackages: ['deno'] },
  { id: 'elixir-ls', title: 'Elixir', command: 'elixir-ls', args: [], extensions: languageMap(['.ex', '.exs'], 'elixir'), requirement: 'ElixirLS launcher and Elixir runtime', install: 'Install ElixirLS and the Elixir runtime' },
  { id: 'eslint', title: 'ESLint', command: 'vscode-eslint-language-server', args: ['--stdio'], extensions: languageMap(['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.mts', '.cts', '.vue'], 'typescript'), requirement: 'vscode-eslint-language-server and project ESLint dependency', install: 'npm install --save-dev vscode-langservers-extracted eslint', localDependency: true, supplemental: true },
  { id: 'fsharp', title: 'F#', command: 'fsautocomplete', args: ['--adaptive-lsp-server-enabled'], extensions: languageMap(['.fs', '.fsi', '.fsx', '.fsscript'], 'fsharp'), requirement: '.NET SDK and FsAutoComplete', install: 'Install the .NET SDK and FsAutoComplete' },
  { id: 'gleam', title: 'Gleam', command: 'gleam', args: ['lsp'], extensions: languageMap(['.gleam'], 'gleam'), requirement: 'Gleam executable', install: 'Install the Gleam toolchain', termuxPackages: ['gleam'] },
  { id: 'gopls', title: 'Go', command: 'gopls', args: [], extensions: languageMap(['.go'], 'go'), requirement: 'gopls and Go toolchain', install: 'go install golang.org/x/tools/gopls@latest', termuxPackages: ['golang', 'gopls'] },
  { id: 'haskell-language-server', title: 'Haskell', command: 'haskell-language-server-wrapper', args: ['--lsp'], extensions: languageMap(['.hs', '.lhs'], 'haskell'), requirement: 'Haskell Language Server wrapper', install: 'Install Haskell Language Server for your GHC version' },
  { id: 'jdtls', title: 'Java', command: 'jdtls', args: [], extensions: languageMap(['.java'], 'java'), requirement: 'Java SDK 21+ and jdtls', install: 'Install a Java SDK (21+) and Eclipse JDT Language Server' },
  { id: 'julials', title: 'Julia', command: 'julia', args: ['--startup-file=no', '--history-file=no', '-e', 'using LanguageServer; runserver()'], extensions: languageMap(['.jl'], 'julia'), requirement: 'Julia and LanguageServer.jl', install: 'Install Julia and add LanguageServer.jl to its language-server environment' },
  { id: 'kotlin-ls', title: 'Kotlin', command: 'kotlin-language-server', args: [], extensions: languageMap(['.kt', '.kts'], 'kotlin'), requirement: 'Kotlin Language Server', install: 'Install kotlin-language-server' },
  { id: 'lua-ls', title: 'Lua', command: 'lua-language-server', args: [], extensions: languageMap(['.lua'], 'lua'), requirement: 'Lua Language Server', install: 'Install lua-language-server', termuxPackages: ['lua-language-server'] },
  { id: 'nixd', title: 'Nix', command: 'nixd', args: [], extensions: languageMap(['.nix'], 'nix'), requirement: 'nixd executable', install: 'Install nixd using your Nix package manager' },
  { id: 'ocaml-lsp', title: 'OCaml', command: 'ocamllsp', args: [], extensions: languageMap(['.ml', '.mli'], 'ocaml'), requirement: 'ocamllsp executable', install: 'Install ocaml-lsp-server with opam' },
  { id: 'oxlint', title: 'Oxlint', command: 'oxlint', args: ['--lsp'], extensions: languageMap(['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.mts', '.cts', '.vue', '.astro', '.svelte'], 'typescript'), requirement: 'Oxlint language-server binary / project integration', install: 'Install Oxlint and its language-server integration in the project', localDependency: true, supplemental: true },
  { id: 'php-intelephense', title: 'PHP Intelephense', command: 'intelephense', args: ['--stdio'], extensions: languageMap(['.php'], 'php'), requirement: 'Intelephense executable', install: 'Install the Intelephense language server' },
  { id: 'prisma', title: 'Prisma', command: 'prisma', args: ['language-server'], extensions: languageMap(['.prisma'], 'prisma'), requirement: 'Prisma CLI dependency', install: 'npm install --save-dev prisma', localDependency: true, projectMarkers: ['prisma/schema.prisma'] },
  { id: 'pyright', title: 'Python (Pyright)', command: 'pyright-langserver', args: ['--stdio'], extensions: languageMap(['.py', '.pyi'], 'python'), requirement: 'Pyright executable or project dependency', install: 'npm install --save-dev pyright (or install pyright in your Python environment)', localDependency: true },
  { id: 'razor', title: 'Razor', command: 'roslyn-language-server', args: ['--stdio', '--autoLoadProjects'], extensions: languageMap(['.razor', '.cshtml'], 'razor'), requirement: '.NET 10 runtime and the Roslyn language-server .NET tool', install: 'dotnet tool install --global roslyn-language-server --prerelease' },
  { id: 'ruby-lsp', title: 'Ruby LSP', command: 'ruby-lsp', args: [], extensions: languageMap(['.rb', '.rake', '.gemspec', '.ru'], 'ruby'), requirement: 'Ruby and RubyGems with ruby-lsp', install: 'gem install ruby-lsp' },
  { id: 'rust', title: 'Rust', command: 'rust-analyzer', args: [], extensions: languageMap(['.rs'], 'rust'), requirement: 'rust-analyzer executable and Rust toolchain', install: 'rustup component add rust-analyzer', termuxPackages: ['rust', 'rust-analyzer'] },
  { id: 'sourcekit-lsp', title: 'Swift', command: 'sourcekit-lsp', args: [], extensions: { '.swift': 'swift', '.objc': 'objective-c', '.objcpp': 'objective-cpp' }, requirement: 'Swift toolchain (Xcode on macOS)', install: 'Install the Swift toolchain; macOS users need Xcode command-line tools', termuxPackages: ['swift'] },
  { id: 'svelte', title: 'Svelte', command: 'svelteserver', args: ['--stdio'], extensions: languageMap(['.svelte'], 'svelte'), requirement: 'Svelte language server project dependency', install: 'npm install --save-dev svelte-language-server', localDependency: true, projectMarkers: ['svelte.config.js', 'svelte.config.ts'] },
  { id: 'terraform', title: 'Terraform', command: 'terraform-ls', args: ['serve'], extensions: languageMap(['.tf', '.tfvars'], 'terraform'), requirement: 'terraform-ls executable', install: 'Install HashiCorp terraform-ls' },
  { id: 'tinymist', title: 'Tinymist', command: 'tinymist', args: ['lsp'], extensions: languageMap(['.typ', '.typc'], 'typst'), requirement: 'Tinymist executable', install: 'Install Tinymist for your platform', termuxPackages: ['tinymist'] },
  { id: 'typescript', title: 'TypeScript / JavaScript', command: 'typescript-language-server', args: ['--stdio'], extensions: languageMap(['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.mts', '.cts'], 'typescript'), requirement: 'TypeScript Language Server and TypeScript project dependency', install: 'npm install --save-dev typescript typescript-language-server', localDependency: true },
  { id: 'vue', title: 'Vue', command: 'vue-language-server', args: ['--stdio'], extensions: languageMap(['.vue'], 'vue'), requirement: 'Vue language server project dependency', install: 'npm install --save-dev @vue/language-server', localDependency: true, projectMarkers: ['vue.config.js', 'vue.config.ts', 'src/App.vue'], projectDependencies: ['vue'] },
  { id: 'yaml-ls', title: 'YAML', command: 'yaml-language-server', args: ['--stdio'], extensions: languageMap(['.yaml', '.yml'], 'yaml'), requirement: 'Red Hat YAML language server', install: 'npm install --global yaml-language-server' },
  { id: 'zls', title: 'Zig', command: 'zls', args: [], extensions: languageMap(['.zig', '.zon'], 'zig'), requirement: 'ZLS matching the installed Zig version', install: 'Install ZLS for your Zig toolchain', termuxPackages: ['zls'] },
]

export const LSP_CATALOG: readonly LspCatalogEntry[] = Object.freeze(entries.map(entry => Object.freeze(entry)))

function executableExtensions(): string[] {
  if (process.platform !== 'win32') return ['']
  return (process.env.PATHEXT || '.EXE;.CMD;.BAT').split(';')
}

async function executableFile(candidate: string): Promise<boolean> {
  try {
    await fs.access(candidate, process.platform === 'win32' ? 0 : 1)
    const stat = await fs.stat(candidate)
    return stat.isFile()
  } catch { return false }
}

export async function resolveLspExecutable(command: string, workspaceRoot: string, localDependency = false, allowProjectLocal = true): Promise<string | undefined> {
  const hasPath = path.isAbsolute(command) || command.includes('/') || command.includes('\\')
  const candidates: string[] = []
  if (hasPath) candidates.push(path.resolve(workspaceRoot, command))
  if (localDependency && allowProjectLocal) {
    for (const suffix of executableExtensions()) {
      candidates.push(path.join(workspaceRoot, 'node_modules', '.bin', `${command}${suffix}`))
    }
  }
  if (!hasPath) {
    for (const directory of (process.env.PATH || '').split(path.delimiter).filter(Boolean)) {
      for (const suffix of executableExtensions()) candidates.push(path.join(directory, `${command}${suffix}`))
    }
  }
  for (const candidate of candidates) if (await executableFile(candidate)) return path.resolve(candidate)
  return undefined
}

async function hasProjectMarker(workspaceRoot: string, markers: string[] = [], dependencies: string[] = []): Promise<boolean> {
  for (const marker of markers) {
    try {
      const stat = await fs.stat(path.join(workspaceRoot, marker))
      if (stat.isFile() || stat.isDirectory()) return true
    } catch {}
  }
  if (dependencies.length) {
    try {
      const raw = JSON.parse(await fs.readFile(path.join(workspaceRoot, 'package.json'), 'utf8')) as Record<string, unknown>
      const dependenciesByType = [raw.dependencies, raw.devDependencies, raw.optionalDependencies]
      if (dependenciesByType.some(group => group && typeof group === 'object' && dependencies.some(name => Object.prototype.hasOwnProperty.call(group, name)))) return true
    } catch {}
  }
  return markers.length === 0 && dependencies.length === 0
}

/** Detect Termux from its documented environment rather than inferring it from Linux/Android alone. */
export function isTermuxEnvironment(env: Record<string, string | undefined> = process.env): boolean {
  const prefix = env.PREFIX || ''
  return Boolean(
    env.TERMUX_VERSION ||
    env.TERMUX_APP__PACKAGE_NAME ||
    /\/com\.termux\/files\/usr(?:\/|$)/i.test(prefix),
  )
}

function termuxInstallInstruction(entry: LspCatalogEntry): string | undefined {
  if (entry.termuxPackages?.length) return `pkg install ${entry.termuxPackages.join(' ')}`
  if (entry.install.startsWith('npm ')) return `pkg install nodejs-lts npm && ${entry.install}`
  if (entry.install.startsWith('gem ')) return `pkg install ruby && ${entry.install}`
  if (entry.install.startsWith('go install ')) return `pkg install golang && ${entry.install}`
  return undefined
}

export async function inspectLspCatalog(workspaceRoot: string, options: { allowProjectLocal?: boolean } = {}): Promise<LspCatalogStatus[]> {
  const allowProjectLocal = options.allowProjectLocal ?? true
  return Promise.all(LSP_CATALOG.map(async entry => {
    const [executable, projectMatches] = await Promise.all([
      resolveLspExecutable(entry.command, workspaceRoot, entry.localDependency, allowProjectLocal),
      hasProjectMarker(workspaceRoot, entry.projectMarkers, entry.projectDependencies),
    ])
    const platformSupported = !entry.platforms || entry.platforms.includes(process.platform)
    const available = Boolean(executable && platformSupported)
    const eligible = Boolean(platformSupported && projectMatches)
    return {
      id: entry.id,
      title: entry.title,
      extensions: Object.keys(entry.extensions),
      command: entry.command,
      available,
      eligible,
      ...(executable && available ? { executable } : {}),
      requirement: entry.requirement,
      install: entry.install,
      ...(!platformSupported ? { reason: `not supported on ${process.platform}` } : !projectMatches ? { reason: 'project marker not detected' } : !executable ? { reason: 'server executable not found' } : {}),
      enabled: false,
      ...(entry.supplemental ? { supplemental: true } : {}),
      ...(termuxInstallInstruction(entry) ? { termuxInstall: termuxInstallInstruction(entry)! } : {}),
    }
  }))
}

export async function getBuiltinLspDefinitions(workspaceRoot: string, excludedIds: ReadonlySet<string> = new Set(), allowProjectLocal = false): Promise<LspServerDefinition[]> {
  const status = await inspectLspCatalog(workspaceRoot, { allowProjectLocal })
  const available = new Map(status.filter(item => item.available && item.eligible).map(item => [item.id, item]))
  const selected: LspServerDefinition[] = []
  const claimed = new Set<string>()
  // Explicitly supplemental lint servers do not take ownership from a language server.
  for (const entry of LSP_CATALOG) {
    const found = available.get(entry.id)
    if (!found || entry.supplemental || excludedIds.has(entry.id)) continue
    const owned = Object.keys(entry.extensions).filter(extension => !claimed.has(extension))
    if (owned.length === 0) continue
    const extensions = Object.fromEntries(owned.map(extension => [extension, entry.extensions[extension]!]))
    selected.push({ id: entry.id, command: found.executable!, args: [...entry.args], cwd: workspaceRoot, extensions })
    for (const extension of owned) claimed.add(extension)
  }
  return selected
}

export function getLspCatalogEntry(id: string): LspCatalogEntry | undefined {
  return LSP_CATALOG.find(entry => entry.id === id)
}
