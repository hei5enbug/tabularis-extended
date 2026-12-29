import {afterEach, beforeEach, describe, it, expect, vi} from 'vitest';
import {render, act, waitFor} from '@testing-library/react';
import {useContext} from 'react';
import {PluginSlotProvider} from '@/contexts/PluginSlotProvider';
import {PluginSlotContext} from '@/contexts/PluginSlotContext';
import {SettingsContext, DEFAULT_SETTINGS} from '@/contexts/SettingsContext';
import type {PluginSlotRegistryType} from '@/contexts/PluginSlotContext';
import type {SlotContribution, SlotComponentProps} from '@/types/pluginSlots';
import {runBlobScripts} from '../support/blobScripts';

const clientMock = vi.hoisted(() => ({
    call: vi.fn(),
    readPluginAsset: vi.fn(),
}));
const driverMock = vi.hoisted(() => ({installedPlugins: [] as {id: string}[]}));

vi.mock('@/hooks/useDrivers', () => ({useDrivers: () => driverMock}));

vi.mock('@/hooks/useTabularisClient', () => ({
    useTabularisClient: () => clientMock,
}));

vi.mock('i18next', () => ({
    default: {
        language: 'en',
        hasResourceBundle: vi.fn().mockReturnValue(false),
        addResourceBundle: vi.fn(),
    },
}));

const TestComponent = ({context: _ctx, pluginId}: SlotComponentProps) => (
    <span data-testid="slot-component">{pluginId}</span>
);

function RegistryConsumer({onRegistry}: {onRegistry: (r: PluginSlotRegistryType) => void}) {
    const registry = useContext(PluginSlotContext);
    if (registry) onRegistry(registry);
    return null;
}

const settingsValue = {
    settings: DEFAULT_SETTINGS,
    updateSetting: () => {},
    isLoading: false,
};

const renderWithSettings = (ui: React.ReactNode, value = settingsValue) =>
    render(<SettingsContext.Provider value={value}>{ui}</SettingsContext.Provider>);

