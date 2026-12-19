---
sidebar_position: 1
title: IntelliJ Guide
slug: /intellij
---

# IntelliJ Guide

Welcome to the BBj Language Support plugin for IntelliJ IDEA. This guide covers everything you need to know to install, configure, and use the plugin effectively.

## What is BBj Language Support?

The BBj Language Support plugin provides comprehensive IDE support for BBj development in IntelliJ IDEA, including:

- **Intelligent code completion** for BBj keywords, functions, and Java classes
- **Real-time validation** to catch errors as you type
- **Code navigation** with Go to Definition
- **Hover documentation** for functions and classes
- **Built-in run commands** to execute BBj programs in GUI, BUI, and DWC modes

## Quick Links

| Topic | Description |
|-------|-------------|
| [Getting Started](intellij/getting-started) | Installation and initial setup |
| [Features](intellij/features) | Overview of all plugin features |
| [Configuration](intellij/configuration) | IntelliJ settings reference |
| [Commands](intellij/commands) | Keyboard shortcuts and run commands |
| [Composers](intellij/composers) | Dialogs for MSGBOX, addWindow, addChildWindow, CVS() and SETOPTS |
| [Formatting](intellij/formatting) | Reformat Code, selection, Actions on Save and Denumber |
| [Debugging](intellij/debugging) | Breakpoints, stepping, variables; needs BBj 27.00 with the installer feature BBj Language/Debug Servers |

## Requirements

- **IntelliJ IDEA** 2025.3 or higher
- **BBj** 25.00 or higher
- **BBj** 26.03 or higher for live compiler diagnostics (an earlier BBj keeps the save-time
  compiler check), and for formatting and Denumber (an earlier BBj has neither)
- **BBjServices** running locally (formatting and Denumber run inside it)
- **Java 17** or higher
- **Node.js 22** or higher (auto-detected from PATH, or auto-downloaded by plugin)

## Getting Help

- [GitHub Issues](https://github.com/BBx-Kitchen/bbj-language-server/issues) - Report bugs or request features
- [BBj Documentation](https://documentation.basis.cloud/BASISHelp/WebHelp/index.htm) - Official BBj reference
