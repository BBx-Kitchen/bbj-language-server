import * as fs from 'fs';
import * as path from 'path';
import { describe, expect, test } from 'vitest';

/** The debugger contributions in the real package.json. */
interface Debugger {
    type: string;
    label: string;
    languages: string[];
    configurationAttributes: { launch: { properties: Record<string, { markdownDescription?: string }> } };
    initialConfigurations: Array<Record<string, unknown>>;
    configurationSnippets: Array<{ label: string; body: Record<string, unknown> }>;
}

const packageJson = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf-8')) as {
    version: string;
    activationEvents: string[];
    contributes: {
        commands: Array<{ command: string; title: string }>;
        keybindings: Array<{ command: string }>;
        menus: Record<string, Array<{ command: string; when?: string; group?: string }>>;
        breakpoints: Array<{ language: string }>;
        debuggers: Debugger[];
    };
};
const { contributes } = packageJson;
const debuggers = contributes.debuggers;
const bbj = debuggers[0];
const launchProperties = bbj.configurationAttributes.launch.properties;

/** launch.json attributes VS Code itself owns; every other snippet key must be in the schema. */
const VS_CODE_ATTRIBUTES = new Set(['type', 'request', 'name']);

describe('debug manifest', () => {
    test('one debugger, type bbj everywhere, for the bbj language', () => {
        expect(debuggers).toHaveLength(1);
        expect(bbj.type).toBe('bbj');
        expect(bbj.label).toBe('BBj');
        expect(bbj.languages).toEqual(['bbj']);
        for (const c of [...bbj.initialConfigurations, ...bbj.configurationSnippets.map(s => s.body)]) {
            expect(c.type).toBe('bbj');
            expect(c.request).toBe('launch');
        }
        expect(JSON.stringify(contributes)).not.toContain('bbj-dap');
    });

    test('breakpoints in bbj files; activation on onDebugResolve:bbj', () => {
        expect(contributes.breakpoints).toEqual([{ language: 'bbj' }]);
        expect(packageJson.activationEvents).toContain('onDebugResolve:bbj');
    });

    test('every launch property has a markdownDescription', () => {
        for (const [name, prop] of Object.entries(launchProperties)) {
            expect(prop.markdownDescription, name).toBeTruthy();
        }
    });

    test('every snippet and initial configuration key is a launch property', () => {
        for (const c of [...bbj.initialConfigurations, ...bbj.configurationSnippets.map(s => s.body)]) {
            for (const key of Object.keys(c)) {
                if (!VS_CODE_ATTRIBUTES.has(key)) {
                    expect(launchProperties, key).toHaveProperty(key);
                }
            }
        }
    });

    test('snippets are labelled "BBj: ..." and none says prototype; no ~/bbx default', () => {
        for (const s of bbj.configurationSnippets) {
            expect(s.label).toMatch(/^BBj: /);
        }
        expect(JSON.stringify(bbj)).not.toMatch(/prototype/i);
        expect(JSON.stringify(bbj)).not.toContain('~/bbx');
    });

    test('Debug As BBj Program: contributed, in the menus next to Run, no keybinding', () => {
        expect(contributes.commands.find(c => c.command === 'bbj.debugProgram')?.title).toBe('Debug As BBj Program');
        expect(contributes.keybindings.filter(k => k.command === 'bbj.debugProgram')).toEqual([]);
        for (const menu of ['editor/context', 'explorer/context']) {
            const entry = contributes.menus[menu].find(e => e.command === 'bbj.debugProgram');
            expect(entry?.group, menu).toBe(contributes.menus[menu].find(e => e.command === 'bbj.run')?.group);
            expect(entry?.when, menu).toBe('resourceLangId == bbj && resourceExtname != .bbjt');
        }
        expect(contributes.menus['editor/title/run'].map(e => e.command)).toEqual(['bbj.debugProgram']);
    });
});
