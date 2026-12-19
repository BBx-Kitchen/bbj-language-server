import * as fs from 'fs';
import * as net from 'net';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { runWorkingDir } from '../src/Commands/process-args.js';
import {
    ADDRESS_PROPERTY, BBJ_HOME_NOT_SET_MESSAGE, BbjHomeNotSetError, LaunchError, NO_CONFIG_PATH_MESSAGE,
    dapPort, defaultConfig, isLiteralLoopback, isReachable, parseAddress, prepareLaunch, readProperty,
    readSecret, remoteHost, resolveBbjHome, type BbjLaunchConfig, type PrepareLaunchDeps,
} from '../src/debug/launch.js';

let home: string;

beforeEach(() => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'bbjhome-'));
    fs.mkdirSync(path.join(home, 'cfg'));
});

afterEach(() => {
    fs.rmSync(home, { recursive: true, force: true });
});

function writeCfg(name: string, text: string): string {
    const file = path.join(home, 'cfg', name);
    fs.writeFileSync(file, text);
    return file;
}

describe('parseAddress (as DebugServerConfig.parse; same cases as BbjDapEndpointTest)', () => {
    test.each([
        ['127.0.0.1:4711:true', 4711], ['localhost:5000:TRUE', 5000], ['::1:4711:true', 4711], ['[::1]:4711:true', 4711],
        ['127.0.0.1:4711', 4711], ['localhost:5000', 5000], ['[::1]:4711', 4711], ['::1:4711', 4711], ['127.0.0.2:4711', 4711],
    ])('%s gives %d', (value, port) => {
        expect(parseAddress(value)).toBe(port);
    });

    test.each(['127.0.0.1:true', '127.0.0.1:4711:maybe', '4711', ':4711', '127.0.0.1:', '127.0.0.1:x', '10.0.0.5:4711', 'example.com:4711', '127.0.0.1:0', '127.0.0.1:65536', '127.0.0.300:4711'])(
        '%s is refused', value => {
            expect(() => parseAddress(value)).toThrow(LaunchError);
        });

    test('the reasons', () => {
        expect(() => parseAddress('4711')).toThrow(/starts no DAP server/);
        expect(() => parseAddress('10.0.0.5:4711')).toThrow(/loopback/);
        expect(() => parseAddress('10.0.0.5:4711:true')).toThrow(/loopback/);
        expect(() => parseAddress('127.0.0.1:4711:false')).toThrow(/switched off/);
        expect(() => parseAddress('127.0.0.1:4711:false')).toThrow(LaunchError);
    });

    test('isLiteralLoopback', () => {
        expect(isLiteralLoopback('0:0:0:0:0:0:0:1')).toBe(true);
        expect(isLiteralLoopback('::2')).toBe(false);
        expect(isLiteralLoopback('example.com')).toBe(false);
    });
});

describe('readProperty (java.util.Properties rules)', () => {
    test('key = value, key: value, comments', () => {
        expect(readProperty('# c\ncom.basis.debugServer.addr = 127.0.0.1:4711\nother=1', ADDRESS_PROPERTY)).toBe('127.0.0.1:4711');
        expect(readProperty('com.basis.debugServer.addr: [::1]:9', ADDRESS_PROPERTY)).toBe('[::1]:9');
        expect(readProperty('#com.basis.debugServer.addr=1', ADDRESS_PROPERTY)).toBeUndefined();
        expect(readProperty('!com.basis.debugServer.addr=1', ADDRESS_PROPERTY)).toBeUndefined();
    });

    test('an escaped colon is a colon', () => {
        expect(readProperty('com.basis.debugServer.addr=127.0.0.1\\:4711', ADDRESS_PROPERTY)).toBe('127.0.0.1:4711');
    });
});

