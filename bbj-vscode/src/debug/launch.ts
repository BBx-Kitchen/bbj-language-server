/******************************************************************************
 * Copyright 2023 TypeFox GmbH
 * This program and the accompanying materials are made available under the
 * terms of the MIT License, which is available in the project root.
 ******************************************************************************/

/**
 * How a BBj debug launch is prepared, the same in VS Code and IntelliJ: Debug starts the
 * program as Run As BBj Program does (working directory and config file), takes the DAP
 * address from BBj.properties as BBjServices does, and checks everything before connecting,
 * with the same messages as the IntelliJ plugin (bbj-intellij `BbjDapEndpoint`,
 * `BbjDebugAdapterDescriptor`, `BbjDebugLaunch`).
 *
 * No `vscode` import here, intentionally (like `Commands/process-args.ts`): every function
 * takes plain values, and {@link prepareLaunch} takes the few host lookups it needs as
 * callbacks, so the module is unit-testable without mocks.
 */

import * as fs from 'fs';
import * as net from 'net';
import * as path from 'path';
import { getProperties } from 'properties-file';

/** The BBj.properties key that switches the DAP server on and names its address. */
export const ADDRESS_PROPERTY = 'com.basis.debugServer.addr';
const EXPECTED = 'expected host:port:enabled such as 127.0.0.1:4711:true';

/**
 * Run As BBj Program's message when `bbj.home` is empty (`getBBjHome` in `Commands.cjs`).
 * The registration shows it with Run's "Open Settings" button.
 */
export const BBJ_HOME_NOT_SET_MESSAGE = 'bbj.home settings cannot be found - you must add this to the configuration';

/** Run As BBj Program's message when no config file is resolved (`NO_CONFIG_PATH_MESSAGE` in `Commands.cjs`). */
export const NO_CONFIG_PATH_MESSAGE = 'No config file could be resolved for this run. Set the "bbj.configPath" setting, or configure "bbj.home" so the default config file can be found.';

/** The EM Config "not configured" value, stripped as Run strips it (`stripSentinel` in `Commands.cjs`). */
const EM_CONFIG_SENTINEL = '--';

/** A launch that cannot start; the message is shown to the user as is. */
export class LaunchError extends Error {
    constructor(message: string) {
        super(message);
        this.name = 'LaunchError';
    }
}

/** No BBj home at all: shown with Run's "Open Settings" button. */
export class BbjHomeNotSetError extends LaunchError {
    constructor() {
        super(BBJ_HOME_NOT_SET_MESSAGE);
        this.name = 'BbjHomeNotSetError';
    }
}

/** Loopback without a name lookup: 127.x.x.x, localhost, or an IPv6 literal that is loopback. */
export function isLiteralLoopback(host: string): boolean {
    if (host.toLowerCase() === 'localhost') {
        return true;
    }
    const m = /^127\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
    if (m) {
        return m.slice(1).every(o => Number(o) <= 255);
    }
    const v6 = host.startsWith('[') && host.endsWith(']') ? host.slice(1, -1) : host;
    if (!net.isIPv6(v6)) {
        return false;
    }
    // The URL parser normalizes an IPv6 literal (0:0:0:0:0:0:0:1 -> [::1]) without a name lookup.
    return new URL('http://[' + v6 + ']/').hostname === '[::1]';
}

/**
 * The port of com.basis.debugServer.addr, read as BBjServices reads it
 * (DebugServerConfig.parse): host:port:enabled like the language server's address, the
 * flag taken from the right; host:port without the flag means enabled. Then host:port is
 * split at the last colon, with a non-empty loopback host; the server listens on
 * 127.0.0.1:<port>.
 */
export function parseAddress(value: string): number {
    const invalid = (reason: string) => new LaunchError(ADDRESS_PROPERTY + ' is "' + value + '": ' + reason);
    let address = value;
    const flag = /:\s*(true|false)\s*$/i.exec(address);
    if (flag) {
        if (flag[1].toLowerCase() === 'false') {
            throw invalid('the DAP server is switched off. Set the last field to true (for example 127.0.0.1:4711:true) and restart BBjServices.');
        }
        address = address.slice(0, flag.index);
    }
    const colon = address.lastIndexOf(':');
    if (colon <= 0) {
        throw invalid('BBjServices starts no DAP server with that value; ' + EXPECTED);
    }
    const host = address.slice(0, colon).trim();
    const portText = address.slice(colon + 1).trim();
    if (!/^\d+$/.test(portText)) {
        throw invalid('BBjServices starts no DAP server with that value; ' + EXPECTED);
    }
    const port = Number(portText);
    if (port < 1 || port > 65535) {
        throw invalid('the port must be 1 to 65535; ' + EXPECTED);
    }
    if (!isLiteralLoopback(host)) {
        throw invalid('BBjServices starts no DAP server with that value: the host must be a loopback address (127.0.0.1, ::1 or localhost); ' + EXPECTED);
    }
    return port;
}

