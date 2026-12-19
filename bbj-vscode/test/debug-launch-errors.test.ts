import * as fs from 'fs';
import * as net from 'net';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import {
    BBJ_HOME_NOT_SET_MESSAGE, prepareLaunch, type BbjLaunchConfig, type PrepareLaunchDeps,
} from '../src/debug/launch.js';

/*
 * The launch error cases end to end: real files, real sockets, no stubbed checks. Each case is
 * a setup a user can really have; the test asserts the message the user sees.
 *
 * Optional live run against an installed BBj (skipped unless set):
 *   BBJ_DEBUG_TEST_HOME=<BBj home> BBJ_DEBUG_TEST_EXPECT=up|down npx vitest run test/debug-launch-errors.test.ts
 */

let home: string;
let server: net.Server | undefined;

beforeEach(() => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'bbjhome-err-'));
    fs.mkdirSync(path.join(home, 'cfg'));
});

afterEach(async () => {
    if (server) {
        await new Promise<void>(r => server!.close(() => r()));
        server = undefined;
    }
    fs.rmSync(home, { recursive: true, force: true });
});

function deps(over: Partial<PrepareLaunchDeps> = {}): PrepareLaunchDeps {
    return {
        homeSetting: home,
        activeConfigPath: () => path.join(home, 'cfg', 'config.bbx'),
        workingDir: p => path.dirname(p),
        confirmRemote: async () => false,
        randomUUID: () => 'token',
        ...over,
    };
}

/** A port nothing listens on: bind, note the port, close. */
async function closedPort(): Promise<number> {
    const s = net.createServer();
    await new Promise<void>(r => s.listen(0, '127.0.0.1', () => r()));
    const port = (s.address() as net.AddressInfo).port;
    await new Promise<void>(r => s.close(() => r()));
    return port;
}

/** A listening port, as a running DAP server. */
async function openPort(): Promise<number> {
    server = net.createServer(sock => sock.destroy());
    await new Promise<void>(r => server!.listen(0, '127.0.0.1', () => r()));
    return (server.address() as net.AddressInfo).port;
}

function writeProps(text: string): void {
    fs.writeFileSync(path.join(home, 'cfg', 'BBj.properties'), text);
}

const program = (): BbjLaunchConfig => ({ program: path.join(home, 'x.bbj') });

