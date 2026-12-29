---
sidebar_position: 8
title: Debugging
---

# Debugging BBj Programs

The BBj plugin debugs BBj programs in IntelliJ IDEA: breakpoints, stepping, the frames, variables,
watches and expressions. It talks to the same debug server inside BBjServices as the VS Code
extension, so what a program does under the debugger, how values are evaluated and what is not
supported yet are described in the [VS Code debugging guide](../vscode/debugging) and hold here too.

## Requirements

- IntelliJ IDEA 2025.3 or later, with LSP4IJ 0.30.1 or later (0.31.2 or later recommended: it fixes IDE freezes when breakpoints are added) and the BBj plugin 0.19.3 or later (preview channel: add the repository https://plugins.jetbrains.com/plugins/preview/list in **Settings > Plugins > Manage Plugin Repositories**).
- BBj 27.00 or later, installed with the installer feature **BBj Language/Debug Servers** (it puts the debug server in `<BBj home>/.lib/bbjds`). The feature is under **Development Environment** and is not ticked by default: tick it.
- BBj home set in **Settings > Languages & Frameworks > BBj**.
- BBjServices running on the same machine, as your user, with the debug server switched on: `com.basis.debugServer.addr=127.0.0.1\:4711\:true` in `<BBj home>/cfg/BBj.properties` (`host:port:enabled`, like the language server's; the installer writes it). The plugin reads the address from that file, so there is no port to set in IntelliJ. At each start BBjServices writes a new secret to `<BBj home>/cfg/dap-server.secret`, readable only by that user, and starts programs only for a debugger that sends it. The plugin reads the file at every launch.

## Your programs need no changes

As in VS Code, the debugger runs a program the way **Run As BBj Program** runs it: in a SysConsole window, with BBj's own `config.bbx` (or the config path from the BBj settings). The working directory is the same as for **Run As BBj Program**: the project directory when the program is inside the project, else the program's own directory. Nothing is added to the source.

## Start debugging

1. Open the `.bbj` file.
2. Click in the gutter left of a line to set a breakpoint (a red dot).
3. Right-click in the editor and choose **Debug As BBj Program**, right after the Run As actions. It has no default shortcut (the obvious keys are taken by IntelliJ's own actions); assign one in Settings > Keymap if you want. In the Project view it is in the **BBj Run** submenu. IntelliJ's own **Debug 'orders.bbj'** in the same menu does the same.

The program starts and stops at the breakpoint. The Debug tool window shows the frames and, in **Threads & Variables**, the variables. Program output and the debugger's messages are in its **Console** tab.

![orders.bbj stopped at the breakpoint on line 29, with the frame and the variables in the Debug tool window](images/intellij-stopped-at-breakpoint.png)

The first time, this makes a temporary configuration named after the file. To keep it, choose "Save Configuration" for it in the run configuration list of the toolbar, or add a configuration of type **BBj Debug** yourself (see below). A **BBj Debug** configuration can only be debugged: Run is disabled for it, because the server does not run programs without the debugger yet.

### Moving through the program

The Debug tool window's toolbar, or IntelliJ's usual keys (macOS keymap / Windows and Linux keymap):

| Action | macOS | Windows, Linux |
|---|---|---|
| Resume to the next breakpoint, or to the end | ⌥⌘R | F9 |
| Step Over: run the line, stop at the next one | F8 | F8 |
| Step Into the `CALL`ed program or the function | F7 | F7 |
| Step Out: run to the line after the `CALL` | ⇧F8 | Shift+F8 |
| Stop: end the program | ⌘F2 | Ctrl+F2 |

**Pause** (the || button in the Debug toolbar, or Run > Debugging Actions > Pause Program) stops a running program where it is, for example in an endless loop.

### Which file Step Into opens

The debugger shows the file BBj actually loaded: the one a `CALL`, `RUN` or `USE` finds through the working directory and the `PREFIX` of the config file. A program found only in the `PREFIX` opens in the editor even when it is outside your project.

If your project's built copies (tokenized, or protected with SAVEP) are in the `PREFIX` ahead of its source folders, BBj runs the built copy: Step Into enters it, and breakpoints in the source file never stop, although the editor shows them as set. To debug the source, put the source folders first in the `PREFIX`, or debug with a config file whose `PREFIX` leaves the built copies out (the **config.bbx** field of the BBj Debug configuration).

A tokenized program has no source file: Step Into shows BBj's listing of it, made with `bbjlst`, as a read-only page, and you step through its lines there. The source of a protected program is never shown.

## Looking at values

- **Threads & Variables.** The variables of the selected frame. Arrays, templates and objects open to show their elements and fields. Values that changed since the last stop are shown in blue.
- **Evaluate expression or add a watch** (the field above the variables). Type a BBj expression: Enter evaluates it once, ⇧⌘Enter (Shift+Ctrl+Enter) keeps it as a watch, evaluated again at every stop.

Expressions are evaluated as `EVAL()` would evaluate them, with the same rules as in VS Code ([Looking at values](../vscode/debugging#looking-at-values)): methods and functions really run, only expressions, only in the top frame.

## The BBj Debug configuration

Run > Edit Configurations… > **+** > **BBj Debug**. The dialog's **Debug** button starts the selected configuration.

![The BBj Debug configuration in Run/Debug Configurations](images/intellij-bbj-debug-configuration.png)

| Field | Meaning | Empty means |
|---|---|---|
| Program | The `.bbj` file. | required |
| Program arguments | Read by the program as `ARGV(1)`, `ARGV(2)`, ... Separated by spaces; quote an argument that contains spaces: `1001 "two words"`. | none |
| Working directory | `bbj -WD`: where relative names in `OPEN`, `CALL`, `RUN` are looked up. | as Run As BBj Program: the project directory if the program is inside the project, else the program's directory |
| config.bbx | `bbj -c`. | the config path from the BBj settings, else BBj's own |
| Stop at the first statement | Stop before the first line runs. | off |
| Console | **SysConsole window** (as a plain `bbj` run; `INPUT` and GUI work) or **IDE Debug console** (no window; output in the Console tab; a GUI program fails with `ERROR=14`, an `INPUT` waits forever). | SysConsole window |
| Client | **BBj** (SysConsole or GUI, started by BBjServices), **DWC** or **BUI** (browser). | BBj |
| App URL (DWC/BUI) | The app's URL, for example `http://localhost:8888/webapp/myapp` (DWC) or `http://localhost:8888/apps/myapp` (BUI). For a host other than this machine, IntelliJ asks before it sends the one-time debug token there. | required for DWC and BUI |

## DWC and BUI programs

A DWC or BUI program is started by the browser, not by IntelliJ. The app must be registered in Enterprise Manager with DWC or BUI enabled (the plugin's Run As DWC Program and Run As BUI Program do that). Make a **BBj Debug** configuration with Client **DWC** or **BUI**, the App URL, and the app's program as Program, so IntelliJ shows its source.

When you start it, IntelliJ sets the breakpoints and then opens the app in your browser with a one-time debug token (`?bbjdebug=…`). That one browser session runs with the debugger. With "Stop at the first statement" the browser page stays empty until you Resume. Ending the program in the browser (for example a Goodbye button that runs `RELEASE`) ends the debug session. If the launch is refused, no browser opens. Everything else, including character programs in DWC, closing the tab and ON_BROWSER_CLOSE handlers, works as described for VS Code ([DWC and BUI programs](../vscode/debugging#dwc-and-bui-programs)).

## When it does not start

IntelliJ says why, and no program runs. The plugin checks these before it connects; IntelliJ shows its message in a red "Error running 'BBj Debug …'" balloon over the Debug tool window:

| Message (start) | What to do |
|---|---|
| BBj home is not set (Settings > Languages & Frameworks > BBj). | Set BBj home. |
| BBj home does not exist: … | Correct BBj home. |
| BBjServices has no DAP server switched on. Set com.basis.debugServer.addr=127.0.0.1:4711:true in … | Do that, and restart BBjServices. |
| The BBj DAP server is not installed: …/.lib/bbjds is missing. Install BBj 27.00 or later with the installer feature BBj Language/Debug Servers … | Run the BBj installer again with **BBj Language/Debug Servers** ticked, and restart BBjServices. |
| The BBj DAP server is not reachable at 127.0.0.1:4711. Is BBjServices running …? | Start BBjServices, or correct the address. |
| …/cfg/dap-server.secret does not exist. BBjServices writes it when it starts its DAP server; … | BBjServices has not started its debug server, or BBj home points to another installation. |
| Cannot read …/cfg/dap-server.secret: BBjServices runs as another user. … | Only that user may debug through it. |

If the server itself refuses the launch, its message is shown in red in the Console tab, for example "launch: not authorized. A launch must carry the BBj DAP server's "secret" …" when BBjServices was restarted while the launch was being prepared; start again.

## Not yet supported

As in VS Code ([Not yet supported](../vscode/debugging#not-yet-supported)), and in IntelliJ also:

- Run without debugging for a **BBj Debug** configuration (use Run As BBj Program).
- Registering a DWC or BUI app from the debug configuration: it must already exist in Enterprise Manager.
