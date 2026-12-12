# bbj-intellij: the BBj plugin for IntelliJ IDEA

BBj language support for IntelliJ IDEA 2025.3 and later: syntax highlighting, completion, diagnostics, formatting and navigation through the BBj language server (the Langium server built in `../bbj-vscode`, run through [LSP4IJ](https://github.com/redhat-developer/lsp4ij)), Run As BBj/BUI/DWC Program, Enterprise Manager actions, and a debugger.

User documentation: https://bbx-kitchen.github.io/bbj-language-server/docs/intellij/

## Build and run

Needs JDK 21. The plugin bundles the language server from `../bbj-vscode`: build that first (`cd ../bbj-vscode && npm ci && npm run build`, needs Node.js).

```sh
./gradlew buildPlugin     # plugin zip in build/distributions/
./gradlew test            # unit tests
./gradlew runIde          # a sandbox IntelliJ with the plugin
./gradlew verifyPlugin    # compatibility check against the supported IDE versions
```

To install a build by hand: Settings > Plugins > gear > Install Plugin from Disk..., pick the zip (do not unpack it). LSP4IJ 0.30.1 or later must be installed first.

## Where things are

`src/main/java/com/basis/bbj/intellij/`:

| Package | What it does |
|---|---|
| (top level) | file type, language, highlighting, settings (BBj home) |
| `lsp` | starts the BBj language server through LSP4IJ |
| `actions` | Run As BBj/BUI/DWC Program, Enterprise Manager, other editor actions |
| `debug` | the debugger (below) |
| `ui` | tool windows, status, the language server service and restart |
| `compile`, `tokenized`, `denum` | compile, tokenized files, denumbering |
| `config`, `interop`, `refresh`, `composer`, `commenter`, `lexer`, `concurrency` | config.bbx support, Java interop, refresh, helpers |

The plugin is declared in `src/main/resources/META-INF/plugin.xml`.

## The debugger (`debug` package)

The plugin does not contain a debugger engine. BBjServices does: from trunk r172084 on, BBj has a Debug Adapter Protocol (DAP) server, switched on with `com.basis.debugServer.addr=127.0.0.1:4711:true` (host:port:enabled, like the language server) in `cfg/BBj.properties` and loaded from `<BBj home>/.lib/bbjdap`. The plugin is a DAP client. It uses LSP4IJ's DAP support for the debugger UI (breakpoints, stepping, variables, watches).

What a debug launch does:

1. **Debug As BBj Program** (`BbjDebugAction`) or a **BBj Debug** run configuration (`BbjDebugConfigurationType`, `BbjDebugRunConfiguration`, its options and settings editor) holds the launch: program, arguments, working directory, config.bbx, console, client (BBj, BUI or DWC) and App URL. Debug As BBj Program reuses the file's configuration or makes a temporary one; `BbjDebugRunConfigurationProducer` gives IntelliJ's own "Debug 'file.bbj'". `BbjDebugLaunch` turns the configuration into the arguments of the DAP `launch` request; the server checks them and applies its defaults.
2. `BbjDapEndpoint` reads the address of the DAP server from `BBj.properties` and the launch secret from `<BBj home>/cfg/dap-server.secret` (BBjServices writes a new one at every start).
3. `BbjDebugAdapterDescriptor` (created by `BbjDebugAdapterDescriptorFactory`) starts no process: it checks that the server is there (clear message if it is off or unreachable), then LSP4IJ connects to its socket and sends `launch` with the arguments and the secret. It refuses LSP4IJ versions older than `MIN_LSP4IJ_VERSION`.
4. `BbjDapClient`: for BUI and DWC the browser starts the program, so once the server waits, it opens the app URL with a one-time `?bbjdebug=<token>`; BBjServices attaches that browser session to the debug session.

The program then runs in BBjServices as Run As BBj Program would run it (in a SysConsole window for a plain program), and the IDE stops at breakpoints.

The VS Code extension has the same debugger in `../bbj-vscode/src/debug/`; both send the same launch arguments to the same server. There is no IntelliJ debugging page on the docs site yet (the VS Code one is `documentation/docs/vscode/debugging.md`).
