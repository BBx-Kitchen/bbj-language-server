import * as fs from 'fs';
import * as net from 'net';
import * as os from 'os';
import * as path from 'path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';

const h = vi.hoisted(() => ({
    settings: {} as Record<string, unknown>,
    activeTextEditor: undefined as undefined | { document: { fileName: string; languageId: string } },
    trackerFactory: undefined as undefined | { createDebugAdapterTracker(session: unknown): unknown },
    hoverProvider: undefined as undefined | { provideEvaluatableExpression(doc: unknown, pos: unknown): unknown },
}));

vi.mock('vscode', () => {
    const disposable = () => ({ dispose: vi.fn() });
    return {
        window: {
            showErrorMessage: vi.fn(() => Promise.resolve(undefined)),
            showWarningMessage: vi.fn(() => Promise.resolve(undefined)),
            get activeTextEditor() { return h.activeTextEditor; },
        },
        commands: { registerCommand: vi.fn(() => disposable()), executeCommand: vi.fn() },
        languages: {
            registerEvaluatableExpressionProvider: vi.fn((_lang: string, p: typeof h.hoverProvider) => { h.hoverProvider = p; return disposable(); }),
        },
        debug: {
            registerDebugAdapterDescriptorFactory: vi.fn(() => disposable()),
            registerDebugConfigurationProvider: vi.fn(() => disposable()),
            registerDebugAdapterTrackerFactory: vi.fn((_type: string, f: typeof h.trackerFactory) => { h.trackerFactory = f; return disposable(); }),
            startDebugging: vi.fn(() => Promise.resolve(true)),
        },
        workspace: {
            getConfiguration: vi.fn(() => ({ get: (key: string) => h.settings[key] })),
            getWorkspaceFolder: vi.fn(() => undefined),
            isTrusted: true,
        },
        env: { openExternal: vi.fn() },
        Uri: {
            file: (p: string) => ({ fsPath: p }),
            parse: (s: string) => ({ toString: () => s }),
        },
        Range: class { constructor(public sl: number, public sc: number, public el: number, public ec: number) { } },
        EvaluatableExpression: class { constructor(public range: unknown, public expression: string) { } },
        DebugAdapterServer: class { constructor(public port: number, public host: string) { } },
    };
});

vi.mock('../src/config-path-cache.js', () => ({ getActiveConfigPath: vi.fn(() => '/bbx/cfg/config.bbx') }));

import * as vscode from 'vscode';
import { getActiveConfigPath } from '../src/config-path-cache.js';
import { NO_ACTIVE_BBJ_FILE_MESSAGE } from '../src/Commands/target-resolution.js';
import {
    NO_BBJ_FILE_TO_DEBUG_MESSAGE, debugProgram, registerDebugger, resolveDebugConfiguration, resolveWithSubstitutedVariables,
} from '../src/debug/debug-registration.js';
import { BBJ_HOME_NOT_SET_MESSAGE, NO_CONFIG_PATH_MESSAGE } from '../src/debug/launch.js';

let home: string;
// A listening port stands in for the DAP server, so the reachability check passes.
const server = net.createServer(socket => socket.destroy());
let port = 0;

beforeAll(async () => {
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    port = (server.address() as net.AddressInfo).port;
});

afterAll(() => {
    server.close();
});
const lines: string[] = [];
const deps = { outputChannel: { appendLine: (l: string) => { lines.push(l); } } };

beforeEach(() => {
    vi.clearAllMocks();
    lines.length = 0;
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'bbjhome-'));
    fs.mkdirSync(path.join(home, 'cfg'));
    fs.writeFileSync(path.join(home, 'cfg', 'BBj.properties'), `com.basis.debugServer.addr=127.0.0.1:${port}\n`);
    fs.writeFileSync(path.join(home, 'cfg', 'dap-server.secret'), 'TOP-SECRET-42\n');
    h.settings = { home, debug: true };
    h.activeTextEditor = undefined;
});

afterEach(() => {
    fs.rmSync(home, { recursive: true, force: true });
});

describe('F5 with no launch.json', () => {
    test('a .bbj file in the editor: type, request, name, program are filled in', () => {
        h.activeTextEditor = { document: { fileName: '/ws/x.bbj', languageId: 'bbj' } };
        expect(resolveDebugConfiguration({ type: '', request: '', name: '' })).toEqual(
            { type: 'bbj', request: 'launch', name: 'Debug BBj file', program: '${file}' });
    });

    test.each([
        ['a .bbjt file', { fileName: '/ws/x.bbjt', languageId: 'bbj' }],
        ['a non-BBj file', { fileName: '/ws/x.ts', languageId: 'typescript' }],
        ['no editor', undefined],
    ])('%s: the message, no launch', (_name, document) => {
        h.activeTextEditor = document ? { document } : undefined;
        expect(resolveDebugConfiguration({ type: '', request: '', name: '' })).toBeUndefined();
        expect(vscode.window.showErrorMessage).toHaveBeenCalledWith(NO_BBJ_FILE_TO_DEBUG_MESSAGE);
    });

    test('a launch.json configuration is passed through', () => {
        const c = { type: 'bbj', request: 'launch', name: 'x', program: '/p.bbj' };
        expect(resolveDebugConfiguration({ ...c })).toEqual(c);
    });
});

