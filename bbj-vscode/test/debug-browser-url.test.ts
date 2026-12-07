import { describe, expect, test } from 'vitest';
import { browserUrl } from '../src/debug/launch.js';

const TOKEN = '0f8e2c1a-1111-2222-3333-444455556666';

// Same cases as IntelliJ's BbjDebugLaunchTest.
describe('debug browserUrl', () => {
    test('a URL without a query gets ?bbjdebug=, trimmed', () => {
        expect(browserUrl('http://localhost:8888/webapp/hello', TOKEN)).toBe('http://localhost:8888/webapp/hello?bbjdebug=' + TOKEN);
        expect(browserUrl(' http://localhost:8888/apps/hello ', TOKEN)).toBe('http://localhost:8888/apps/hello?bbjdebug=' + TOKEN);
    });

    test('a URL with a query gets &bbjdebug=; a #fragment stays last', () => {
        expect(browserUrl('http://h/webapp/hello?lang=de', TOKEN)).toBe('http://h/webapp/hello?lang=de&bbjdebug=' + TOKEN);
        expect(browserUrl('http://h/webapp/hello#top', TOKEN)).toBe('http://h/webapp/hello?bbjdebug=' + TOKEN + '#top');
        expect(browserUrl('http://h/webapp/hello?lang=de#top', TOKEN)).toBe('http://h/webapp/hello?lang=de&bbjdebug=' + TOKEN + '#top');
    });
});
