/******************************************************************************
 * Copyright 2023 TypeFox GmbH
 * This program and the accompanying materials are made available under the
 * terms of the MIT License, which is available in the project root.
 ******************************************************************************/

/**
 * The BBj debugger in VS Code: VS Code talks DAP directly to the server inside BBjServices,
 * on 127.0.0.1:<port>; the adapter is the server. How a launch is prepared is in
 * `./launch.ts` and is the same as in the IntelliJ plugin: Debug starts the program as
 * Run As BBj Program does (same BBj home, working directory and config file, same messages).
 *
 * The launch secret is never written to the output channel, not even with `bbj.debug` on.
 */

import * as crypto from 'crypto';
import * as path from 'path';
import * as vscode from 'vscode';
import { runWorkingDir } from '../Commands/process-args.js';
import { NO_ACTIVE_BBJ_FILE_MESSAGE, isRunnableBbjDocument, resolveRunTarget, toActiveEditorSnapshot } from '../Commands/target-resolution.js';
import { getActiveConfigPath } from '../config-path-cache.js';
import { hoverExpression } from './hover-expression.js';
import { BbjHomeNotSetError, LaunchError, browserUrl, isWeb, prepareLaunch, type BbjLaunchConfig } from './launch.js';

/** The debug type, the same id as IntelliJ's debugAdapterServer and the "type" it sends. */
export const DEBUG_TYPE = 'bbj';
export const DEBUG_PROGRAM_COMMAND = 'bbj.debugProgram';

/** F5 with no launch.json and no runnable BBj file in the editor. */
export const NO_BBJ_FILE_TO_DEBUG_MESSAGE = 'BBj debugger: open the .bbj file you want to debug and press F5 again, or add a "BBj:" configuration to launch.json.';

export interface DebugRegistrationDeps {
    outputChannel: { appendLine(line: string): void };
}

/** Registers the debugger pieces once, from activate(). Cheap: no file reads here. */
export function registerDebugger(context: vscode.ExtensionContext, deps: DebugRegistrationDeps): void {
    context.subscriptions.push(
        vscode.debug.registerDebugAdapterDescriptorFactory(DEBUG_TYPE, {
            createDebugAdapterDescriptor(session) {
                // The port was settled in resolveDebugConfigurationWithSubstitutedVariables.
                return new vscode.DebugAdapterServer(Number(session.configuration.port), '127.0.0.1');
            }
        }),
        // Debug hover: qty in qty[i] evaluates qty[i], item$ in line.item$ evaluates
        // line.item$ (hover-expression.ts). VS Code's default is the word only.
        vscode.languages.registerEvaluatableExpressionProvider('bbj', {
            provideEvaluatableExpression(document, position) {
                const e = hoverExpression(document.lineAt(position.line).text, position.character);
                return e ? new vscode.EvaluatableExpression(
                    new vscode.Range(position.line, e.start, position.line, e.end), e.text) : undefined;
            }
        }),
        vscode.debug.registerDebugConfigurationProvider(DEBUG_TYPE, {
            resolveDebugConfiguration: (_folder, config) => resolveDebugConfiguration(config),
            resolveDebugConfigurationWithSubstitutedVariables: (_folder, config) =>
                resolveWithSubstitutedVariables(config as BbjLaunchConfig, deps)
        }),
        // DWC or BUI: open the app in the browser once the server waits for it (it has
        // answered configurationDone, so the breakpoints are set).
        vscode.debug.registerDebugAdapterTrackerFactory(DEBUG_TYPE, {
            createDebugAdapterTracker(session) {
                const c = session.configuration as BbjLaunchConfig;
                if (!isWeb(c)) {
                    return undefined;
                }
                return {
                    onDidSendMessage(m: { type?: string; command?: string; success?: boolean }) {
                        if (m.type === 'response' && m.command === 'configurationDone' && m.success) {
                            vscode.env.openExternal(vscode.Uri.parse(browserUrl(String(c.url), String(c.debugToken))));
                        }
                    }
                };
            }
        }),
        vscode.commands.registerCommand(DEBUG_PROGRAM_COMMAND, debugProgram)
    );
}

/** F5 with no launch.json: debug the BBj file open in the editor, as Run would run it. */
export function resolveDebugConfiguration(config: vscode.DebugConfiguration): vscode.DebugConfiguration | undefined {
    if (!config.type && !config.request && !config.name) {
        const active = toActiveEditorSnapshot(vscode.window.activeTextEditor);
        if (!active || !isRunnableBbjDocument(active)) {
            vscode.window.showErrorMessage(NO_BBJ_FILE_TO_DEBUG_MESSAGE);
            return undefined;
        }
        config.type = DEBUG_TYPE;
        config.request = 'launch';
        config.name = 'Debug BBj file';
        config.program = '${file}';
    }
    return config;
}

/** After ${file} and friends are substituted: the checks, the port, the secret, Run's defaults. */
export async function resolveWithSubstitutedVariables(
    config: BbjLaunchConfig,
    deps: DebugRegistrationDeps
): Promise<vscode.DebugConfiguration | undefined> {
    try {
        const prepared = await prepareLaunch(config, {
            homeSetting: vscode.workspace.getConfiguration('bbj').get<string>('home'),
            classpathSetting: vscode.workspace.getConfiguration('bbj').get<string>('classpath'),
            activeConfigPath: getActiveConfigPath,
            workingDir: program => runWorkingDir(program, vscode.workspace.getWorkspaceFolder(vscode.Uri.file(program))?.uri.fsPath),
            confirmRemote: async (host, url) => {
                const answer = await vscode.window.showWarningMessage(
                    'The one-time debug token of this session will be sent to ' + host + ', which is not this machine. Open ' + url + ' with it?',
                    { modal: true }, 'Open');
                return answer === 'Open';
            },
            randomUUID: () => crypto.randomUUID(),
        });
        if (prepared && vscode.workspace.getConfiguration('bbj').get('debug')) {
            // Never the secret or the debug token.
            deps.outputChannel.appendLine(`Debug: ${String(prepared.url ?? prepared.program)} via 127.0.0.1:${String(prepared.port)}`);
        }
        return prepared as vscode.DebugConfiguration | undefined;
    } catch (e) {
        if (e instanceof BbjHomeNotSetError) {
            // Run's message and button (getBBjHome in Commands.cjs).
            vscode.window.showErrorMessage(e.message, 'Open Settings').then(selection => {
                if (selection === 'Open Settings') {
                    vscode.commands.executeCommand('workbench.action.openSettings', 'bbj.home');
                }
            });
            return undefined;
        }
        if (e instanceof LaunchError) {
            vscode.window.showErrorMessage('BBj debugger: ' + e.message);
            return undefined;
        }
        throw e;
    }
}

/** Debug As BBj Program: the same target as Run As BBj Program, started under the debugger. */
export async function debugProgram(params?: { fsPath?: string }): Promise<boolean> {
    const program = resolveRunTarget(params?.fsPath, toActiveEditorSnapshot(vscode.window.activeTextEditor));
    if (!program) {
        vscode.window.showWarningMessage(NO_ACTIVE_BBJ_FILE_MESSAGE);
        return false;
    }
    const folder = vscode.workspace.getWorkspaceFolder(vscode.Uri.file(program));
    return vscode.debug.startDebugging(folder, {
        type: DEBUG_TYPE,
        request: 'launch',
        name: 'Debug ' + path.basename(program),
        program,
    });
}
