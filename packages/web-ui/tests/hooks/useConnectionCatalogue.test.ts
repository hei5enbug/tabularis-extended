import {act, renderHook, waitFor} from '@testing-library/react';
import {afterEach, describe, expect, it, vi} from 'vitest';
import {invoke} from '@tauri-apps/api/core';
import {useConnectionCatalogue} from '@/hooks/useConnectionCatalogue';

vi.mock('@/hooks/useTabularisClient', () => import('../support/tauriBackedHooks'));
vi.mock('@/hooks/usePlatformCapabilities', () => import('../support/tauriBackedHooks'));
const registeredDrivers = vi.hoisted(() => ({current: [] as unknown[]}));
vi.mock('@/hooks/useDrivers', () => ({
    useDrivers: () => ({allDrivers: registeredDrivers.current}),
}));
vi.mock('@/hooks/useSettings', () => ({useSettings: () => ({settings: {}})}));

describe('useConnectionCatalogue', () => {
    it('does not fetch for a passive reader, shares active readers, and refreshes all readers', async () => {
        vi.mocked(invoke).mockResolvedValue([]);
        const passive = renderHook(() => useConnectionCatalogue(false));
        expect(invoke).not.toHaveBeenCalled();
        const first = renderHook(() => useConnectionCatalogue());
        const second = renderHook(() => useConnectionCatalogue());
        await waitFor(() => expect(first.result.current.loading).toBe(false));
        expect(second.result.current.loading).toBe(false);
        expect(invoke).toHaveBeenCalledExactlyOnceWith('fetch_plugin_registry');
        vi.mocked(invoke).mockRejectedValueOnce(new Error('offline'));
        await act(async () => {
            await first.result.current.refresh();
        });
        await waitFor(() => expect(passive.result.current.registryOffline).toBe(true));
        expect(second.result.current.registryOffline).toBe(true);
        expect(invoke).toHaveBeenCalledTimes(2);
    });
});

describe('useConnectionCatalogue kind filter', () => {
    it('lists only driver plugins in the connection catalogue', async () => {
        const entry = (id: string, kind?: string) => ({
            id,
            name: id,
            description: '',
            author: '',
            homepage: '',
            latest_version: '1.0.0',
            releases: [],
            installed_version: null,
            update_available: false,
            platform_supported: true,
            kind,
        });
        vi.mocked(invoke).mockResolvedValue([
            entry('oracle', 'driver'),
            entry('legacy-driver'),
            entry('nord-theme', 'theme'),
        ]);
        const {result} = renderHook(() => useConnectionCatalogue());
        await act(async () => {
            await result.current.refresh();
        });
        await waitFor(() => expect(result.current.groups.length).toBe(2));
        const slugs = result.current.groups.flatMap((g) => g.drivers.map((d) => d.slug));
        expect(slugs).toEqual(expect.arrayContaining(['oracle', 'legacy-driver']));
        expect(slugs).not.toContain('nord-theme');
        expect(result.current.registry).toHaveLength(3);
    });
});

describe('useConnectionCatalogue local drivers', () => {
    afterEach(() => {
        registeredDrivers.current = [];
    });

    it('offers an installed local driver next to a registry driver of the same engine', async () => {
        // given
        const driver = (id: string, name: string) => ({
            id,
            name,
            version: '1.0.0',
            description: '',
            default_port: 5432,
            engine: 'postgresql',
            paradigms: ['relational'],
            capabilities: {},
        });
        registeredDrivers.current = [
            driver('postgresql', 'PostgreSQL'),
            driver('postgresql-plus', 'PostgreSQL Plus'),
        ];
        vi.mocked(invoke).mockResolvedValue([
            {
                ...driver('postgresql', 'PostgreSQL'),
                author: '',
                homepage: '',
                latest_version: '1.0.0',
                releases: [],
                installed_version: '1.0.0',
                update_available: false,
                platform_supported: true,
                kind: 'driver',
            },
        ]);
        const {result} = renderHook(() => useConnectionCatalogue());

        // when
        await act(async () => {
            await result.current.refresh();
        });

        // then
        await waitFor(() => expect(result.current.registry).toHaveLength(1));
        expect(result.current.groups).toHaveLength(1);
        expect(result.current.groups[0].drivers.map((d) => d.slug)).toEqual([
            'postgresql',
            'postgresql-plus',
        ]);
    });
});