describe('resolveWithSubstitutedVariables', () => {
    test('a program gets port, secret and Run\'s defaults; the secret is never logged', async () => {
        const c = await resolveWithSubstitutedVariables({ type: 'bbj', request: 'launch', program: '/ws/sub/x.bbj' }, deps);
        expect(c).toMatchObject({ port, secret: 'TOP-SECRET-42', cwd: '/ws/sub', config: '/bbx/cfg/config.bbx' });
        expect(lines.length).toBeGreaterThan(0);
        expect(lines.join('\n')).not.toContain('TOP-SECRET-42');
    });

    test('a LaunchError becomes an error message and no launch', async () => {
        fs.rmSync(path.join(home, 'cfg', 'dap-server.secret'));
        expect(await resolveWithSubstitutedVariables({ program: '/ws/x.bbj' }, deps)).toBeUndefined();
        expect(vscode.window.showErrorMessage).toHaveBeenCalledWith(expect.stringMatching(/^BBj debugger: .*does not exist/));
    });

    test('no config path: Run\'s message', async () => {
        vi.mocked(getActiveConfigPath).mockReturnValueOnce(undefined);
        expect(await resolveWithSubstitutedVariables({ program: '/ws/x.bbj' }, deps)).toBeUndefined();
        expect(vscode.window.showErrorMessage).toHaveBeenCalledWith('BBj debugger: ' + NO_CONFIG_PATH_MESSAGE);
    });

    test('no bbj.home: Run\'s message with "Open Settings"', async () => {
        h.settings = {};
        vi.mocked(vscode.window.showErrorMessage).mockReturnValueOnce(Promise.resolve('Open Settings') as never);
        expect(await resolveWithSubstitutedVariables({ program: '/ws/x.bbj' }, deps)).toBeUndefined();
        expect(vscode.window.showErrorMessage).toHaveBeenCalledWith(BBJ_HOME_NOT_SET_MESSAGE, 'Open Settings');
        await Promise.resolve();
        expect(vscode.commands.executeCommand).toHaveBeenCalledWith('workbench.action.openSettings', 'bbj.home');
    });

    test('a DWC session logs neither the secret nor the token', async () => {
        const c = await resolveWithSubstitutedVariables({ client: 'dwc', url: 'http://localhost:8888/webapp/x' }, deps);
        expect(c?.debugToken).toBeTruthy();
        expect(lines.join('\n')).not.toContain('TOP-SECRET-42');
        expect(lines.join('\n')).not.toContain(String(c?.debugToken));
    });
});

describe('registration', () => {
    beforeEach(() => {
        registerDebugger({ subscriptions: [] } as unknown as vscode.ExtensionContext, deps);
    });

    function tracker(configuration: Record<string, unknown>) {
        return h.trackerFactory!.createDebugAdapterTracker({ configuration }) as
            undefined | { onDidSendMessage(m: unknown): void };
    }

    test('the tracker opens the browser only for DWC/BUI and only on a successful configurationDone', () => {
        expect(tracker({ program: '/x.bbj' })).toBeUndefined();
        const t = tracker({ client: 'bui', url: 'http://localhost:8888/apps/x#top', debugToken: 'tok' })!;
        t.onDidSendMessage({ type: 'response', command: 'configurationDone', success: false });
        t.onDidSendMessage({ type: 'response', command: 'launch', success: true });
        t.onDidSendMessage({ type: 'event', command: 'configurationDone', success: true });
        expect(vscode.env.openExternal).not.toHaveBeenCalled();
        t.onDidSendMessage({ type: 'response', command: 'configurationDone', success: true });
        expect(vscode.env.openExternal).toHaveBeenCalledTimes(1);
        expect(String(vi.mocked(vscode.env.openExternal).mock.calls[0][0])).toBe('http://localhost:8888/apps/x?bbjdebug=tok#top');
    });

    test('the hover provider evaluates qty[i] for qty', () => {
        const doc = { lineAt: () => ({ text: 'x = qty[i]' }) };
        expect(h.hoverProvider!.provideEvaluatableExpression(doc, { line: 0, character: 5 })).toMatchObject({ expression: 'qty[i]' });
    });

    test('Debug As BBj Program is registered', () => {
        expect(vscode.commands.registerCommand).toHaveBeenCalledWith('bbj.debugProgram', debugProgram);
    });
});

describe('Debug As BBj Program', () => {
    test('starts a bbj launch for the given file', async () => {
        expect(await debugProgram({ fsPath: '/ws/orders.bbj' })).toBe(true);
        expect(vscode.debug.startDebugging).toHaveBeenCalledWith(undefined,
            { type: 'bbj', request: 'launch', name: 'Debug orders.bbj', program: '/ws/orders.bbj' });
    });

    test('falls back to the active BBj editor, not a .bbjt', async () => {
        h.activeTextEditor = { document: { fileName: '/ws/a.bbj', languageId: 'bbj' } };
        await debugProgram();
        expect(vscode.debug.startDebugging).toHaveBeenCalledWith(undefined, expect.objectContaining({ program: '/ws/a.bbj' }));
        vi.mocked(vscode.debug.startDebugging).mockClear();
        h.activeTextEditor = { document: { fileName: '/ws/a.bbjt', languageId: 'bbj' } };
        expect(await debugProgram()).toBe(false);
        expect(vscode.debug.startDebugging).not.toHaveBeenCalled();
        expect(vscode.window.showWarningMessage).toHaveBeenCalledWith(NO_ACTIVE_BBJ_FILE_MESSAGE);
    });
});
