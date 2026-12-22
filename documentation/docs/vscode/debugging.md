---
sidebar_position: 8
title: Debugging
---

# Debugging BBj Programs

The BBj extension debugs BBj programs in VS Code: breakpoints, stepping, the call stack, variables,
watch expressions, hover and the Debug Console. It talks to the debug server inside BBjServices.

## Your programs need no changes

The debugger runs a program the way **Run As BBj Program** runs it: in a SysConsole window, with the
same working directory (the workspace folder that contains the program, else the program's
directory) and the same `config.bbx` (the config file the extension resolved: the `bbj.configPath`
setting, else the one in `bbj.home`). A program that has worked for years runs the same under the
debugger. GUI programs, `INPUT`, `PRINT` and `CALL` all work as they always have. Nothing is added to
the source, and no `launch.json` is needed.

## Requirements

- BBj 27.00 or later, installed with the installer feature **BBj Language/Debug Servers** (it puts
  the debug server in `<BBj home>/.lib/bbjds`). The feature is under **Development Environment** and
  is not ticked by default: tick it.
- The debug server switched on in `<BBj home>/cfg/BBj.properties`:

  ```properties
  com.basis.debugServer.addr=127.0.0.1\:4711\:true
  ```

  then restart BBjServices. The value is `host:port:enabled`, the same form as the language
  server's `com.basis.languageServer.addr`; `false` switches the debug server off. The host must be
  a localhost address. A value without the flag (`127.0.0.1\:4711`) also means on.
- BBjServices running on this machine, as your user. At each start the debug server writes a new
  secret to `<BBj home>/cfg/dap-server.secret`, readable only by that user, and starts programs only
  for a debugger that sends it. Other users of the machine cannot start programs through it.
- The `bbj.home` setting, as for Run As BBj Program.

## Start debugging

1. Open the `.bbj` file.
2. Click in the margin left of a line number to set a breakpoint (a red dot).
3. Right-click in the editor (or on the file in the Explorer) and choose **Debug As BBj Program**,
   or press **F5**. The command is also in the editor title bar's run menu. It has no default key.

F5 without a `launch.json` debugs the `.bbj` file open in the editor (not a `.bbjt` file). The
program starts in a SysConsole window and stops at the breakpoint. The line is highlighted in the
editor, and VS Code shows the call stack and the variables.

### Moving through the program

| Key | Action |
|---|---|
| F5 | Continue to the next breakpoint, or to the end |
| F10 | Step over: run the line, stop at the next one |
| F11 | Step into the `CALL`ed program or the function |
| ⇧F11 | Step out: run to the line after the `CALL` |
| F6 | Pause a running program |
| ⇧F5 | Stop: end the program |

Pause stops at the next statement. A program that waits in one statement (an `INPUT`, a long
`CALL`) stops when that statement ends.

### Which file Step Into opens

The debugger shows the file BBj actually loaded: the one a `CALL`, `RUN` or `USE` finds through the working directory and the `PREFIX` of the config file. A program found only in the `PREFIX` opens in the editor even when it is outside your workspace.

If your project's built copies (tokenized, or protected with SAVEP) are in the `PREFIX` ahead of its source folders, BBj runs the built copy: Step Into enters it, and breakpoints in the source file never stop, although the editor shows them as set. To debug the source, put the source folders first in the `PREFIX`, or debug with a config file whose `PREFIX` leaves the built copies out (`config` in `launch.json`).

A tokenized program has no source file: Step Into shows BBj's listing of it, made with `bbjlst`, as a read-only page, and you step through its lines there. The source of a protected program is never shown.

## Looking at values

- **Variables view.** The variables of the selected stack frame. Arrays open to show their elements.
  An object of a BBj class (`class ... classend`) shows its class name and opens to show its fields,
  private ones included. Java objects show their class and fields.
- **Hover.** Rest the mouse on a variable name while the program is paused. Over `qty` in `qty[i]`
  the hover shows the element `qty[i]`; over `total` in `order!.total` it shows `order!.total`.
  Hover shows variables, fields and array elements only. It never calls a method or a function, so
  hovering cannot change the program; for a call, use Watch or the Debug Console.
- **Watch.** Add any BBj expression in the Watch view: `qty[i]*price[i]`, `len(name$)`,
  `items!.size()`. It is evaluated again at every stop.
- **Debug Console.** Type an expression and press Enter.

Expressions are evaluated as `EVAL()` would evaluate them, in the program, while it is paused:

- A watch or console expression can call methods and functions, and their effects are real:
  `v!.add("x")` adds the element.
- An error in the expression (`qty[9]` on a `DIM qty[3]`) is shown as the value.
- Only expressions, not statements: `x+1` works, `x=1` and `print x` do not.
- Only in the top stack frame (the line where the program stopped).

## Where the output goes: `console`

| `"console"` | Program runs in | `PRINT` output | `INPUT`, GUI |
|---|---|---|---|
| `"window"` (default) | a SysConsole window, as `bbj program.bbj` | the SysConsole window | work |
| `"io"` | no window | the VS Code Debug Console | do not work |

With `"io"` a GUI program fails with `ERROR=14` and an `INPUT` waits forever, because there is no
window to read from.

## launch.json

Without a `launch.json`, F5 debugs the open file. To set arguments, a fixed program, a working
directory or a config, add a configuration: Run and Debug view → "create a launch.json file", or in
an open `launch.json` the **Add Configuration…** button, then pick one of the "BBj:" templates.