describe('dapPort and readSecret in a fake BBj home', () => {
    test('BBj.properties missing, without the property, escaped, plain', () => {
        expect(() => dapPort(home)).toThrow(/Cannot read .*BBj\.properties/);
        writeCfg('BBj.properties', 'x=1\n');
        expect(() => dapPort(home)).toThrow(/has no DAP server switched on/);
        expect(() => dapPort(home)).toThrow(/needs BBj 27\.00 or later with the installer feature BBj Language\/Debug Servers/);
        writeCfg('BBj.properties', 'com.basis.debugServer.addr=127.0.0.1\\:4712\n');
        expect(dapPort(home)).toBe(4712);
        writeCfg('BBj.properties', 'com.basis.debugServer.addr=127.0.0.1:4712\n');
        expect(dapPort(home)).toBe(4712);
    });

    test('secret: missing, present, empty', () => {
        expect(() => readSecret(home)).toThrow(/does not exist\. BBjServices writes it/);
        writeCfg('dap-server.secret', 's3cret\n');
        expect(readSecret(home)).toBe('s3cret');
        writeCfg('dap-server.secret', '  \n');
        expect(() => readSecret(home)).toThrow(/it is empty/);
    });

    test.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('secret not readable: another user', () => {
        const file = writeCfg('dap-server.secret', 's3cret\n');
        fs.chmodSync(file, 0o000);
        expect(() => readSecret(home)).toThrow(/runs as another user/);
    });
});

describe('resolveBbjHome', () => {
    test('launch.json bbjHome wins over the setting', () => {
        expect(resolveBbjHome(home, '/somewhere/else')).toBe(home);
        expect(resolveBbjHome(undefined, home)).toBe(home);
        expect(resolveBbjHome('', home)).toBe(home);
    });

    test('a home that does not exist', () => {
        expect(() => resolveBbjHome(path.join(home, 'nope'), undefined)).toThrow(/BBj home does not exist/);
    });

    test('no home at all gives Run\'s message, no ~/bbx fallback', () => {
        expect(() => resolveBbjHome(undefined, undefined)).toThrow(BbjHomeNotSetError);
        expect(() => resolveBbjHome(undefined, '')).toThrow(BBJ_HOME_NOT_SET_MESSAGE);
    });

    test('Run\'s messages are the same text as in Commands.cjs', () => {
        const commands = fs.readFileSync(path.join(__dirname, '..', 'src', 'Commands', 'Commands.cjs'), 'utf-8');
        expect(commands).toContain(JSON.stringify(BBJ_HOME_NOT_SET_MESSAGE));
        expect(commands).toContain(`'${NO_CONFIG_PATH_MESSAGE}'`);
    });
});

describe('defaultConfig (Run\'s getActiveConfigPath)', () => {
    test('the resolved path, or Run\'s message; the -- sentinel is dropped', () => {
        expect(defaultConfig('/bbx/cfg/config.bbx')).toBe('/bbx/cfg/config.bbx');
        expect(() => defaultConfig(undefined)).toThrow(NO_CONFIG_PATH_MESSAGE);
        expect(() => defaultConfig('')).toThrow(NO_CONFIG_PATH_MESSAGE);
        expect(() => defaultConfig('--')).toThrow(NO_CONFIG_PATH_MESSAGE);
    });
});

describe('remoteHost (where the DWC/BUI token would go)', () => {
    test.each([
        ['http://localhost:8888/webapp/hello', null],
        ['http://127.0.0.1:8888/apps/hello', null],
        ['http://[::1]:8888/webapp/hello', null],
        ['http://example.invalid:8888/webapp/hello', 'example.invalid'],
        ['not a url', 'not a url'],
    ])('%s', (url, want) => {
        expect(remoteHost(url)).toBe(want);
    });
});

describe('isReachable', () => {
    test('a closed port answers false', async () => {
        expect(await isReachable(1, 1000)).toBe(false);
    });

    test('a listening port answers true', async () => {
        const server = net.createServer(s => s.destroy());
        await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
        try {
            expect(await isReachable((server.address() as net.AddressInfo).port, 1000)).toBe(true);
        } finally {
            server.close();
        }
    });
});