describe('PluginSlotProvider', () => {
    let stopScripts: () => void;
    beforeEach(() => {
        vi.clearAllMocks();
        driverMock.installedPlugins = [];
        stopScripts = runBlobScripts();
    });
    afterEach(() => stopScripts());
    it('loads installed extensions when the enabled preference is absent', async () => {
        driverMock.installedPlugins = [{id: 'example-plugin'}];
        clientMock.call.mockResolvedValue({
            id: 'example-plugin',
            ui_extensions: [{slot: 'sidebar.footer.actions', module: 'ui/index.js'}],
        });
        clientMock.readPluginAsset.mockRejectedValue(new Error('missing locale'));
        let registry: PluginSlotRegistryType | undefined;
        renderWithSettings(
            <PluginSlotProvider>
                <RegistryConsumer
                    onRegistry={(value) => {
                        registry = value;
                    }}
                />
            </PluginSlotProvider>,
            {...settingsValue, settings: {...DEFAULT_SETTINGS, activeExternalDrivers: undefined}},
        );
        await waitFor(() => expect(registry?.contributions).toHaveLength(1));
    });
    it('should provide a registry with no contributions initially', () => {
        let registry: PluginSlotRegistryType | undefined;

        renderWithSettings(
            <PluginSlotProvider>
                <RegistryConsumer
                    onRegistry={(r) => {
                        registry = r;
                    }}
                />
            </PluginSlotProvider>,
        );

        expect(registry).toBeDefined();
        expect(registry!.contributions).toHaveLength(0);
    });

    it('should register compatible UI bundles without evaluating them in the host', async () => {
        let registry: PluginSlotRegistryType | undefined;
        clientMock.call.mockResolvedValue({
            id: 'example-plugin',
            name: 'Example Plugin',
            version: '1.0.0',
            description: 'Fixture',
            default_port: null,
            capabilities: {},
            ui_extensions: [
                {
                    slot: 'sidebar.footer.actions',
                    module: 'ui/index.js',
                    api_version: '0.4.2',
                },
            ],
        });
        clientMock.readPluginAsset.mockRejectedValue(new Error('missing locale'));
        const activeSettings = {
            ...settingsValue,
            settings: {
                ...DEFAULT_SETTINGS,
                activeExternalDrivers: ['example-plugin'],
            },
        };

        renderWithSettings(
            <PluginSlotProvider>
                <RegistryConsumer
                    onRegistry={(value) => {
                        registry = value;
                    }}
                />
            </PluginSlotProvider>,
            activeSettings,
        );

        await waitFor(() => expect(registry?.contributions).toHaveLength(1));
        expect(clientMock.readPluginAsset).not.toHaveBeenCalledWith(
            'example-plugin',
            'ui/index.js',
        );
    });

    // Fork-owned bundles run in the main window, whose plugin API stays at 0.2.
    it('메인 창에서 도는 fork 확장은 API 0.2.0 번들도 등록된다', async () => {
        // given
        let registry: PluginSlotRegistryType | undefined;
        clientMock.call.mockResolvedValue({
            id: 'spatial',
            name: 'Spatial',
            version: '0.1.0',
            description: 'Fixture',
            default_port: null,
            capabilities: {},
            ui_extensions: [
                {
                    slot: 'data-grid.toolbar.actions',
                    module: 'ui/index.js',
                    api_version: '0.2.0',
                },
            ],
        });
        clientMock.readPluginAsset.mockResolvedValue(
            'var __tabularis_plugin__ = function SpatialFixture() { return null; };',
        );
        const activeSettings = {
            ...settingsValue,
            settings: {...DEFAULT_SETTINGS, activeExternalDrivers: ['spatial']},
        };
        // when
        renderWithSettings(
            <PluginSlotProvider>
                <RegistryConsumer
                    onRegistry={(value) => {
                        registry = value;
                    }}
                />
            </PluginSlotProvider>,
            activeSettings,
        );
        // then
        await waitFor(() => expect(registry?.contributions).toHaveLength(1));
        expect(registry!.contributions[0].component.name).toBe('SpatialFixture');
    });

    // Catches the host's 0.2 check rejecting a bundle scaffolded for the 0.4 sandbox guest.
    it('sandbox guest API 0.4.0용 번들은 sandbox 슬롯으로 등록된다', async () => {
        // given
        let registry: PluginSlotRegistryType | undefined;
        clientMock.call.mockResolvedValue({
            id: 'scaffolded-plugin',
            name: 'Scaffolded Plugin',
            version: '1.0.0',
            description: 'Fixture',
            default_port: null,
            capabilities: {},
            ui_extensions: [
                {
                    slot: 'sidebar.footer.actions',
                    module: 'ui/index.js',
                    api_version: '0.4.0',
                },
            ],
        });
        clientMock.readPluginAsset.mockRejectedValue(new Error('missing locale'));
        const activeSettings = {
            ...settingsValue,
            settings: {
                ...DEFAULT_SETTINGS,
                activeExternalDrivers: ['scaffolded-plugin'],
            },
        };
        // when
        renderWithSettings(
            <PluginSlotProvider>
                <RegistryConsumer
                    onRegistry={(value) => {
                        registry = value;
                    }}
                />
            </PluginSlotProvider>,
            activeSettings,
        );
        // then
        await waitFor(() => expect(registry?.contributions).toHaveLength(1));
        expect(clientMock.readPluginAsset).not.toHaveBeenCalledWith(
            'scaffolded-plugin',
            'ui/index.js',
        );
    });

    it('should skip bundles that require an incompatible plugin API', async () => {
        let registry: PluginSlotRegistryType | undefined;
        clientMock.call.mockResolvedValue({
            id: 'future-plugin',
            name: 'Future Plugin',
            version: '1.0.0',
            description: 'Fixture',
            default_port: null,
            capabilities: {},
            ui_extensions: [
                {
                    slot: 'sidebar.footer.actions',
                    module: 'ui/index.js',
                    api_version: '0.3.0',
                },
            ],
        });
        clientMock.readPluginAsset.mockRejectedValue(new Error('missing locale'));
        const activeSettings = {
            ...settingsValue,
            settings: {
                ...DEFAULT_SETTINGS,
                activeExternalDrivers: ['future-plugin'],
            },
        };

        renderWithSettings(
            <PluginSlotProvider>
                <RegistryConsumer
                    onRegistry={(value) => {
                        registry = value;
                    }}
                />
            </PluginSlotProvider>,
            activeSettings,
        );

        await waitFor(() => expect(clientMock.call).toHaveBeenCalledOnce());
        expect(registry?.contributions).toHaveLength(0);
        expect(clientMock.readPluginAsset).not.toHaveBeenCalledWith('future-plugin', 'ui/index.js');
    });

    it('should register and unregister a contribution', () => {
        let registry: PluginSlotRegistryType | undefined;

        const {rerender} = renderWithSettings(
            <PluginSlotProvider>
                <RegistryConsumer
                    onRegistry={(r) => {
                        registry = r;
                    }}
                />
            </PluginSlotProvider>,
        );

        const contribution: SlotContribution = {
            pluginId: 'test-plugin',
            slot: 'sidebar.footer.actions',
            component: TestComponent,
            order: 50,
        };

        let unregister: (() => void) | undefined;
        act(() => {
            unregister = registry!.register(contribution);
        });

        rerender(
            <SettingsContext.Provider value={settingsValue}>
                <PluginSlotProvider>
                    <RegistryConsumer
                        onRegistry={(r) => {
                            registry = r;
                        }}
                    />
                </PluginSlotProvider>
            </SettingsContext.Provider>,
        );

        expect(registry!.contributions).toHaveLength(1);

        act(() => {
            unregister!();
        });

        rerender(
            <SettingsContext.Provider value={settingsValue}>
                <PluginSlotProvider>
                    <RegistryConsumer
                        onRegistry={(r) => {
                            registry = r;
                        }}
                    />
                </PluginSlotProvider>
            </SettingsContext.Provider>,
        );

        expect(registry!.contributions).toHaveLength(0);
    });

    it('should getSlotContributions filtered by slot name and sorted by order', () => {
        let registry: PluginSlotRegistryType | undefined;

        const {rerender} = renderWithSettings(
            <PluginSlotProvider>
                <RegistryConsumer
                    onRegistry={(r) => {
                        registry = r;
                    }}
                />
            </PluginSlotProvider>,
        );

        act(() => {
            registry!.registerAll([
                {
                    pluginId: 'b',
                    slot: 'sidebar.footer.actions',
                    component: TestComponent,
                    order: 200,
                },
                {
                    pluginId: 'a',
                    slot: 'sidebar.footer.actions',
                    component: TestComponent,
                    order: 10,
                },
                {
                    pluginId: 'c',
                    slot: 'data-grid.toolbar.actions',
                    component: TestComponent,
                    order: 100,
                },
            ]);
        });

        rerender(
            <SettingsContext.Provider value={settingsValue}>
                <PluginSlotProvider>
                    <RegistryConsumer
                        onRegistry={(r) => {
                            registry = r;
                        }}
                    />
                </PluginSlotProvider>
            </SettingsContext.Provider>,
        );

        const sidebarSlots = registry!.getSlotContributions('sidebar.footer.actions', {});
        expect(sidebarSlots).toHaveLength(2);
        expect(sidebarSlots[0].pluginId).toBe('a'); // order 10 first
        expect(sidebarSlots[1].pluginId).toBe('b'); // order 200 second

        const toolbarSlots = registry!.getSlotContributions('data-grid.toolbar.actions', {});
        expect(toolbarSlots).toHaveLength(1);
        expect(toolbarSlots[0].pluginId).toBe('c');
    });

    it('should filter contributions by when predicate', () => {
        let registry: PluginSlotRegistryType | undefined;

        const {rerender} = renderWithSettings(
            <PluginSlotProvider>
                <RegistryConsumer
                    onRegistry={(r) => {
                        registry = r;
                    }}
                />
            </PluginSlotProvider>,
        );

        act(() => {
            registry!.registerAll([
                {
                    pluginId: 'postgres-only',
                    slot: 'sidebar.footer.actions',
                    component: TestComponent,
                    when: (ctx) => ctx.driver === 'postgres',
                },
                {
                    pluginId: 'always',
                    slot: 'sidebar.footer.actions',
                    component: TestComponent,
                },
            ]);
        });

        rerender(
            <SettingsContext.Provider value={settingsValue}>
                <PluginSlotProvider>
                    <RegistryConsumer
                        onRegistry={(r) => {
                            registry = r;
                        }}
                    />
                </PluginSlotProvider>
            </SettingsContext.Provider>,
        );

        const withPostgres = registry!.getSlotContributions('sidebar.footer.actions', {
            driver: 'postgres',
        });
        expect(withPostgres).toHaveLength(2);

        const withMysql = registry!.getSlotContributions('sidebar.footer.actions', {
            driver: 'mysql',
        });
        expect(withMysql).toHaveLength(1);
        expect(withMysql[0].pluginId).toBe('always');
    });

    it('should registerAll and unregister all at once', () => {
        let registry: PluginSlotRegistryType | undefined;

        const {rerender} = renderWithSettings(
            <PluginSlotProvider>
                <RegistryConsumer
                    onRegistry={(r) => {
                        registry = r;
                    }}
                />
            </PluginSlotProvider>,
        );

        let unregisterAll: (() => void) | undefined;
        act(() => {
            unregisterAll = registry!.registerAll([
                {pluginId: 'a', slot: 'sidebar.footer.actions', component: TestComponent},
                {pluginId: 'b', slot: 'sidebar.footer.actions', component: TestComponent},
            ]);
        });

        rerender(
            <SettingsContext.Provider value={settingsValue}>
                <PluginSlotProvider>
                    <RegistryConsumer
                        onRegistry={(r) => {
                            registry = r;
                        }}
                    />
                </PluginSlotProvider>
            </SettingsContext.Provider>,
        );

        expect(registry!.contributions).toHaveLength(2);

        act(() => {
            unregisterAll!();
        });

        rerender(
            <SettingsContext.Provider value={settingsValue}>
                <PluginSlotProvider>
                    <RegistryConsumer
                        onRegistry={(r) => {
                            registry = r;
                        }}
                    />
                </PluginSlotProvider>
            </SettingsContext.Provider>,
        );

        expect(registry!.contributions).toHaveLength(0);
    });
});
