# The BBj debugger in VS Code

This folder is the editor side of the BBj debugger. The debugger engine is not here: BBjServices has it. From trunk r172084 on, BBj has a Debug Adapter Protocol (DAP) server inside BBjServices, switched on with `com.basis.debugServer.addr=127.0.0.1:4711:true` (host:port:enabled, like the language server) in `<BBj home>/cfg/BBj.properties` and loaded from `<BBj home>/.lib/bbjdap`. VS Code talks DAP to that socket directly: the extension starts no adapter process.

User guide: `documentation/docs/vscode/debugging.md` (https://bbx-kitchen.github.io/bbj-language-server/docs/vscode/debugging).

## Files

| File | What it does |
|---|---|
| `debug-registration.ts` | Registers debug type `bbj` (`registerDebugger`, called from `../extension.ts`), the **Debug As BBj Program** command (`bbj.debugProgram`), F5 without a `launch.json` (debugs the open file), and the adapter descriptor that points VS Code at the server's socket. |
| `launch.ts` | Prepares a launch, with no `vscode` import so it is unit-tested directly: BBj home, working directory and config file as Run As BBj Program uses them; the server's port from `BBj.properties`; the launch secret from `<BBj home>/cfg/dap-server.secret` (BBjServices writes a new one at every start); a reachability check with a clear message when the server is off; for BUI and DWC, the browser URL with the one-time `?bbjdebug=<token>`. |
| `hover-expression.ts` | Which text a debug hover evaluates: `qty[i]` rather than `qty`, `line.item$` rather than `item$`; nothing in strings or REM comments. |

The launch configurations, their templates ("BBj: Debug the open file", "BBj: Debug a DWC app", ...) and the hover help for their options are in `../../package.json` (`contributes.debuggers`).

Tests: `../../test/debug-*.test.ts` (`npm test`).

## Same as IntelliJ

The IntelliJ plugin has the same debugger in `bbj-intellij/src/main/java/com/basis/bbj/intellij/debug/`. Both send the same `launch` arguments to the same server and show the same messages; `launch.ts` names the IntelliJ classes it matches (`BbjDapEndpoint`, `BbjDebugAdapterDescriptor`, `BbjDebugLaunch`). A change to the launch rules belongs in both.