describe('prepareLaunch', () => {
    function deps(over: Partial<PrepareLaunchDeps> = {}): PrepareLaunchDeps {
        return {
            homeSetting: home,
            activeConfigPath: () => '/bbx/cfg/config.bbx',
            workingDir: program => runWorkingDir(program, '/ws'),
            confirmRemote: async () => true,
            isReachable: async () => true,
            randomUUID: () => 'token-1',
            ...over,
        };
    }

    beforeEach(() => {
        writeCfg('BBj.properties', 'com.basis.debugServer.addr=127.0.0.1:4711\n');
        writeCfg('dap-server.secret', 's3cret\n');
    });

    test('a program: port, secret, Run\'s working directory and config file', async () => {
        const c = await prepareLaunch({ type: 'bbj', request: 'launch', program: '/ws/sub/x.bbj' }, deps());
        expect(c).toMatchObject({ port: 4711, secret: 's3cret', cwd: runWorkingDir('/ws/sub/x.bbj', '/ws'), config: '/bbx/cfg/config.bbx' });
        expect(c?.debugToken).toBeUndefined();
    });

    test('cwd without a workspace folder is the program directory, as Run', async () => {
        const c = await prepareLaunch({ program: '/other/x.bbj' }, deps({ workingDir: p => runWorkingDir(p, undefined) }));
        expect(c?.cwd).toBe('/other');
    });

    test('classpath: Run\'s bbj.classpath setting; launch.json wins; "--" and blank are none; not for DWC/BUI', async () => {
        expect((await prepareLaunch({ program: '/ws/x.bbj' }, deps({ classpathSetting: 'addon' })))?.classpath).toBe('addon');
        expect((await prepareLaunch({ program: '/ws/x.bbj', classpath: 'mine' }, deps({ classpathSetting: 'addon' })))?.classpath).toBe('mine');
        expect((await prepareLaunch({ program: '/ws/x.bbj', classpath: '' }, deps({ classpathSetting: 'addon' })))?.classpath).toBe('');
        for (const none of [undefined, '', '  ', '--']) {
            expect((await prepareLaunch({ program: '/ws/x.bbj' }, deps({ classpathSetting: none })))?.classpath).toBeUndefined();
        }
        expect((await prepareLaunch({ client: 'dwc', url: 'http://localhost:8888/webapp/a' }, deps({ classpathSetting: 'addon' })))?.classpath).toBeUndefined();
    });

    test('launch.json cwd, config and port win', async () => {
        const c = await prepareLaunch({ program: '/ws/x.bbj', cwd: '/c', config: '/c/config.bbx', port: 5000 }, deps());
        expect(c).toMatchObject({ cwd: '/c', config: '/c/config.bbx', port: 5000 });
    });

    test('no config path: Run\'s message; the -- sentinel counts as none', async () => {
        await expect(prepareLaunch({ program: '/ws/x.bbj' }, deps({ activeConfigPath: () => undefined }))).rejects.toThrow(NO_CONFIG_PATH_MESSAGE);
        await expect(prepareLaunch({ program: '/ws/x.bbj' }, deps({ activeConfigPath: () => '--' }))).rejects.toThrow(NO_CONFIG_PATH_MESSAGE);
    });

    test('no BBj home: Run\'s message', async () => {
        await expect(prepareLaunch({ program: '/ws/x.bbj' }, deps({ homeSetting: undefined }))).rejects.toThrow(BbjHomeNotSetError);
    });

    test('server not reachable', async () => {
        fs.mkdirSync(path.join(home, '.lib', 'bbjds'), { recursive: true });
        await expect(prepareLaunch({ program: '/ws/x.bbj' }, deps({ isReachable: async () => false })))
            .rejects.toThrow('The BBj DAP server is not reachable at 127.0.0.1:4711. Is BBjServices running (with com.basis.debugServer.addr set)?');
    });

    test('server not reachable and bbjds missing: not installed', async () => {
        await expect(prepareLaunch({ program: '/ws/x.bbj' }, deps({ isReachable: async () => false })))
            .rejects.toThrow(/^The BBj DAP server is not installed: .*bbjds is missing\./);
    });

    test('DWC: needs a url; gets a token; no cwd or config', async () => {
        await expect(prepareLaunch({ client: 'dwc' }, deps())).rejects.toThrow(/a "dwc" launch needs "url"/);
        const c = await prepareLaunch({ client: 'dwc', url: 'http://localhost:8888/webapp/x', program: '/ws/x.bbj' }, deps({ activeConfigPath: () => undefined }));
        expect(c).toMatchObject({ debugToken: 'token-1', secret: 's3cret' });
        expect(c?.cwd).toBeUndefined();
        expect(c?.config).toBeUndefined();
    });

    test('BUI on another host: asks, and Cancel stops', async () => {
        const asked: string[] = [];
        const config: BbjLaunchConfig = { client: 'bui', url: 'http://example.invalid/apps/x' };
        expect(await prepareLaunch(config, deps({ confirmRemote: async host => { asked.push(host); return false; } }))).toBeUndefined();
        expect(asked).toEqual(['example.invalid']);
        expect(config.secret).toBeUndefined();
    });
});