```jsonc
{
  "version": "0.2.0",
  "configurations": [
    {
      "type": "bbj",
      "request": "launch",
      "name": "Debug orders.bbj",
      "program": "${workspaceFolder}/orders.bbj",
      "args": ["1001", "two words"],
      "cwd": "${workspaceFolder}"
    }
  ]
}
```

| Option | Meaning | Default |
|---|---|---|
| `program` | The `.bbj` file. `${file}` is the file open in the editor. | required, except with `client` |
| `args` | Arguments, read by the program as `ARGV(1)`, `ARGV(2)`, ... (`ARGV(0)` is the bbj executable). Strings only: `"3"`, not `3`. | none |
| `cwd` | Working directory (`bbj -WD`), where relative names in `OPEN`, `CALL`, `RUN` are looked up. | as Run As BBj Program: the workspace folder of the program, else its directory |
| `config` | `config.bbx` to run with (`bbj -c`). | as Run As BBj Program: `bbj.configPath`, else the one in `bbj.home` |
| `classpath` | Name of a classpath defined in Enterprise Manager (`bbj -CP`). `""` runs without one. | as Run As BBj Program: the `bbj.classpath` setting |
| `stopOnEntry` | Stop at the first statement. | `false` |
| `console` | `"window"` or `"io"`, see above. | `"window"` |
| `client` | `"dwc"` or `"bui"`: debug a web app, see below. | none (a program on this machine) |
| `url` | With `client`: the app's URL from Enterprise Manager. | none |
| `bbjHome` | BBj installation of the BBjServices that runs the debug server. | the `bbj.home` setting |
| `port` | Port of the debug server (127.0.0.1). Normally left out. | read from `com.basis.debugServer.addr` in `<bbjHome>/cfg/BBj.properties` |

## DWC and BUI programs

A DWC or BUI program is started by the browser, not by VS Code. The app must be registered in
Enterprise Manager with DWC or BUI enabled (**Run As DWC Program** and **Run As BUI Program** do
that). DWC runs GUI and character (CUI) programs; BUI runs GUI programs. Add a configuration
("Add Configuration…" → "BBj: Debug a DWC app" or "BBj: Debug a BUI app"):

```jsonc
{
  "type": "bbj",
  "request": "launch",
  "name": "Debug DWC app myapp",
  "client": "dwc",                                  // or "bui"
  "url": "http://localhost:8888/webapp/myapp",      // BUI: http://localhost:8888/apps/myapp
  "program": "${workspaceFolder}/myapp.bbj"         // the app's program, so VS Code shows its source
}
```

F5 opens the app in the browser with a one-time debug token (`?bbjdebug=…`). That one browser
session runs with the debugger. Stop ends the program in the browser; closing the browser tab ends
the program and the debug session. Opening the app again without the token runs it normally. A
`url` on another host than this machine asks before the debug token is sent there.

For a character program in DWC, `PRINT` and `INPUT` happen in the browser's terminal.

## When the program ends

- At `RELEASE` the session ends.
- At `END` the debugger stops with "Program ended (back at the console)", so you can still look at
  the variables. Continue or ⇧F5 ends the session.
- An error the program does not trap stops on the failing line, with the BBj error text. Continue
  ends the session.

## Troubleshooting

Before it connects, the debugger checks the settings and the debug server. Each failure is shown as
a message, most of them starting with "BBj debugger:".

| Message | What to do |
|---|---|
| `bbj.home settings cannot be found - you must add this to the configuration` | Set `bbj.home` ("Open Settings"), as for Run As BBj Program. |
| `BBj home does not exist: …` | Fix `bbj.home`, or `bbjHome` in `launch.json`. |
| `No config file could be resolved for this run. …` | Set `bbj.configPath`, or a `bbj.home` that has a config file. |
| `BBjServices has no DAP server switched on. Set com.basis.debugServer.addr=127.0.0.1:4711:true in … and restart BBjServices. Debugging needs BBj 27.00 or later with the installer feature BBj Language/Debug Servers.` | See [Requirements](#requirements). |
| `com.basis.debugServer.addr is "…": …` | The value must be a loopback `host:port:enabled`, for example `127.0.0.1\:4711\:true`; with `false` the debug server is switched off. |
| `The BBj DAP server is not installed: <BBj home>/.lib/bbjds is missing. …` | Run the BBj installer again, select **BBj Language/Debug Servers**, and restart BBjServices. |
| `The BBj DAP server is not reachable at 127.0.0.1:4711. Is BBjServices running (with com.basis.debugServer.addr set)?` | Start or restart BBjServices; look for errors in `<BBj home>/log/dap-server.log`. |
| `…dap-server.secret does not exist. …` | BBjServices has not started its debug server, or `bbj.home` is not the BBj home of the running BBjServices. |
| `Cannot read …dap-server.secret: BBjServices runs as another user. …` | Run BBjServices as your own user. |
| `a "dwc" launch needs "url", …` | Add the app's URL from Enterprise Manager. |
| `open the .bbj file you want to debug and press F5 again, or add a "BBj:" configuration to launch.json.` | F5 without `launch.json` needs an open `.bbj` file. |

**F5 does nothing on a file you debugged before.** VS Code remembers, per workspace, the debugger
picked for F5. If that was another BBj debugger extension (for example an earlier preview), uninstall
that extension, then start with **Debug As BBj Program** or add a `launch.json` configuration of
type `bbj`; both bypass the remembered choice.

## Not yet supported

- Values in the stack frames below the top one.
- BBj API and GUI objects (`BBjAPI()`, windows, controls) show their class name but no fields.
- Java collections show their Java internals, not their entries.
- Conditional breakpoints, logpoints, changing a variable from the Variables view.
- WebUI apps: debug the program as a plain GUI program instead.