/**
 * One property from the text of a java.util.Properties file, with Java's rules
 * (`properties-file`, as the language server reads BBj.properties): `127.0.0.1\:4711`
 * is `127.0.0.1:4711`.
 */
export function readProperty(text: string, key: string): string | undefined {
    const value = getProperties(text)[key];
    return value === undefined ? undefined : value.trim();
}

/** The DAP port of the BBjServices in bbjHome, or a LaunchError saying what to do. */
export function dapPort(bbjHome: string): number {
    const file = path.join(bbjHome, 'cfg', 'BBj.properties');
    let text: string;
    try {
        text = fs.readFileSync(file, 'latin1');
    } catch (e) {
        throw new LaunchError('Cannot read ' + file + ': ' + errorCode(e));
    }
    const value = readProperty(text, ADDRESS_PROPERTY);
    if (!value) {
        // Same text as IntelliJ, plus one sentence for a BBj that has no DAP server at all
        // (decisions.md 2026-12-07, decision 2).
        throw new LaunchError('BBjServices has no DAP server switched on. Set ' + ADDRESS_PROPERTY
            + '=127.0.0.1:4711:true in ' + file + ' and restart BBjServices.'
            + ' Debugging needs BBj 27.00 or later with the installer feature BBj Language/Debug Servers.');
    }
    return parseAddress(value);
}

/**
 * Without `<BBj home>/.lib/bbjds` BBjServices starts no DAP server (BBjDapWrapper.start logs
 * "BBj DAP server not installed"); `deployJars` deletes that folder. Checked only when the
 * server is not reachable, so a working setup is never second-guessed. Same text as IntelliJ.
 */
export function requireDapServerInstalled(bbjHome: string): void {
    const dir = path.join(bbjHome, '.lib', 'bbjds');
    if (!fs.existsSync(dir)) {
        throw new LaunchError('The BBj DAP server is not installed: ' + dir + ' is missing.'
            + ' Install BBj 27.00 or later with the installer feature BBj Language/Debug Servers (Development Environment) and restart BBjServices.');
    }
}

/**
 * The launch secret BBjServices writes at each start. Read only here (a later EM token
 * changes only this function); never logged or shown.
 */
export function readSecret(bbjHome: string): string {
    const file = path.join(bbjHome, 'cfg', 'dap-server.secret');
    let secret: string;
    try {
        secret = fs.readFileSync(file, 'utf8').trim();
    } catch (e) {
        const code = (e as NodeJS.ErrnoException).code;
        if (code === 'ENOENT') {
            throw new LaunchError(file + ' does not exist. BBjServices writes it when it starts its DAP server; is this the BBj home of the running BBjServices?');
        }
        if (code === 'EACCES' || code === 'EPERM') {
            throw new LaunchError('Cannot read ' + file + ': BBjServices runs as another user. Only that user may debug through it.');
        }
        throw new LaunchError('Cannot read ' + file + ': ' + errorCode(e));
    }
    if (!secret) {
        throw new LaunchError('Cannot read ' + file + ': it is empty');
    }
    return secret;
}

/**
 * The BBj home: the launch's `bbjHome`, else the `bbj.home` setting; it must exist. With
 * neither, {@link BbjHomeNotSetError} (Run's message). No `~/bbx` fallback.
 */
export function resolveBbjHome(configured: unknown, setting: unknown): string {
    const home = nonEmpty(configured) ?? nonEmpty(setting);
    if (!home) {
        throw new BbjHomeNotSetError();
    }
    if (!fs.existsSync(home) || !fs.statSync(home).isDirectory()) {
        throw new LaunchError('BBj home does not exist: ' + home + ' (set "bbj.home", or "bbjHome" in launch.json).');
    }
    return home;
}

/**
 * The config file when launch.json gives none: Run's resolved path
 * (`getActiveConfigPath()`) minus the `--` sentinel; with none, Run's message.
 */
export function defaultConfig(activeConfigPath: string | undefined): string {
    const p = activeConfigPath === EM_CONFIG_SENTINEL ? '' : (activeConfigPath ?? '');
    if (!p) {
        throw new LaunchError(NO_CONFIG_PATH_MESSAGE);
    }
    return p;
}

/** One connect attempt to 127.0.0.1:port, closed at once. */
export function isReachable(port: number, timeoutMs = 2000): Promise<boolean> {
    return new Promise(resolve => {
        const s = net.connect({ host: '127.0.0.1', port });
        const done = (ok: boolean) => { s.destroy(); resolve(ok); };
        s.setTimeout(timeoutMs, () => done(false));
        s.once('connect', () => done(true));
        s.once('error', () => done(false));
    });
}

