# BBj Language Support for BBj

This extension adds support for the BBj language. It allows you to locate your local BBj installation for resolution of Classpath and PREFIX, running your code from the editor, and to host the Java-part of the language server.

## Documentation

📖 **[Full Documentation](https://BBx-Kitchen.github.io/bbj-language-server/)** | [Getting Started](https://bbx-kitchen.github.io/bbj-language-server/docs/vscode/getting-started) | [Features](https://bbx-kitchen.github.io/bbj-language-server/docs/vscode/features) | [Configuration](https://bbx-kitchen.github.io/bbj-language-server/docs/vscode/configuration) | [Commands](https://bbx-kitchen.github.io/bbj-language-server/docs/vscode/commands) | [Debugging](https://bbx-kitchen.github.io/bbj-language-server/docs/vscode/debugging)

## Features

* Syntax Highlight for bbj files and config.bbx
* Code Completion using a Language Server for BBj based on https://langium.org/
* Code Formatting through the BBj language server (needs BBjServices from BBj 26.03 or later)
* A short command to show the config.bbx ^ BBj.properties
* Run bbj code from the editor directly
* A short command to launch BBj's enterprise manager

## Debugging

Right-click a `.bbj` file and choose **Debug As BBj Program**, or press F5: the program runs as
Run As BBj Program runs it, with breakpoints, stepping, variables, watch and hover. DWC and BUI apps
are debugged through a `launch.json` configuration. It needs BBj 27.00 or later, installed with the
installer feature **BBj Language/Debug Servers** (under Development Environment, not ticked by default),
and `com.basis.debugServer.addr=127.0.0.1\:4711\:true` in `cfg/BBj.properties`, then a BBjServices restart. See [Debugging](https://bbx-kitchen.github.io/bbj-language-server/docs/vscode/debugging).

## Installation Requirements

* BBj 25.00 and up
* BBjServices has to run locally (for now)
* Debugging: BBj 27.00 or later with the installer feature BBj Language/Debug Servers, and `com.basis.debugServer.addr` set in `cfg/BBj.properties`


### Important Information: Upgrading this extension from Pre-25 versions

If you were using the Pre-25 version of the extension (0.x.x version numbers), make sure to completely uninstall them, and clean up your BBj install:

1. Remove the extension from VSCode completely before continuing with the Setup
2. Go to BBj Enterprise Manager, and remove the "vscode" Classpath, and the "vscode" Autorun Job

Failing to do so may result in unpredictable failure.

## Setup

1. BBj 25.00 introduces a new Server, the BBj Language Service. Go to Enterprise Manager and enable it
2. Install the extension using the Extensions functionality in VSCode
3. Configure the BBj directory by opening the settings, then search for "BBj" and edit the "Bbj: Home" variable in your settings.json

![Enable BBj Language Service](https://raw.githubusercontent.com/BBx-Kitchen/bbj-language-server/main/bbj-vscode/enable_ls_in_bbj.png)

## Learn More

For detailed documentation including all features, configuration options, and keyboard shortcuts, visit the **[BBj Language Server Documentation](https://BBx-Kitchen.github.io/bbj-language-server/)**.

### Credits

Special thanks to https://github.com/hyyan who initially created some parts to integrate with BBj in an earlier VS Code extension, which we decided to scavenge for this extension.

We also thank the team at https://www.typefox.io/ and https://langium.org/ for their ongoing support in making this extension possible.

