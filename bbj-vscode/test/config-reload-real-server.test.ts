import { ChildProcess, spawn } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { createMessageConnection, StreamMessageReader, StreamMessageWriter, type MessageConnection } from 'vscode-jsonrpc/node.js';
import { CONFIG_RELOAD_METHOD, type ConfigReloadNotification } from '../src/language/config-reload-notification.js';

/**
 * Runs the built server the way an editor does and counts its restart requests (#751): with no
 * folder open it asked for one on every start, and the client restarted it endlessly. The
 * unit tests in ws-manager.test.ts cover the parts; this covers main.ts wiring them together.
 */

const TEST_DIR = path.dirname(fileURLToPath(import.meta.url));
const SERVER = path.resolve(TEST_DIR, '../out/language/main.cjs');
const serverBuilt = fs.existsSync(SERVER);

/** Longer than the watcher's debounce (1 s), so a wrong request has time to arrive. */
const QUIET_MS = 2_500;
const WAIT_MS = 20_000;

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

describe.skipIf(!serverBuilt)('restart requests from the real server (#751)', () => {
    let home: string;
    let config: string;
    let file: string;
    let server: ChildProcess | undefined;
    let connection: MessageConnection | undefined;

    beforeEach(() => {
        home = fs.mkdtempSync(path.join(os.tmpdir(), 'bbj-751-'));
        config = path.join(home, 'cfg', 'config.bbx');
        file = path.join(home, 'project', 'alone.bbj');
        for (const dir of ['cfg', 'project', 'libs']) {
            fs.mkdirSync(path.join(home, dir));
        }
        fs.writeFileSync(config, `PREFIX "${home}/libs/"\n`);
        fs.writeFileSync(path.join(home, 'libs', 'lib.bbj'), 'class public Lib\nclassend\n');
        fs.writeFileSync(file, 'use ::lib.bbj::Lib\n');
    });

    afterEach(async () => {
        connection?.dispose();
        if (server && server.exitCode === null) {
            const exited = new Promise(resolve => server!.once('exit', resolve));
            server.kill('SIGKILL');
            await exited;
        }
        connection = undefined;
        server = undefined;
        fs.rmSync(home, { recursive: true, force: true });
    });

    /** Starts the server, opens the file, and resolves once the config watcher is armed. */
    async function start(folder: string | undefined) {
        const reloads: ConfigReloadNotification[] = [];
        let errors: string[] | undefined;
        server = spawn(process.execPath, [SERVER, '--stdio'], { stdio: ['pipe', 'pipe', 'ignore'] });
        connection = createMessageConnection(new StreamMessageReader(server.stdout!), new StreamMessageWriter(server.stdin!));
        const armed = new Promise<void>(resolve => connection!.onNotification('bbj/resolvedConfigPath', () => resolve()));
        connection.onNotification(CONFIG_RELOAD_METHOD, (params: ConfigReloadNotification) => { reloads.push(params); });
        connection.onNotification('textDocument/publishDiagnostics', (params: { uri: string, diagnostics: { message: string }[] }) => {
            if (params.uri === pathToFileURL(file).href) {
                errors = params.diagnostics.map(diagnostic => diagnostic.message);
            }
        });
        connection.onRequest('workspace/configuration', (params: { items: unknown[] }) => params.items.map(() => null));
        connection.onRequest(() => null);
        connection.listen();

        const folders = folder ? [{ uri: pathToFileURL(folder).href, name: 'project' }] : null;
        await connection.sendRequest('initialize', {
            processId: process.pid,
            rootUri: folders?.[0].uri ?? null,
            workspaceFolders: folders,
            capabilities: { workspace: { configuration: true, workspaceFolders: true } },
            // Nothing listens on port 1: the test must not depend on a running BBj
            initializationOptions: { home, interopHost: '127.0.0.1', interopPort: 1, compilerTrigger: 'off' },
        });
        await connection.sendNotification('initialized', {});
        await connection.sendNotification('textDocument/didOpen', {
            textDocument: { uri: pathToFileURL(file).href, languageId: 'bbj', version: 1, text: fs.readFileSync(file, 'utf8') }
        });
        await armed;
        return { reloads, errors: () => errors };
    }

    test.each([
        ['no folder', false],
        ['a folder', true],
    ])('%s: none at startup or after a comment edit, one after a PREFIX edit', async (_name, withFolder) => {
        const { reloads, errors } = await start(withFolder ? path.join(home, 'project') : undefined);
        await sleep(QUIET_MS);
        expect(reloads, 'restart requested although nothing changed').toEqual([]);

        // lib.bbj is reachable only through PREFIX
        await expect.poll(errors, { timeout: WAIT_MS }).toEqual([]);

        fs.appendFileSync(config, '# a comment\n');
        await sleep(QUIET_MS);
        expect(reloads, 'restart requested for a comment').toEqual([]);

        fs.writeFileSync(config, `PREFIX "${home}/other/"\n`);
        await expect.poll(() => reloads.length, { timeout: WAIT_MS }).toBeGreaterThan(0);
        await sleep(QUIET_MS);
        expect(reloads).toEqual([{ path: fs.realpathSync.native(config), reason: 'prefix-changed' }]);
    }, 90_000);
});

test.skipIf(serverBuilt)('real server restart tests need `npm run build` first', () => {
    expect(serverBuilt).toBe(false);
});
