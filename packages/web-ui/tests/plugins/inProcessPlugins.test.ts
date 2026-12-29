import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import type {TabularisClient} from '@/api/client';
import {loadInProcessComponent} from '@/plugins/inProcessPlugins';

const host = window as unknown as Record<string, unknown>;
const clientWith = (source: string) =>
    ({readPluginAsset: vi.fn(async () => source)}) as unknown as TabularisClient;

describe('loadInProcessComponent', () => {
    const scripts: HTMLScriptElement[] = [];
    let running = 0;
    let maxRunning = 0;
    let outcome: (script: HTMLScriptElement) => void;

    beforeEach(() => {
        scripts.length = 0;
        running = 0;
        maxRunning = 0;
        vi.stubGlobal('URL', {
            createObjectURL: vi.fn(() => `blob:plugin-${scripts.length}`),
            revokeObjectURL: vi.fn(),
        });
        vi.spyOn(document.head, 'append').mockImplementation((...nodes) => {
            const script = nodes[0] as HTMLScriptElement;
            scripts.push(script);
            running += 1;
            maxRunning = Math.max(maxRunning, running);
            setTimeout(() => {
                running -= 1;
                outcome(script);
            }, 0);
        });
    });

    afterEach(() => {
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
        delete host.__tabularis_plugin__;
    });

    it('runs the bundle from a blob script, because the app CSP refuses string evaluation', async () => {
        const component = () => null;
        const evaluate = vi.fn(() => {
            throw new EvalError('unsafe-eval is not allowed');
        });
        vi.stubGlobal('Function', evaluate);
        outcome = (script) => {
            host.__tabularis_plugin__ = {default: component};
            script.onload?.(new Event('load'));
        };

        const loaded = await loadInProcessComponent(clientWith('bundle'), 'spatial', 'index.js');

        expect(loaded).toBe(component);
        expect(evaluate).not.toHaveBeenCalled();
        expect(scripts[0].src).toBe('blob:plugin-0');
        expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:plugin-0');
        expect(host.__tabularis_plugin__).toBeUndefined();
    });

    it('keeps two bundles that share one global name apart', async () => {
        const components = [() => null, () => null];
        outcome = (script) => {
            host.__tabularis_plugin__ = components[scripts.indexOf(script)];
            script.onload?.(new Event('load'));
        };

        const loaded = await Promise.all([
            loadInProcessComponent(clientWith('a'), 'spatial', 'index.js'),
            loadInProcessComponent(clientWith('b'), 'cosmos-nosql', 'index.js'),
        ]);

        expect(loaded).toEqual(components);
        expect(maxRunning).toBe(1);
    });

    it('rejects when the script is refused and still loads the next plugin', async () => {
        const component = () => null;
        outcome = (script) => {
            if (scripts.length === 1) {
                script.onerror?.(new Event('error'));
                return;
            }
            host.__tabularis_plugin__ = component;
            script.onload?.(new Event('load'));
        };

        const refused = loadInProcessComponent(clientWith('a'), 'spatial', 'index.js');
        const next = loadInProcessComponent(clientWith('b'), 'cosmos-nosql', 'index.js');

        await expect(refused).rejects.toThrow('spatial');
        await expect(next).resolves.toBe(component);
    });
});