/** The host of a DWC/BUI app URL when it is not this machine (the token would go there), else null. */
export function remoteHost(appUrl: string): string | null {
    let host: string;
    try {
        host = new URL(appUrl.trim()).hostname;
    } catch {
        return appUrl.trim();
    }
    if (!host) {
        return appUrl.trim();
    }
    return isLiteralLoopback(host) ? null : host;
}

/**
 * The URL the browser opens for a DWC/BUI session: the app URL with `bbjdebug=<token>`
 * (`?` or `&`, whether the URL has a query already). A `#fragment` stays at the end
 * (IntelliJ `BbjDebugLaunch.browserUrl`).
 */
export function browserUrl(appUrl: string, debugToken: string): string {
    let url = appUrl.trim();
    let fragment = '';
    const hash = url.indexOf('#');
    if (hash >= 0) {
        fragment = url.slice(hash);
        url = url.slice(0, hash);
    }
    return url + (url.includes('?') ? '&' : '?') + 'bbjdebug=' + debugToken + fragment;
}

/** The launch.json attributes this module reads or fills in. */
export interface BbjLaunchConfig {
    type?: string;
    request?: string;
    name?: string;
    program?: unknown;
    cwd?: unknown;
    config?: unknown;
    classpath?: unknown;
    bbjHome?: unknown;
    port?: unknown;
    client?: unknown;
    url?: unknown;
    secret?: string;
    debugToken?: string;
    [key: string]: unknown;
}

/** A launch whose program the browser starts: DWC or BUI. */
export function isWeb(config: BbjLaunchConfig): boolean {
    return config.client === 'dwc' || config.client === 'bui';
}

/** What {@link prepareLaunch} needs from the host. */
export interface PrepareLaunchDeps {
    /** The `bbj.home` setting. */
    homeSetting: string | undefined;
    /** Run's config path: `getActiveConfigPath()` (`config-path-cache.ts`). */
    activeConfigPath: () => string | undefined;
    /** The `bbj.classpath` setting, which Run As BBj Program passes as `bbj -CP<name>`. */
    classpathSetting?: string;
    /** Run's working directory for the program (`runWorkingDir`). */
    workingDir: (program: string) => string;
    /** Asks before the debug token goes to a host that is not this machine; true to go on. */
    confirmRemote: (host: string, url: string) => Promise<boolean>;
    isReachable?: (port: number) => Promise<boolean>;
    randomUUID: () => string;
}

/**
 * Everything a launch needs before VS Code connects, in the same order and with the same
 * messages as the IntelliJ plugin. Returns undefined when the user cancels; throws
 * {@link LaunchError} with the message to show.
 */
export async function prepareLaunch(config: BbjLaunchConfig, deps: PrepareLaunchDeps): Promise<BbjLaunchConfig | undefined> {
    const web = isWeb(config);
    // DWC or BUI: the browser starts the program, not the server. The token ties this debug
    // session to the one browser session opened with ?bbjdebug=<token>.
    if (web) {
        if (typeof config.url !== 'string' || !/^https?:\/\//.test(config.url)) {
            throw new LaunchError('a "' + String(config.client) + '" launch needs "url", the app\'s URL from Enterprise Manager, for example http://localhost:8888/webapp/myapp (DWC) or http://localhost:8888/apps/myapp (BUI).');
        }
        const host = remoteHost(config.url);
        if (host && !(await deps.confirmRemote(host, config.url))) {
            return undefined;
        }
    }
    const home = resolveBbjHome(config.bbjHome, deps.homeSetting);
    // "port" in launch.json overrides; otherwise the address BBjServices uses.
    const port = config.port !== undefined ? Number(config.port) : dapPort(home);
    if (!(await (deps.isReachable ?? isReachable)(port))) {
        requireDapServerInstalled(home);
        throw new LaunchError('The BBj DAP server is not reachable at 127.0.0.1:' + port + '. Is BBjServices running (with ' + ADDRESS_PROPERTY + ' set)?');
    }
    config.port = port;
    config.secret = readSecret(home);
    // Defaults as Run As BBj Program; a DWC/BUI program gets neither (the browser starts it).
    if (!web && typeof config.program === 'string') {
        if (!config.cwd) {
            config.cwd = deps.workingDir(config.program);
        }
        if (!config.config) {
            config.config = defaultConfig(deps.activeConfigPath());
        }
        // As Run: the bbj.classpath setting, unless launch.json names one ("" for none).
        // "--" is EM Config's "not configured", as in Run's stripSentinel.
        if (config.classpath === undefined) {
            const cp = deps.classpathSetting?.trim();
            if (cp && cp !== '--') {
                config.classpath = cp;
            }
        }
    }
    if (web) {
        config.debugToken = deps.randomUUID();
    }
    return config;
}

function nonEmpty(v: unknown): string | undefined {
    return typeof v === 'string' && v.trim() !== '' ? v : undefined;
}

function errorCode(e: unknown): string {
    const err = e as NodeJS.ErrnoException;
    return err.code || err.message || String(e);
}
