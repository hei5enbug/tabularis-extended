import {describe, expect, it} from 'vitest';

const locales = import.meta.glob<Record<string, unknown>>('../../src/i18n/locales/*.json', {
    eager: true,
    import: 'default',
});

// Text saved through a single-byte encoding keeps "?" where a letter was.
const LOST_LETTER =
    /\?\?|[\p{Script=Latin}\p{Script=Cyrillic}]\?[\p{Script=Latin}\p{Script=Cyrillic}]|^\?/u;

function damaged(value: unknown, path: string): string[] {
    if (typeof value === 'string') return LOST_LETTER.test(value) ? [`${path}: ${value}`] : [];
    if (value === null || typeof value !== 'object') return [];
    return Object.entries(value).flatMap(([key, child]) => damaged(child, `${path}.${key}`));
}

describe('bundled locale text', () => {
    it.each(Object.entries(locales))('%s keeps its non-ASCII letters', (file, dictionary) => {
        expect(damaged(dictionary, file)).toEqual([]);
    });
});