describe('launch error cases (real files and sockets)', () => {
    test('bbj.home empty: Run\'s message', async () => {
        await expect(prepareLaunch(program(), deps({ homeSetting: '' }))).rejects.toThrow(BBJ_HOME_NOT_SET_MESSAGE);
    });

    test('bbj.home points nowhere', async () => {
        await expect(prepareLaunch(program(), deps({ homeSetting: path.join(home, 'missing') })))
            .rejects.toThrow(/BBj home does not exist: .*missing/);
    });

    test('BBj.properties missing', async () => {
        await expect(prepareLaunch(program(), deps())).rejects.toThrow(/Cannot read .*BBj\.properties: ENOENT/);
    });

    test('com.basis.debugServer.addr not set: says how, and that it needs the installer feature', async () => {
        writeProps('com.basis.other=1\n');
        await expect(prepareLaunch(program(), deps())).rejects.toThrow(
            /has no DAP server switched on\. Set com\.basis\.debugServer\.addr=127\.0\.0\.1:4711:true in .*BBj\.properties and restart BBjServices\. Debugging needs BBj 27\.00 or later with the installer feature BBj Language\/Debug Servers\./);
    });

    test('address not on loopback is refused', async () => {
        writeProps('com.basis.debugServer.addr=10.1.2.3\\:4711\n');
        await expect(prepareLaunch(program(), deps())).rejects.toThrow(/10\.1\.2\.3/);
    });

    test('bbjds not installed and nothing listens: says what is missing', async () => {
        const port = await closedPort();
        writeProps(`com.basis.debugServer.addr=127.0.0.1\\:${port}\n`);
        await expect(prepareLaunch(program(), deps())).rejects.toThrow(
            `The BBj DAP server is not installed: ${path.join(home, '.lib', 'bbjds')} is missing. Install BBj 27.00 or later with the installer feature BBj Language/Debug Servers (Development Environment) and restart BBjServices.`);
    });

    test('BBjServices stopped (nothing listens): not reachable', async () => {
        fs.mkdirSync(path.join(home, '.lib', 'bbjds'), { recursive: true });
        const port = await closedPort();
        writeProps(`com.basis.debugServer.addr=127.0.0.1\\:${port}\n`);
        await expect(prepareLaunch(program(), deps())).rejects.toThrow(
            `The BBj DAP server is not reachable at 127.0.0.1:${port}. Is BBjServices running (with com.basis.debugServer.addr set)?`);
    });

    test('secret file missing', async () => {
        const port = await openPort();
        writeProps(`com.basis.debugServer.addr=127.0.0.1\\:${port}\n`);
        await expect(prepareLaunch(program(), deps())).rejects.toThrow(/dap-server\.secret does not exist\. BBjServices writes it when it starts its DAP server/);
    });

    test('secret file empty', async () => {
        const port = await openPort();
        writeProps(`com.basis.debugServer.addr=127.0.0.1\\:${port}\n`);
        fs.writeFileSync(path.join(home, 'cfg', 'dap-server.secret'), '');
        await expect(prepareLaunch(program(), deps())).rejects.toThrow(/dap-server\.secret: it is empty/);
    });

    test.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('secret file not readable: BBjServices runs as another user', async () => {
        const port = await openPort();
        writeProps(`com.basis.debugServer.addr=127.0.0.1\\:${port}\n`);
        const secret = path.join(home, 'cfg', 'dap-server.secret');
        fs.writeFileSync(secret, 's3cr3t');
        fs.chmodSync(secret, 0o000);
        try {
            await expect(prepareLaunch(program(), deps())).rejects.toThrow(/BBjServices runs as another user\. Only that user may debug through it\./);
        } finally {
            fs.chmodSync(secret, 0o600);
        }
    });

    test('no config file resolved: Run\'s message', async () => {
        const port = await openPort();
        writeProps(`com.basis.debugServer.addr=127.0.0.1\\:${port}\n`);
        fs.writeFileSync(path.join(home, 'cfg', 'dap-server.secret'), 's3cr3t');
        await expect(prepareLaunch(program(), deps({ activeConfigPath: () => undefined })))
            .rejects.toThrow(/No config file could be resolved for this run/);
    });

    test('non-local App URL, user cancels: no launch, no error', async () => {
        const c: BbjLaunchConfig = { client: 'dwc', url: 'http://example.invalid:8888/webapp/hello', program: 'x' };
        let asked = '';
        await expect(prepareLaunch(c, deps({ confirmRemote: async h => { asked = h; return false; } }))).resolves.toBeUndefined();
        expect(asked).toBe('example.invalid');
    });

    test('everything in place: port, secret, cwd and config filled in', async () => {
        const port = await openPort();
        writeProps(`com.basis.debugServer.addr=127.0.0.1\\:${port}\n`);
        fs.writeFileSync(path.join(home, 'cfg', 'dap-server.secret'), 's3cr3t\n');
        const c = await prepareLaunch(program(), deps());
        expect(c?.port).toBe(port);
        expect(c?.secret).toBe('s3cr3t');
        expect(c?.cwd).toBe(home);
        expect(c?.config).toBe(path.join(home, 'cfg', 'config.bbx'));
    });
});

const liveHome = process.env.BBJ_DEBUG_TEST_HOME;
const liveExpect = process.env.BBJ_DEBUG_TEST_EXPECT;

describe.skipIf(!liveHome)('live BBj home (BBJ_DEBUG_TEST_HOME)', () => {
    test(`BBjServices ${liveExpect ?? 'up'}`, async () => {
        const run = prepareLaunch({ program: path.join(liveHome!, 'x.bbj') }, {
            homeSetting: liveHome,
            activeConfigPath: () => path.join(liveHome!, 'cfg', 'config.bbx'),
            workingDir: p => path.dirname(p),
            confirmRemote: async () => false,
            randomUUID: () => 'token',
        });
        if (liveExpect === 'down') {
            await expect(run).rejects.toThrow(/The BBj DAP server is not reachable at 127\.0\.0\.1:\d+\. Is BBjServices running/);
        } else {
            const c = await run;
            expect(c?.secret).toBeTruthy();
        }
    });
});
