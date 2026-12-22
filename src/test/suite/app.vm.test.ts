import * as assert from 'assert';
import * as vscode from 'vscode';
import * as sinon from 'sinon';
import { AppViewModel } from '../../view-model/app.vm';
import { QuotaStrategyManager } from '../../model/strategy';
import { ConfigManager, IConfigReader } from '../../shared/config/config_manager';
import type { IQuotaService, ICacheService, IStorageService, IAutomationService, AutomationStatus, IContextService, ConversationContext } from '../../model/services/interfaces';
import type { QuotaSnapshot } from '../../model/types/entities';

// Mock Automation Service
const defaultMockAutomationService: IAutomationService = {
    start: () => { },
    stop: () => { },
    updateInterval: () => { },
    setAcceptTerminalCommands: () => { },
    getStatus: () => ({ running: false, commandCount: null, cdp: 'unknown', lastAction: null }),
    onStatusChange: () => { }
};

const defaultMockContextService: IContextService = {
    setServerInfo: () => { },
    fetchContext: async () => null
};

// Mock Config Reader (reused)
class MockConfigReader implements IConfigReader {
    private values: Map<string, any> = new Map();
    get<T>(key: string, defaultValue: T): T {
        return this.values.has(key) ? this.values.get(key) as T : defaultValue;
    }
    set(key: string, value: any) { this.values.set(key, value); }
}

// Mock Dependencies Defaults
const defaultMockQuotaService: IQuotaService = {
    fetchQuota: async () => null,
    onUpdate: () => { },
    onError: () => { }
};

const defaultMockCacheService: ICacheService = {
    getCacheInfo: async () => ({
        totalSize: 1024,
        brainSize: 512,
        conversationsSize: 512,
        brainTasks: [],
        codeContexts: []
    }),
    getTaskFiles: async () => [],
    getContextFiles: async () => [],
    getBrainTasks: async () => [],
    getCodeContexts: async () => [],
    deleteTask: async () => { },
    deleteContext: async () => { },
    deleteFile: async () => { },
    getCleanPlan: async (keepCount = 5) => ({ keepCount, tasks: [], orphanConversations: [], conversationFileCount: 0, totalBytes: 0 }),
    executeCleanPlan: async () => ({ deletedCount: 0, deletedConversationCount: 0, freedBytes: 0, failedCount: 0 }),
    cleanCache: async () => ({ deletedCount: 0, deletedConversationCount: 0, freedBytes: 0, failedCount: 0 })
};

const defaultMockStorageService: IStorageService = {
    recordQuotaPoint: async () => { },
    calculateUsageBuckets: () => [],
    getLatestResetTime: () => null,
    getDailyConsumption: () => [],
    setLastViewState: async () => { },
    getLastViewState: () => null,
    setLastSnapshot: async () => { },
    getLastSnapshot: () => null,
    setLastCacheSize: async () => { },
    getLastCacheSize: () => 0,
    setLastCacheDetails: async () => { },
    getLastCacheDetails: () => ({ brain: 0, workspace: 0 }),
    setLastTreeState: async () => { },
    getLastTreeState: () => null,
    setLastCacheWarningTime: async () => { },
    getLastCacheWarningTime: () => 0,
    getRecentHistory: () => [],
    getLastUserInfo: () => null,
    setLastUserInfo: async () => { },
    getLastTokenUsage: () => null,
    setLastTokenUsage: async () => { },
    clear: async () => { },
    count: 0
};

suite('AppViewModel Test Suite', () => {
    let vm: AppViewModel;
    let configManager: ConfigManager;
    let configReader: MockConfigReader;
    let strategyManager: QuotaStrategyManager;
    let mockQuota: IQuotaService;
    let mockCache: ICacheService;
    let mockStorage: IStorageService;

    setup(() => {
        configReader = new MockConfigReader();
        configManager = new ConfigManager(configReader);
        strategyManager = new QuotaStrategyManager();

        // Clone mocks to allow per-test modification of methods
        mockQuota = { ...defaultMockQuotaService };
        mockCache = { ...defaultMockCacheService };
        mockStorage = { ...defaultMockStorageService };

        vm = new AppViewModel(mockQuota, mockCache, mockStorage, configManager, strategyManager, defaultMockAutomationService, defaultMockContextService);
    });

    teardown(() => {
        if (vm) vm.dispose();
    });

    test('should initialize with empty state', () => {
        const state = vm.getState();
        assert.ok(state.quota.groups.length > 0);
    });

    test('should tell the sidebar which backend its connection hints refer to', () => {
        assert.strictEqual(vm.getSidebarData().backend, 'ide');

        const cliVm = new AppViewModel(mockQuota, mockCache, mockStorage, configManager, strategyManager, defaultMockAutomationService, defaultMockContextService, 'cli');
        try {
            assert.strictEqual(cliVm.getSidebarData().backend, 'cli');
        } finally {
            cliVm.dispose();
        }
    });

    test('should never run Auto-Accept outside Antigravity, whatever the setting says', async () => {
        vm.dispose();
        const calls: string[] = [];
        const automation: IAutomationService = {
            ...defaultMockAutomationService,
            start: () => { calls.push('start'); },
            stop: () => { calls.push('stop'); }
        };
        configReader.set('system.autoAccept', true);
        vm = new AppViewModel(mockQuota, mockCache, mockStorage, configManager, strategyManager, automation, defaultMockContextService, 'cli');
        assert.deepStrictEqual(calls, [], 'not started at startup');
        assert.strictEqual(vm.getSidebarData().autoAcceptEnabled, false);

        configReader.set('system.autoAccept', false);
        await vm.onConfigurationChanged();
        configReader.set('system.autoAccept', true);
        await vm.onConfigurationChanged();
        await vm.toggleAutoAccept();
        assert.deepStrictEqual(calls, [], 'setting changes and the toggle command do nothing');
        assert.strictEqual(vm.getSidebarData().autoAcceptEnabled, false);
    });

    test('auto-accept terminal setting should reach the automation service at startup and on change', async () => {
        vm.dispose();
        const terminalCalls: boolean[] = [];
        const automation: IAutomationService = {
            ...defaultMockAutomationService,
            setAcceptTerminalCommands: (enabled: boolean) => { terminalCalls.push(enabled); }
        };
        configReader.set('system.autoAcceptTerminal', true);
        vm = new AppViewModel(mockQuota, mockCache, mockStorage, configManager, strategyManager, automation, defaultMockContextService);
        assert.deepStrictEqual(terminalCalls, [true]);

        configReader.set('system.autoAcceptTerminal', false);
        await vm.onConfigurationChanged();
        assert.deepStrictEqual(terminalCalls, [true, false]);
    });

    test('terminal accept setting is applied before any await in onConfigurationChanged', () => {
        vm.dispose();
        const terminalCalls: boolean[] = [];
        const automation: IAutomationService = {
            ...defaultMockAutomationService,
            setAcceptTerminalCommands: (enabled: boolean) => { terminalCalls.push(enabled); }
        };
        // A cache scan that never finishes must not delay the terminal switch
        mockCache.getCacheInfo = () => new Promise(() => { });
        configReader.set('system.autoAcceptTerminal', true);
        vm = new AppViewModel(mockQuota, mockCache, mockStorage, configManager, strategyManager, automation, defaultMockContextService);

        configReader.set('system.autoAcceptTerminal', false);
        void vm.onConfigurationChanged();
        assert.deepStrictEqual(terminalCalls, [true, false], 'setAcceptTerminalCommands(false) must run synchronously');
    });

    test('automation settings still apply when a refresh rejects', async () => {
        vm.dispose();
        const intervalCalls: number[] = [];
        const terminalCalls: boolean[] = [];
        const automation: IAutomationService = {
            ...defaultMockAutomationService,
            updateInterval: (ms: number) => { intervalCalls.push(ms); },
            setAcceptTerminalCommands: (enabled: boolean) => { terminalCalls.push(enabled); }
        };
        mockCache.getCacheInfo = async () => { throw new Error('scan failed'); };
        vm = new AppViewModel(mockQuota, mockCache, mockStorage, configManager, strategyManager, automation, defaultMockContextService);

        configReader.set('system.autoAcceptInterval', 1200);
        configReader.set('system.autoAcceptTerminal', true);
        await vm.onConfigurationChanged().catch(() => { });

        assert.deepStrictEqual(intervalCalls, [800, 1200]);
        assert.deepStrictEqual(terminalCalls, [false, true]);
    });

    test('toggleAutoAccept should persist the toggle without the config listener flipping it back', async () => {
        vm.dispose();
        const calls: string[] = [];
        const automation: IAutomationService = {
            ...defaultMockAutomationService,
            start: () => { calls.push('start'); },
            stop: () => { calls.push('stop'); }
        };
        const writes: Array<[string, unknown]> = [];
        const reader = new MockConfigReader() as MockConfigReader & IConfigReader;
        reader.update = async (key: string, value: unknown) => {
            writes.push([key, value]);
            reader.set(key, value);
            await vm.onConfigurationChanged();
        };
        vm = new AppViewModel(mockQuota, mockCache, mockStorage, new ConfigManager(reader), strategyManager, automation, defaultMockContextService);

        await vm.toggleAutoAccept();
        assert.strictEqual(vm.getState().automation.enabled, true);
        await vm.toggleAutoAccept();
        assert.strictEqual(vm.getState().automation.enabled, false);
        assert.deepStrictEqual(writes, [['system.autoAccept', true], ['system.autoAccept', false]]);
        assert.deepStrictEqual(calls, ['start', 'stop']);
    });

    test('automation status changes should reach state and sidebar data', () => {
        vm.dispose();
        let notify!: (status: AutomationStatus) => void;
        const automation: IAutomationService = {
            ...defaultMockAutomationService,
            onStatusChange: (callback) => { notify = callback; }
        };
        vm = new AppViewModel(mockQuota, mockCache, mockStorage, configManager, strategyManager, automation, defaultMockContextService);
        let fired = 0;
        vm.onStateChange(() => fired++);

        const status: AutomationStatus = {
            running: true,
            commandCount: 1,
            cdp: 'unavailable',
            lastAction: { outcome: 'skipped', label: 'run', reason: 'terminalDisabled', at: 1 }
        };
        notify(status);

        assert.strictEqual(fired, 1);
        assert.deepStrictEqual(vm.getState().automation.status, status);
        assert.deepStrictEqual(vm.getSidebarData().autoAcceptStatus, status);

        vm.dispose();
        notify({ ...status, cdp: 'connected' });
        assert.strictEqual(fired, 1, 'A disposed view model must ignore status changes');
    });

    suite('conversation context', () => {
        let current: ConversationContext | null;
        let warnings: string[];
        let infos: string[];
        let stubs: sinon.SinonStub[];
        const context = (usedTokens: number, overrides: Partial<ConversationContext> = {}): ConversationContext => ({
            cascadeId: 'c1', title: 'Fix tests', stepCount: usedTokens, running: true,
            usedTokens, maxTokens: 1000, model: 'gemini-3.8-flash', checkpointIndex: -1, truncated: false,
            ...overrides
        });

        setup(() => {
            vm.dispose();
            current = null;
            warnings = [];
            infos = [];
            stubs = [
                sinon.stub(vscode.window, 'showWarningMessage').callsFake((message: string) => { warnings.push(message); return Promise.resolve(undefined); }),
                sinon.stub(vscode.window, 'showInformationMessage').callsFake((message: string) => { infos.push(message); return Promise.resolve(undefined); }),
                sinon.stub(vscode.l10n, 't').callsFake(((message: string, ...args: unknown[]) =>
                    message.replace(/\{(\d+)\}/g, (_, i) => String(args[Number(i)]))) as typeof vscode.l10n.t)
            ];
            vm = new AppViewModel(mockQuota, mockCache, mockStorage, configManager, strategyManager, defaultMockAutomationService, {
                setServerInfo: () => { },
                fetchContext: async () => current
            });
        });

        teardown(() => stubs.forEach(stub => stub.restore()));

        test('should expose the current context to the sidebar and clear it when gone', async () => {
            let fired = 0;
            vm.onStateChange(() => fired++);
            current = context(400);
            await vm.refreshContext();

            assert.deepStrictEqual(vm.getSidebarData().context, {
                title: 'Fix tests', model: 'gemini-3.8-flash', usedTokens: 400, maxTokens: 1000,
                percent: 40, warningThreshold: 80, compressedAt: null
            });
            await vm.refreshContext();
            assert.strictEqual(fired, 1, 'An unchanged context must not refresh the view');

            current = null;
            await vm.refreshContext();
            assert.strictEqual(vm.getSidebarData().context, null);
            assert.strictEqual(fired, 2);
        });

        test('should warn once when usage crosses the threshold, not on the first observation', async () => {
            current = context(900);
            await vm.refreshContext();
            assert.deepStrictEqual(warnings, [], 'A conversation first seen above the threshold is not announced');

            current = context(500, { cascadeId: 'c2' });
            await vm.refreshContext();
            current = context(790, { cascadeId: 'c2' });
            await vm.refreshContext();
            assert.deepStrictEqual(warnings, []);

            current = context(800, { cascadeId: 'c2' });
            await vm.refreshContext();
            current = context(850, { cascadeId: 'c2' });
            await vm.refreshContext();
            assert.strictEqual(warnings.length, 1);
            assert.match(warnings[0], /80% full/);
        });

        test('should announce a compression, mark it, and warn again on the next crossing', async () => {
            current = context(950);
            await vm.refreshContext();
            current = context(120, { checkpointIndex: 1 });
            await vm.refreshContext();

            assert.strictEqual(infos.length, 1);
            assert.match(infos[0], /compressed the conversation context to 12%/);
            assert.ok(typeof vm.getSidebarData().context?.compressedAt === 'number');

            current = context(700, { checkpointIndex: 1 });
            await vm.refreshContext();
            current = context(810, { checkpointIndex: 1 });
            await vm.refreshContext();
            assert.strictEqual(warnings.length, 1, 'Usage climbing back over the threshold warns again');
            assert.strictEqual(infos.length, 1);
        });

        test('should use the configured threshold and ignore results after dispose', async () => {
            configReader.set('context.warningThreshold', 60);
            current = context(500);
            await vm.refreshContext();
            current = context(650);
            await vm.refreshContext();
            assert.strictEqual(warnings.length, 1);
            assert.strictEqual(vm.getSidebarData().context?.warningThreshold, 60);

            vm.dispose();
            current = context(100, { checkpointIndex: 2 });
            await vm.refreshContext();
            assert.strictEqual(infos.length, 0);
        });

        test('should expose subagent and parallel agent context usage without firing duplicate notifications', async () => {
            current = context(300, {
                agents: [
                    {
                        cascadeId: 'sub-1',
                        label: 'Code Reviewer',
                        isSubagent: true,
                        parentCascadeId: 'c1',
                        running: true,
                        usedTokens: 900,
                        maxTokens: 1000,
                        model: 'gemini-4-hydrogen',
                        checkpointIndex: -1,
                        truncated: false
                    }
                ]
            });
            await vm.refreshContext();

            // Subagent above threshold (90% > 80%) and later compressing must not spam user notifications
            current = context(300, {
                agents: [
                    {
                        cascadeId: 'sub-1',
                        label: 'Code Reviewer',
                        isSubagent: true,
                        parentCascadeId: 'c1',
                        running: true,
                        usedTokens: 200,
                        maxTokens: 1000,
                        model: 'gemini-4-hydrogen',
                        checkpointIndex: 0,
                        truncated: false
                    }
                ]
            });
            await vm.refreshContext();

            assert.strictEqual(warnings.length, 0);
            assert.strictEqual(infos.length, 0);
            const agents = vm.getSidebarData().context?.agents;
            assert.strictEqual(agents?.length, 1);
            assert.strictEqual(agents?.[0].label, 'Code Reviewer');
            assert.strictEqual(agents?.[0].percent, 20);
            assert.ok(typeof agents?.[0].compressedAt === 'number');

            // When agents disappear, context.agents clears back to undefined
            current = context(300);
            await vm.refreshContext();
            assert.strictEqual(vm.getSidebarData().context?.agents, undefined);
        });
    });

    test('refreshQuota should update state from service', async () => {
        let recordedUsage: Record<string, number> | undefined;
        mockStorage.recordQuotaPoint = async usage => { recordedUsage = usage; };
        const snapshot: QuotaSnapshot = {
            timestamp: new Date(),
            models: [{
                modelId: 'MODEL_PLACEHOLDER_M47',
                label: 'Gemini 3 Flash',
                remainingPercentage: 50,
                isExhausted: false,
                resetTime: new Date(Date.now() + 3600000),
                timeUntilReset: '1h 0m'
            }]
        };
        mockQuota.fetchQuota = async () => snapshot;

        await vm.refreshQuota();

        const state = vm.getState();
        const activeGroups = state.quota.groups.filter(g => g.hasData);
        assert.strictEqual(activeGroups.length, 1, 'Should have 1 active group');
        assert.strictEqual(activeGroups[0].id, 'gemini');
        assert.strictEqual(activeGroups[0].remaining, 50);
        assert.deepStrictEqual(recordedUsage, { gemini: 50 }, 'History should be recorded once per quota pool');
    });

    test('Gemini Flash and Pro should aggregate into one configurable quota pool', async () => {
        let recordedUsage: Record<string, number> | undefined;
        mockStorage.recordQuotaPoint = async usage => { recordedUsage = usage; };
        mockQuota.fetchQuota = async () => ({
            timestamp: new Date(),
            models: [
                {
                    modelId: 'MODEL_PLACEHOLDER_M37',
                    label: 'Gemini 3.1 Pro (High)',
                    remainingPercentage: 55,
                    isExhausted: false,
                    resetTime: new Date(Date.now() + 2 * 3600000),
                    timeUntilReset: '2h 0m'
                },
                {
                    modelId: 'MODEL_PLACEHOLDER_M47',
                    label: 'Gemini 3 Flash',
                    remainingPercentage: 80,
                    isExhausted: false,
                    resetTime: new Date(Date.now() + 5 * 3600000),
                    timeUntilReset: '5h'
                }
            ]
        });

        await vm.refreshQuota();

        const geminiPool = vm.getState().quota.groups.find(group => group.id === 'gemini');
        assert.ok(geminiPool?.hasData);
        assert.strictEqual(geminiPool.remaining, 55);
        assert.strictEqual(geminiPool.resetTime, '2h 0m');
        assert.deepStrictEqual(recordedUsage, { gemini: 55 });
        assert.strictEqual(vm.getState().quota.displayItems.filter(item => item.hasData).length, 1);
        assert.deepStrictEqual(vm.getStatusBarData().allGroups.map(group => group.id), ['gemini']);
    });

    suite('Optional hideWhenEmpty quota pool', () => {
        let customVm: AppViewModel;

        setup(() => {
            const basePools = strategyManager.getQuotaPools();
            const customStrategy = new QuotaStrategyManager({
                quotaPools: [
                    ...basePools.slice(0, 1),
                    {
                        id: 'argon',
                        label: 'Argon',
                        shortLabel: 'Argon',
                        themeColor: '#B388FF',
                        weeklyBucketId: 'gemini-argon-wtu-weekly',
                        hideWhenEmpty: true
                    },
                    ...basePools.slice(1)
                ],
                groups: strategyManager.getGroups().map(group =>
                    group.id === 'gemini-argon' ? { ...group, quotaPoolId: 'argon' } : group
                )
            });
            customVm = new AppViewModel(
                mockQuota,
                mockCache,
                mockStorage,
                configManager,
                customStrategy,
                defaultMockAutomationService,
                defaultMockContextService
            );
        });

        teardown(() => {
            if (customVm) customVm.dispose();
        });

        const argonModel = {
            modelId: 'MODEL_PLACEHOLDER_M417',
            label: 'Gemini 4 Argon (High)',
            remainingPercentage: 0,
            isExhausted: true,
            resetTime: new Date(Date.now() + 120 * 3600000),
            timeUntilReset: '5d'
        };
        const geminiModel = {
            modelId: 'MODEL_PLACEHOLDER_M47',
            label: 'Gemini 3 Flash',
            remainingPercentage: 80,
            isExhausted: false,
            resetTime: new Date(Date.now() + 5 * 3600000),
            timeUntilReset: '5h'
        };

        test('should keep an exhausted hideWhenEmpty pool out of the Gemini pool and show its weekly limit', async () => {
            mockQuota.fetchQuota = async () => ({
                timestamp: new Date(),
                models: [geminiModel, argonModel],
                weeklyLimits: [{
                    bucketId: 'gemini-argon-wtu-weekly',
                    remainingPercentage: 0,
                    resetTime: new Date(Date.now() + 120 * 3600000)
                }]
            });

            await customVm.refreshQuota();

            const { groups, displayItems } = customVm.getState().quota;
            assert.strictEqual(groups.find(g => g.id === 'gemini')?.remaining, 80);
            const argon = groups.find(g => g.id === 'argon');
            assert.strictEqual(argon?.hasData, true);
            assert.strictEqual(argon?.remaining, 0);
            assert.strictEqual(argon?.weekly?.remaining, 0);
            assert.ok(displayItems.some(item => item.label === 'Argon'));
        });

        test('should not show an empty gauge for a hideWhenEmpty pool when absent', async () => {
            const emptyLabels = customVm.getState().quota.displayItems.map(item => item.label);
            assert.ok(!emptyLabels.includes('Argon'), 'no gauge before the first fetch');

            mockQuota.fetchQuota = async () => ({ timestamp: new Date(), models: [geminiModel] });

            await customVm.refreshQuota();

            const labels = customVm.getState().quota.displayItems.map(item => item.label);
            assert.ok(!labels.includes('Argon'));
            assert.ok(labels.includes('Claude'), 'other pools keep their empty gauge');
        });
    });

    test('models view should retain Flash and Pro identities while sharing pool consumption', async () => {
        configReader.set('dashboard.viewMode', 'models');
        mockStorage.calculateUsageBuckets = () => [{
            startTime: Date.now() - 60_000,
            endTime: Date.now(),
            items: [{ groupId: 'gemini', usage: 3 }]
        }];
        mockQuota.fetchQuota = async () => ({
            timestamp: new Date(),
            models: [
                { modelId: 'MODEL_PLACEHOLDER_M47', label: 'Gemini 3 Flash', remainingPercentage: 75, isExhausted: false, resetTime: new Date(), timeUntilReset: '1h' },
                { modelId: 'MODEL_PLACEHOLDER_M37', label: 'Gemini 3.1 Pro (High)', remainingPercentage: 75, isExhausted: false, resetTime: new Date(), timeUntilReset: '1h' }
            ]
        });

        await vm.refreshQuota();

        const items = vm.getState().quota.displayItems;
        assert.deepStrictEqual(items.map(item => item.label), ['Gemini 3 Flash', 'Gemini 3.1 Pro (High)']);
        assert.deepStrictEqual(items.map(item => item.themeColor), ['#40C4FF', '#69F0AE']);
    });

    test('chart should aggregate polling samples into a readable number of buckets', async () => {
        let requestedDisplayMinutes = 0;
        let requestedBucketMinutes = 0;
        mockStorage.calculateUsageBuckets = (displayMinutes, bucketMinutes) => {
            requestedDisplayMinutes = displayMinutes;
            requestedBucketMinutes = bucketMinutes;
            return [{
                startTime: Date.now() - bucketMinutes * 60 * 1000,
                endTime: Date.now(),
                items: [
                    { groupId: 'gemini-flash', usage: 0.5 },
                    { groupId: 'gemini-pro', usage: 0.25 }
                ]
            }];
        };
        mockQuota.fetchQuota = async () => ({
            timestamp: new Date(),
            models: [{
                modelId: 'MODEL_PLACEHOLDER_M47',
                label: 'Gemini 3 Flash',
                remainingPercentage: 50,
                isExhausted: false,
                resetTime: new Date(Date.now() + 60 * 60 * 1000),
                timeUntilReset: '1h'
            }]
        });

        await vm.refreshQuota();

        const chart = vm.getState().quota.chart;
        assert.strictEqual(requestedDisplayMinutes, 90);
        assert.strictEqual(requestedBucketMinutes, 4, '90 minutes should use at most about 24 bars');
        assert.strictEqual(chart.interval, 240);
        assert.strictEqual(chart.groupLabels?.gemini, 'Gemini');
        assert.deepStrictEqual(chart.buckets[0].items, [{ groupId: 'gemini', usage: 0.5, color: '#40C4FF' }]);
    });

    test('refreshQuota should ignore stale slower responses', async () => {
        let resolveFirst: (value: QuotaSnapshot) => void = () => { };
        let resolveSecond: (value: QuotaSnapshot) => void = () => { };
        let calls = 0;
        const makeSnapshot = (remainingPercentage: number): QuotaSnapshot => ({
            timestamp: new Date(),
            models: [{
                modelId: 'MODEL_PLACEHOLDER_M47',
                label: 'Gemini 3 Flash',
                remainingPercentage,
                isExhausted: false,
                resetTime: new Date(Date.now() + 3600000),
                timeUntilReset: '1h 0m'
            }]
        });

        mockQuota.fetchQuota = async () => {
            calls++;
            return new Promise<QuotaSnapshot>((resolve) => {
                if (calls === 1) {
                    resolveFirst = resolve;
                } else {
                    resolveSecond = resolve;
                }
            });
        };

        const firstRefresh = vm.refreshQuota();
        const secondRefresh = vm.refreshQuota();

        resolveSecond(makeSnapshot(80));
        await secondRefresh;

        resolveFirst(makeSnapshot(10));
        await firstRefresh;

        const gemini = vm.getState().quota.groups.find(g => g.id === 'gemini');
        assert.strictEqual(gemini?.remaining, 80);
    });

    test('refreshQuota should report fetch success and failure', async () => {
        vm.setConnectionStatus('detecting', null);
        mockQuota.fetchQuota = async () => null;
        assert.strictEqual(await vm.refreshQuota(), false);
        assert.strictEqual(vm.getState().connectionStatus, 'detecting', 'A failed fetch must not claim connected');

        mockQuota.fetchQuota = async () => ({ timestamp: new Date(), models: [] });
        assert.strictEqual(await vm.refreshQuota(), true);
        assert.strictEqual(vm.getState().connectionStatus, 'connected');

        vm.dispose();
        assert.strictEqual(await vm.refreshQuota(), false, 'No-op after dispose');
    });

    test('refreshQuota superseded by a newer refresh still reports a successful fetch', async () => {
        let resolveFirst: (value: QuotaSnapshot) => void = () => { };
        let calls = 0;
        mockQuota.fetchQuota = async () => {
            calls++;
            if (calls === 1) return new Promise<QuotaSnapshot>(resolve => { resolveFirst = resolve; });
            return null;
        };

        const first = vm.refreshQuota();
        assert.strictEqual(await vm.refreshQuota(), false);
        resolveFirst({ timestamp: new Date(), models: [] });
        assert.strictEqual(await first, true);
    });

    test('refreshCache should update cache state', async () => {
        mockCache.getCacheInfo = async () => ({
            totalSize: 2048,
            brainSize: 1024,
            conversationsSize: 1024,
            brainTasks: [],
            codeContexts: []
        });

        await vm.refreshCache();

        const state = vm.getState();
        assert.strictEqual(state.cache.totalSize, 2048);
        assert.strictEqual(state.cache.formattedTotal, '2.0 KB');
        assert.strictEqual(state.cache.formattedBrain, '1.0 KB');
    });

    test('should detect active group based on consumption', async () => {
        // First update: 100%
        const futureReset = new Date(Date.now() + 3600000);
        mockQuota.fetchQuota = async () => ({
            timestamp: new Date(),
            models: [
                { modelId: 'gpt-4', label: 'GPT-4', remainingPercentage: 100, isExhausted: false, resetTime: futureReset, timeUntilReset: '1h 0m' },
                { modelId: 'claude-3-sonnet', label: 'Claude', remainingPercentage: 100, isExhausted: false, resetTime: futureReset, timeUntilReset: '1h 0m' }
            ]
        });
        await vm.refreshQuota();

        // Second update: Claude drops
        mockQuota.fetchQuota = async () => ({
            timestamp: new Date(),
            models: [
                { modelId: 'gpt-4', label: 'GPT-4', remainingPercentage: 100, isExhausted: false, resetTime: futureReset, timeUntilReset: '1h 0m' },
                { modelId: 'claude-3-sonnet', label: 'Claude', remainingPercentage: 90, isExhausted: false, resetTime: futureReset, timeUntilReset: '1h 0m' }
            ]
        });
        await vm.refreshQuota();

        const state = vm.getState();
        // If strategy maps claude-3-sonnet to 'claude' group, it should be active
        // We rely on QuotaStrategyManager default config here. 
        // If 'claude' group exists, assert it is active.
        const claudeGroup = state.quota.groups.find(g => g.label.toLowerCase().includes('claude'));
        if (claudeGroup) {
            assert.strictEqual(state.quota.activeGroupId, claudeGroup.id);
        }
    });

    test('Claude and GPT shared pool: one pool uses min remaining and matching reset', async () => {
        const gptReset = new Date(Date.now() + 48 * 3600000);
        mockQuota.fetchQuota = async () => ({
            timestamp: new Date(),
            models: [
                {
                    modelId: 'MODEL_OPENAI_GPT_OSS_120B_MEDIUM',
                    label: 'GPT-OSS 120B (Medium)',
                    remainingPercentage: 45,
                    isExhausted: false,
                    resetTime: gptReset,
                    timeUntilReset: '2d 0h'
                },
                {
                    modelId: 'MODEL_PLACEHOLDER_M35',
                    label: 'Claude Sonnet 4.6 (Thinking)',
                    remainingPercentage: 70,
                    isExhausted: false,
                    resetTime: new Date(Date.now() + 5 * 3600000),
                    timeUntilReset: '5h'
                }
            ]
        });
        await vm.refreshQuota();
        const state = vm.getState();
        const claudeG = state.quota.groups.find(g => g.id === 'non-google');
        assert.ok(claudeG?.hasData, 'shared pool should have data');
        assert.strictEqual(claudeG!.remaining, 45, 'Claude pool should use pool minimum');
        assert.strictEqual(claudeG!.resetTime, '2d 0h');
    });

    test('deleteTask should call service and refresh', async () => {
        let deletedId = '';
        mockCache.deleteTask = async (id) => { deletedId = id; };

        let refreshed = false;
        const originalRefresh = vm.refreshCache.bind(vm);
        vm.refreshCache = async () => { refreshed = true; await originalRefresh(); };

        (vscode.window as any).nextMessageSelection = 'Delete';
        try {
            await vm.deleteTask('task-to-delete');
        } finally {
            (vscode.window as any).nextMessageSelection = undefined;
        }

        assert.strictEqual(deletedId, 'task-to-delete');
        assert.strictEqual(refreshed, true);
    });

    test('task and context delete confirmations should be localized', async () => {
        const l10nSpy = sinon.spy(vscode.l10n as any, 't');
        let deletedContext = '';
        mockCache.deleteContext = async (id) => { deletedContext = id; };
        (vscode.window as any).nextMessageSelection = 'Delete';
        try {
            await vm.deleteTask('task-1');
            await vm.deleteContext('ctx-1');
        } finally {
            (vscode.window as any).nextMessageSelection = undefined;
            l10nSpy.restore();
        }

        const calls = l10nSpy.getCalls().map(c => c.args);
        assert.ok(calls.some(a => a[0] === 'Are you sure you want to delete task {0}?' && a[1] === 'task-1'));
        assert.ok(calls.some(a => a[0] === 'Are you sure you want to delete context {0}?' && a[1] === 'ctx-1'));
        assert.ok(calls.some(a => a[0] === 'Delete'), 'The Delete button label should go through l10n');
        assert.strictEqual(deletedContext, 'ctx-1');
    });

    suite('Cache cleaning confirmations', () => {
        const plan = {
            keepCount: 3,
            tasks: [{ id: 'old-task', size: 1000, conversations: [{ path: '/c/old-task.pb', size: 24 }] }],
            orphanConversations: [{ path: '/c/orphan.pb', size: 1024 }],
            conversationFileCount: 2,
            totalBytes: 2048
        };
        let planKeepCount: number | undefined;
        let executedPlan: unknown;
        let l10nSpy: sinon.SinonSpy;

        /** Arguments of the l10n.t call for the given English message */
        function l10nArgs(message: string): unknown[] | undefined {
            return l10nSpy.getCalls().find(c => c.args[0] === message)?.args.slice(1);
        }

        setup(() => {
            l10nSpy = sinon.spy(vscode.l10n as any, 't');
            planKeepCount = undefined;
            executedPlan = undefined;
            (vscode.window as any).lastInfoMessage = undefined;
            (vscode.window as any).lastWarningMessage = undefined;
            (vscode.window as any).nextMessageSelection = undefined;
            mockCache.getCleanPlan = async (keepCount) => { planKeepCount = keepCount; return plan; };
            mockCache.executeCleanPlan = async (p) => {
                executedPlan = p;
                return { deletedCount: 1, deletedConversationCount: 2, freedBytes: 2048, failedCount: 0 };
            };
            configReader.set('cache.autoCleanKeepCount', 3);
        });

        teardown(() => {
            l10nSpy.restore();
            (vscode.window as any).nextMessageSelection = undefined;
        });

        test('cleanCache asks before deleting and deletes nothing when dismissed', async () => {
            const result = await vm.cleanCache();

            assert.strictEqual(result, null);
            assert.strictEqual(planKeepCount, 3);
            assert.strictEqual(executedPlan, undefined);
            const confirmMessage = 'Permanently delete {0} tasks and {1} conversation files ({2})? The {3} most recently active tasks will be kept.';
            assert.strictEqual((vscode.window as any).lastWarningMessage, confirmMessage);
            assert.deepStrictEqual(l10nArgs(confirmMessage), [1, 2, '2.0 KB', 3]);
            assert.deepStrictEqual((vscode.window as any).lastMessageItems, [{ modal: true }, 'Delete']);
        });

        test('cleanCache executes exactly the confirmed plan and reports the result', async () => {
            (vscode.window as any).nextMessageSelection = 'Delete';
            const result = await vm.cleanCache();

            assert.strictEqual(executedPlan, plan);
            assert.strictEqual(result?.deletedCount, 1);
            const doneMessage = 'Cache cleaned: deleted {0} tasks and {1} conversation files, freed {2}.';
            assert.strictEqual((vscode.window as any).lastInfoMessage, doneMessage);
            assert.deepStrictEqual(l10nArgs(doneMessage), [1, 2, '2.0 KB']);
        });

        test('cleanCache reports failures as a warning', async () => {
            mockCache.executeCleanPlan = async () => ({ deletedCount: 0, deletedConversationCount: 1, freedBytes: 1024, failedCount: 1 });
            (vscode.window as any).nextMessageSelection = 'Delete';
            await vm.cleanCache();

            const failMessage = 'Cache cleaned: deleted {0} tasks and {1} conversation files, freed {2}. {3} items could not be deleted; see the log for details.';
            assert.strictEqual((vscode.window as any).lastWarningMessage, failMessage);
            assert.deepStrictEqual(l10nArgs(failMessage), [0, 1, '1.0 KB', 1]);
        });

        test('cleanCache shows an info message and stops when nothing is to be deleted', async () => {
            mockCache.getCleanPlan = async (keepCount = 5) => ({ keepCount, tasks: [], orphanConversations: [], conversationFileCount: 0, totalBytes: 0 });
            const result = await vm.cleanCache();

            assert.strictEqual(result, null);
            assert.strictEqual((vscode.window as any).lastWarningMessage, undefined);
            assert.ok(((vscode.window as any).lastInfoMessage as string).startsWith('Nothing to clean'));
        });

        test('performAutoClean cleans unattended with the configured keepCount', async () => {
            configReader.set('cache.autoClean', true);
            let cleanKeepCount: number | undefined;
            mockCache.cleanCache = async (keepCount) => {
                cleanKeepCount = keepCount;
                return { deletedCount: 1, deletedConversationCount: 0, freedBytes: 10, failedCount: 0 };
            };

            const result = await vm.performAutoClean();

            assert.strictEqual(cleanKeepCount, 3);
            assert.strictEqual(result?.deletedCount, 1);
            assert.strictEqual((vscode.window as any).lastWarningMessage, undefined);
        });

        test('deleteFile does nothing when the confirmation is dismissed', async () => {
            let deletedPath: string | undefined;
            mockCache.deleteFile = async (p) => { deletedPath = p; };

            await vm.deleteFile('/brain/task-1/notes.md');

            assert.strictEqual(deletedPath, undefined);
            const confirmMessage = 'Are you sure you want to permanently delete {0}?';
            assert.strictEqual((vscode.window as any).lastWarningMessage, confirmMessage);
            assert.deepStrictEqual(l10nArgs(confirmMessage), ['notes.md']);
            assert.deepStrictEqual((vscode.window as any).lastMessageItems, [{ modal: true }, 'Delete']);
        });

        test('deleteFile deletes after confirmation', async () => {
            let deletedPath: string | undefined;
            mockCache.deleteFile = async (p) => { deletedPath = p; };
            (vscode.window as any).nextMessageSelection = 'Delete';

            await vm.deleteFile('/brain/task-1/notes.md');

            assert.strictEqual(deletedPath, '/brain/task-1/notes.md');
        });
    });
    test('toggleTasksSection should invert tasks expanded state', () => {
        const initialState = vm.getState().tree.tasks.expanded;

        // Listen for event
        let eventFired = false;
        const disposable = vm.onTreeChange(() => { eventFired = true; });

        vm.toggleTasksSection();

        const newState = vm.getState().tree.tasks.expanded;
        assert.notStrictEqual(newState, initialState, 'State should be inverted');
        assert.strictEqual(eventFired, true, 'onTreeChange event should fire');

        disposable.dispose();
    });

    test('toggling a tree section should catch a failed tree state write', async () => {
        const rejections: unknown[] = [];
        const onRejection = (reason: unknown) => rejections.push(reason);
        process.on('unhandledRejection', onRejection);
        mockStorage.setLastTreeState = async () => { throw new Error('storage failed'); };
        try {
            vm.toggleTasksSection();
            vm.toggleContextsSection();
            await new Promise(resolve => setImmediate(resolve));
            assert.deepStrictEqual(rejections, []);
        } finally {
            process.off('unhandledRejection', onRejection);
        }
    });

    test('reset refresh timer should catch a failed quota refresh', async () => {
        const clock = sinon.useFakeTimers({ now: Date.now(), toFake: ['setTimeout', 'clearTimeout'] });
        const rejections: unknown[] = [];
        const onRejection = (reason: unknown) => rejections.push(reason);
        process.on('unhandledRejection', onRejection);
        mockQuota.fetchQuota = async () => { throw new Error('fetch failed'); };
        try {
            const internals = vm as unknown as { _resetRefreshTargetMs: number; armResetRefreshTimer(): void };
            internals._resetRefreshTargetMs = Date.now();
            internals.armResetRefreshTimer();
            clock.tick(0);
            clock.restore();
            await new Promise(resolve => setImmediate(resolve));
            assert.deepStrictEqual(rejections, []);
        } finally {
            clock.restore();
            process.off('unhandledRejection', onRejection);
        }
    });

    test('toggleContextsSection should invert contexts expanded state', () => {
        const initialState = vm.getState().tree.contexts.expanded;

        // Listen for event
        let eventFired = false;
        const disposable = vm.onTreeChange(() => { eventFired = true; });

        vm.toggleContextsSection();

        const newState = vm.getState().tree.contexts.expanded;
        assert.notStrictEqual(newState, initialState, 'State should be inverted');
        assert.strictEqual(eventFired, true, 'onTreeChange event should fire');

        disposable.dispose();
    });
    test('toggleTaskExpansion should load files and toggle state', async () => {
        const taskId = 'task-1';

        // Setup initial tree state
        vm.getState().tree.tasks.folders = [{ id: taskId, label: 'Task 1', size: '', lastModified: 0, expanded: false, files: [] }];

        // Mock file loading
        mockCache.getTaskFiles = async (id) => ([{ name: 'file1.txt', path: '/path/file1.txt' }]);

        let eventFired = false;
        const disposable = vm.onTreeChange(() => { eventFired = true; });

        // Expand
        await vm.toggleTaskExpansion(taskId);

        const folder = vm.getState().tree.tasks.folders.find(f => f.id === taskId);
        assert.strictEqual(folder?.expanded, true, 'Folder should be expanded');
        assert.strictEqual(folder?.files.length, 1, 'Files should be loaded');
        assert.strictEqual(eventFired, true, 'onTreeChange should fire');

        // Collapse
        eventFired = false;
        await vm.toggleTaskExpansion(taskId);

        assert.strictEqual(folder?.expanded, false, 'Folder should be collapsed');
        assert.strictEqual(folder?.files.length, 0, 'Files should be cleared on collapse (UI optimization)');

        disposable.dispose();
    });

    test('toggleContextExpansion should load files and toggle state', async () => {
        const contextId = 'ctx-1';

        // Setup initial tree state
        vm.getState().tree.contexts.folders = [{ id: contextId, label: 'Ctx 1', size: '', lastModified: 0, expanded: false, files: [] }];

        // Mock file loading
        mockCache.getContextFiles = async (id) => ([{ name: 'ctx_file.ts', path: '/path/ctx_file.ts' }]);

        let eventFired = false;
        const disposable = vm.onTreeChange(() => { eventFired = true; });

        // Expand
        await vm.toggleContextExpansion(contextId);

        const folder = vm.getState().tree.contexts.folders.find(f => f.id === contextId);
        assert.strictEqual(folder?.expanded, true, 'Folder should be expanded');
        assert.strictEqual(folder?.files.length, 1, 'Files should be loaded');
        assert.strictEqual(eventFired, true, 'onTreeChange should fire');

        // Collapse
        eventFired = false;
        await vm.toggleContextExpansion(contextId);

        assert.strictEqual(folder?.expanded, false, 'Folder should be collapsed');

        disposable.dispose();
    });

    test('getSidebarData should include configuration fields', () => {
        const data = vm.getSidebarData();
        assert.ok(data.hasOwnProperty('uiScale'), 'Should include uiScale');
        assert.ok(data.hasOwnProperty('gaugeStyle'), 'Should include gaugeStyle');
        assert.ok(data.hasOwnProperty('showUserInfoCard'), 'Should include showUserInfoCard');
        assert.ok(data.hasOwnProperty('showCreditsCard'), 'Should include showCreditsCard');

        // Verify default values or values from mock reader
        assert.strictEqual(data.uiScale, 1.0);
        assert.strictEqual(data.gaugeStyle, 'semi-arc');
        assert.strictEqual(data.showUserInfoCard, true);
        assert.strictEqual(data.showCreditsCard, false);
    });

    test('getSidebarData should allow the credits card to be explicitly enabled', () => {
        configReader.set('dashboard.showCreditsCard', true);
        assert.strictEqual(vm.getSidebarData().showCreditsCard, true);
    });

    test('low quota notifications should fire only below a threshold', () => {
        // Default thresholds: warning 40, critical 20
        const notify = (remaining: number) => {
            (vscode.window as any).lastInfoMessage = undefined;
            (vscode.window as any).lastWarningMessage = undefined;
            (vm as unknown as { _notificationCooldowns: Map<string, number> })._notificationCooldowns.clear();
            (vm as unknown as { checkQuotaNotifications(group: unknown): void })
                .checkQuotaNotifications({ id: 'gemini', label: 'Gemini', hasData: true, remaining });
        };

        notify(40);
        assert.strictEqual((vscode.window as any).lastInfoMessage, undefined);
        assert.strictEqual((vscode.window as any).lastWarningMessage, undefined);

        notify(20);
        assert.match((vscode.window as any).lastInfoMessage || '', /^Low Quota Warning:/);
        assert.strictEqual((vscode.window as any).lastWarningMessage, undefined);

        notify(19);
        assert.match((vscode.window as any).lastWarningMessage || '', /^CRITICAL Quota:/);
    });

    suite('official weekly limits', () => {
        const inHours = (hours: number) => new Date(Date.now() + hours * 3600000);
        const geminiModel = {
            modelId: 'MODEL_PLACEHOLDER_M37',
            label: 'Gemini 3.1 Pro (High)',
            remainingPercentage: 91,
            isExhausted: false,
            resetTime: inHours(4),
            timeUntilReset: '4h'
        };

        test('should attach each pool its weekly bucket for the pool view and status bar', async () => {
            mockQuota.fetchQuota = async () => ({
                timestamp: new Date(),
                models: [geminiModel],
                weeklyLimits: [
                    { bucketId: 'gemini-weekly', remainingPercentage: 15.4, resetTime: inHours(99) },
                    { bucketId: '3p-weekly', remainingPercentage: 100, resetTime: inHours(160) },
                    { bucketId: 'unknown-weekly', remainingPercentage: 1, resetTime: inHours(1) }
                ]
            });

            await vm.refreshQuota();

            const { groups, displayItems } = vm.getState().quota;
            const gemini = groups.find(g => g.id === 'gemini');
            assert.strictEqual(gemini?.weekly?.remaining, 15.4);
            assert.strictEqual(gemini?.weekly?.resetTime, '4d 3h');
            assert.ok(gemini?.weekly?.resetDate);
            // A pool without 5-hour rows still carries its weekly limit
            const claude = groups.find(g => g.id === 'non-google');
            assert.strictEqual(claude?.hasData, false);
            assert.strictEqual(claude?.weekly?.remaining, 100);

            assert.strictEqual(displayItems.find(item => item.label === 'Gemini')?.weekly?.remaining, 15.4);
            const statusGemini = vm.getStatusBarData().allGroups.find(g => g.id === 'gemini');
            assert.deepStrictEqual(statusGemini?.weekly, { percentage: 15.4, resetTime: '4d 3h' });
        });

        test('should leave weekly out when the server sent no quota summary', async () => {
            mockQuota.fetchQuota = async () => ({ timestamp: new Date(), models: [geminiModel] });

            await vm.refreshQuota();

            assert.ok(vm.getState().quota.groups.every(g => g.weekly === undefined));
            assert.strictEqual(vm.getStatusBarData().allGroups[0].weekly, undefined);
        });

        test('models view should not carry weekly limits', async () => {
            configReader.set('dashboard.viewMode', 'models');
            mockQuota.fetchQuota = async () => ({
                timestamp: new Date(),
                models: [geminiModel],
                weeklyLimits: [{ bucketId: 'gemini-weekly', remainingPercentage: 15, resetTime: inHours(99) }]
            });

            await vm.refreshQuota();

            assert.ok(vm.getState().quota.displayItems.every(item => item.weekly === undefined));
        });

        test('should read weekly reset times from a cached snapshot and recompute the countdown', () => {
            const resetIso = inHours(30).toISOString();
            mockStorage.getLastViewState = <T>() => ({ groups: [{ id: 'gemini' }], activeGroupId: 'gemini' }) as T;
            mockStorage.getLastSnapshot = <T>() => ({
                timestamp: new Date().toISOString(),
                models: [{ ...geminiModel, resetTime: inHours(4).toISOString() }],
                weeklyLimits: [{ bucketId: 'gemini-weekly', remainingPercentage: 40, resetTime: resetIso }]
            }) as T;

            vm.restoreFromCache();

            const weekly = vm.getState().quota.groups.find(g => g.id === 'gemini')?.weekly;
            assert.strictEqual(weekly?.resetDate, new Date(resetIso).getTime());
            assert.strictEqual(weekly?.resetTime, '1d 6h');
        });

        test('should show N/A and no countdown for a weekly limit without a valid reset time', async () => {
            mockQuota.fetchQuota = async () => ({
                timestamp: new Date(),
                models: [geminiModel],
                weeklyLimits: [{ bucketId: 'gemini-weekly', remainingPercentage: 30 }]
            });

            await vm.refreshQuota();

            const weekly = vm.getState().quota.groups.find(g => g.id === 'gemini')?.weekly;
            assert.deepStrictEqual(weekly, { remaining: 30, resetTime: 'N/A' });
        });

        test('low weekly limit should notify with its own cooldown', () => {
            (vscode.window as any).lastInfoMessage = undefined;
            (vscode.window as any).lastWarningMessage = undefined;
            const check = (vm as unknown as { checkQuotaNotifications(group: unknown): void });
            const group = { id: 'non-google', label: 'Claude', hasData: true, remaining: 91, weekly: { remaining: 15, resetTime: '6d' } };

            check.checkQuotaNotifications(group);
            assert.match((vscode.window as any).lastWarningMessage || '', /^CRITICAL Weekly Quota:/);
            assert.strictEqual((vscode.window as any).lastInfoMessage, undefined, 'the 5-hour quota is fine');

            (vscode.window as any).lastWarningMessage = undefined;
            check.checkQuotaNotifications(group);
            assert.strictEqual((vscode.window as any).lastWarningMessage, undefined, 'weekly cooldown applies');

            check.checkQuotaNotifications({ ...group, remaining: 30 });
            assert.match((vscode.window as any).lastInfoMessage || '', /^Low Quota Warning:/, '5-hour cooldown is separate');
        });

        test('should prioritize official 5-hour limits over model rows and separate 5h from weekly', async () => {
            mockQuota.fetchQuota = async () => ({
                timestamp: new Date(),
                models: [
                    {
                        modelId: 'MODEL_PLACEHOLDER_M318',
                        label: 'Gemini 3.8 Flash (High)',
                        remainingPercentage: 25.1, // Quota effettiva riportata dal server
                        isExhausted: false,
                        resetTime: inHours(99),
                        timeUntilReset: '4d 3h'
                    }
                ],
                fiveHourLimits: [
                    { bucketId: 'gemini-5h', remainingPercentage: 99.8, resetTime: inHours(4) },
                    { bucketId: '3p-5h', remainingPercentage: 100, resetTime: inHours(5) }
                ],
                weeklyLimits: [
                    { bucketId: 'gemini-weekly', remainingPercentage: 25.1, resetTime: inHours(99) },
                    { bucketId: '3p-weekly', remainingPercentage: 49.5, resetTime: inHours(160) }
                ]
            });

            await vm.refreshQuota();

            const { groups } = vm.getState().quota;
            const gemini = groups.find(g => g.id === 'gemini');
            assert.strictEqual(gemini?.remaining, 99.8);
            assert.strictEqual(gemini?.resetTime, '4h 0m');
            assert.strictEqual(gemini?.weekly?.remaining, 25.1);
            assert.strictEqual(gemini?.weekly?.resetTime, '4d 3h');
        });

        test('should fall back to weekly limit on gauges and status bar when 5-hour bucket is disabled', async () => {
            mockQuota.fetchQuota = async () => ({
                timestamp: new Date(),
                models: [
                    {
                        modelId: 'MODEL_PLACEHOLDER_M401',
                        label: 'Claude Opus 5.5 (Medium)',
                        remainingPercentage: 100,
                        isExhausted: false,
                        resetTime: inHours(5),
                        timeUntilReset: '5h 0m'
                    }
                ],
                fiveHourLimits: [
                    { bucketId: '3p-5h', remainingPercentage: 100, disabled: true }
                ],
                weeklyLimits: [
                    { bucketId: '3p-weekly', remainingPercentage: 0, resetTime: inHours(5) }
                ]
            });

            (vscode.window as any).lastInfoMessage = undefined;
            (vscode.window as any).lastWarningMessage = undefined;

            await vm.refreshQuota();

            const claude = vm.getState().quota.groups.find(g => g.id === 'non-google');
            assert.strictEqual(claude?.hasData, true);
            assert.strictEqual(claude?.fiveHourDisabled, true);
            assert.strictEqual(claude?.remaining, 0);
            assert.strictEqual(claude?.resetTime, '5h 0m');
            assert.strictEqual(claude?.weekly?.remaining, 0);

            const statusClaude = vm.getStatusBarData().allGroups.find(g => g.id === 'non-google');
            assert.strictEqual(statusClaude?.percentage, 0);
            assert.strictEqual(statusClaude?.resetTime, '5h 0m');
            assert.strictEqual(statusClaude?.weekly?.percentage, 0);

            assert.match((vscode.window as any).lastWarningMessage || '', /^CRITICAL Weekly Quota:/);
            assert.strictEqual((vscode.window as any).lastInfoMessage, undefined);
        });

        test('disabled 5-hour bucket does not pollute history or trigger a false reset notification', async () => {
            const recorded: Array<Record<string, number>> = [];
            mockStorage.recordQuotaPoint = async (usage) => {
                recorded.push(usage);
            };
            let phase = 0;
            mockQuota.fetchQuota = async () => {
                if (phase === 0) {
                    return {
                        timestamp: new Date(),
                        models: [geminiModel],
                        fiveHourLimits: [{ bucketId: '3p-5h', remainingPercentage: 60, resetTime: inHours(4) }],
                        weeklyLimits: [{ bucketId: '3p-weekly', remainingPercentage: 5, resetTime: inHours(10) }]
                    };
                }
                if (phase === 1) {
                    return {
                        timestamp: new Date(),
                        models: [geminiModel],
                        fiveHourLimits: [{ bucketId: '3p-5h', remainingPercentage: 100, disabled: true }],
                        weeklyLimits: [{ bucketId: '3p-weekly', remainingPercentage: 0, resetTime: inHours(5) }]
                    };
                }
                return {
                    timestamp: new Date(),
                    models: [geminiModel],
                    fiveHourLimits: [{ bucketId: '3p-5h', remainingPercentage: 100, resetTime: inHours(5) }],
                    weeklyLimits: [{ bucketId: '3p-weekly', remainingPercentage: 100, resetTime: inHours(168) }]
                };
            };

            await vm.refreshQuota();
            assert.strictEqual(recorded[0]['non-google'], 60);

            phase = 1;
            (vscode.window as any).lastInfoMessage = undefined;
            await vm.refreshQuota();
            assert.strictEqual('non-google' in recorded[1], false);
            assert.strictEqual((vscode.window as any).lastInfoMessage, undefined);

            phase = 2;
            (vscode.window as any).lastInfoMessage = undefined;
            await vm.refreshQuota();
            assert.strictEqual(recorded[2]['non-google'], 100);
            assert.match((vscode.window as any).lastInfoMessage || '', /^Quota reset: .* is back to /);
        });

        test('models view reflects 0% and weekly reset when weekly limit is exhausted and 5-hour bucket is disabled', async () => {
            configReader.set('dashboard.viewMode', 'models');
            mockQuota.fetchQuota = async () => ({
                timestamp: new Date(),
                models: [
                    geminiModel,
                    {
                        modelId: 'MODEL_PLACEHOLDER_M401',
                        label: 'Claude Opus 5.5 (Medium)',
                        remainingPercentage: 100,
                        isExhausted: false,
                        resetTime: inHours(4),
                        timeUntilReset: '4h'
                    }
                ],
                fiveHourLimits: [
                    { bucketId: 'gemini-5h', remainingPercentage: 80, resetTime: inHours(3) },
                    { bucketId: '3p-5h', remainingPercentage: 100, disabled: true }
                ],
                weeklyLimits: [
                    { bucketId: 'gemini-weekly', remainingPercentage: 50, resetTime: inHours(99) },
                    { bucketId: '3p-weekly', remainingPercentage: 0, resetTime: inHours(5) }
                ]
            });

            await vm.refreshQuota();

            const items = vm.getState().quota.displayItems;
            const geminiItem = items.find(item => item.label === 'Gemini 3.1 Pro (High)');
            const claudeItem = items.find(item => item.label === 'Claude Opus 5.5 (Medium)');
            assert.strictEqual(geminiItem?.remaining, 91);
            assert.strictEqual(claudeItem?.remaining, 0);
            assert.strictEqual(claudeItem?.resetTime, '5h 0m');
            assert.strictEqual(claudeItem?.weekly, undefined);
        });

        test('dashboard.primaryQuotaWindow weekly swaps main gauge and 5h bar, and omits disabled 5h bar', async () => {
            configReader.set('dashboard.primaryQuotaWindow', 'weekly');
            mockQuota.fetchQuota = async () => ({
                timestamp: new Date(),
                models: [geminiModel],
                fiveHourLimits: [
                    { bucketId: 'gemini-5h', remainingPercentage: 82, resetTime: inHours(3) },
                    { bucketId: '3p-5h', remainingPercentage: 100, disabled: true }
                ],
                weeklyLimits: [
                    { bucketId: 'gemini-weekly', remainingPercentage: 35, resetTime: inHours(96) },
                    { bucketId: '3p-weekly', remainingPercentage: 0, resetTime: inHours(5) }
                ]
            });

            await vm.refreshQuota();

            const items = vm.getState().quota.displayItems;
            const geminiItem = items.find(i => i.label === 'Gemini');
            assert.strictEqual(geminiItem?.remaining, 35);
            assert.strictEqual(geminiItem?.resetTime, '4d 0h');
            assert.strictEqual(geminiItem?.weekly?.kind, '5h');
            assert.strictEqual(geminiItem?.weekly?.remaining, 82);
            assert.strictEqual(geminiItem?.weekly?.resetTime, '3h 0m');

            const claudeItem = items.find(i => i.label === 'Claude');
            assert.strictEqual(claudeItem?.remaining, 0);
            assert.strictEqual(claudeItem?.resetTime, '5h 0m');
            assert.strictEqual(claudeItem?.weekly, undefined, 'disabled 5h bar must not be rendered underneath');
        });

        test('dashboard.primaryQuotaWindow weekly handles weekly-only pools and live toggle back to 5h', async () => {
            configReader.set('dashboard.primaryQuotaWindow', 'weekly');
            mockQuota.fetchQuota = async () => ({
                timestamp: new Date(),
                models: [geminiModel],
                fiveHourLimits: [{ bucketId: 'gemini-5h', remainingPercentage: 82, resetTime: inHours(3) }],
                weeklyLimits: [
                    { bucketId: 'gemini-weekly', remainingPercentage: 35, resetTime: inHours(96) },
                    { bucketId: '3p-weekly', remainingPercentage: 60, resetTime: inHours(120) }
                ]
            });

            await vm.refreshQuota();

            let claudeItem = vm.getState().quota.displayItems.find(i => i.label === 'Claude');
            assert.strictEqual(claudeItem?.hasData, true, 'weekly-only pool has valid gauge data');
            assert.strictEqual(claudeItem?.remaining, 60);
            assert.strictEqual(claudeItem?.resetTime, '5d 0h');
            assert.strictEqual(claudeItem?.weekly, undefined, 'must not show bogus 5h 0% N/A bar when 5h has no data');

            // Switch back to 5h via onConfigurationChanged without refetching
            configReader.set('dashboard.primaryQuotaWindow', '5h');
            await vm.onConfigurationChanged();

            const geminiItem = vm.getState().quota.displayItems.find(i => i.label === 'Gemini');
            assert.strictEqual(geminiItem?.remaining, 82);
            assert.strictEqual(geminiItem?.weekly?.kind, undefined);
            assert.strictEqual(geminiItem?.weekly?.remaining, 35);

            claudeItem = vm.getState().quota.displayItems.find(i => i.label === 'Claude');
            assert.strictEqual(claudeItem?.hasData, false);
            assert.strictEqual(claudeItem?.weekly?.remaining, 60);
        });
    });

    test('output channel changes should not count as editor activity', () => {
        let listener: ((e: { document: { uri: { scheme: string } } }) => void) | undefined;
        const stub = sinon.stub(vscode.workspace, 'onDidChangeTextDocument').callsFake(l => {
            listener = l as typeof listener;
            return { dispose: () => { } };
        });
        try {
            vm.dispose();
            vm = new AppViewModel(mockQuota, mockCache, mockStorage, configManager, strategyManager, defaultMockAutomationService, defaultMockContextService);
            const internals = vm as unknown as { _lastActivityTs: number };

            internals._lastActivityTs = 0;
            listener?.({ document: { uri: { scheme: 'output' } } });
            assert.strictEqual(internals._lastActivityTs, 0);

            listener?.({ document: { uri: { scheme: 'vscode-remote' } } });
            assert.ok(internals._lastActivityTs > 0);
        } finally {
            stub.restore();
        }
    });

    suite('Quota reset notification', () => {
        const makeSnapshot = (remainingPercentage: number): QuotaSnapshot => ({
            timestamp: new Date(),
            models: [{
                modelId: 'MODEL_PLACEHOLDER_M47',
                label: 'Gemini 3 Flash',
                remainingPercentage,
                isExhausted: false,
                resetTime: new Date(Date.now() + 3600000),
                timeUntilReset: '1h 0m'
            }]
        });

        const refreshWith = async (remaining: number) => {
            mockQuota.fetchQuota = async () => makeSnapshot(remaining);
            await vm.refreshQuota();
        };

        setup(() => {
            (vscode.window as any).lastInfoMessage = undefined;
        });

        test('should notify when quota rebounds above the reset threshold', async () => {
            await refreshWith(10);
            await refreshWith(100);
            const message = (vscode.window as any).lastInfoMessage as string | undefined;
            assert.ok(message?.startsWith('Quota reset:'), `Expected reset notification, got: ${message}`);
        });

        test('should stay silent on small rebounds (server jitter)', async () => {
            await refreshWith(50);
            await refreshWith(52);
            assert.strictEqual((vscode.window as any).lastInfoMessage, undefined);
        });

        test('should respect system.notifyOnQuotaReset = false', async () => {
            configReader.set('system.notifyOnQuotaReset', false);
            await refreshWith(10);
            await refreshWith(100);
            assert.strictEqual((vscode.window as any).lastInfoMessage, undefined);
        });

        test('should apply the notification cooldown per group', async () => {
            await refreshWith(10);
            await refreshWith(100);
            assert.ok((vscode.window as any).lastInfoMessage, 'First reset should notify');

            (vscode.window as any).lastInfoMessage = undefined;
            await refreshWith(10);
            await refreshWith(100);
            assert.strictEqual((vscode.window as any).lastInfoMessage, undefined, 'Second reset within cooldown should stay silent');
        });

        test('should not treat the Ready display fallback as an observed quota reset', async () => {
            const records: { usage: Record<string, number>; resets?: string[] }[] = [];
            mockStorage.recordQuotaPoint = async (usage, resets) => { records.push({ usage, resets }); };
            const readySnapshot = (): QuotaSnapshot => ({
                timestamp: new Date(),
                models: [{
                    modelId: 'MODEL_PLACEHOLDER_M47',
                    label: 'Gemini 3 Flash',
                    remainingPercentage: 10,
                    isExhausted: false,
                    resetTime: new Date(Date.now() - 60_000),
                    timeUntilReset: 'Ready'
                }]
            });

            mockQuota.fetchQuota = async () => readySnapshot();
            await vm.refreshQuota();
            await vm.refreshQuota();

            assert.deepStrictEqual(records.map(record => record.usage), [{ gemini: 10 }, { gemini: 10 }]);
            assert.deepStrictEqual(records[1].resets, []);
            assert.strictEqual((vscode.window as any).lastInfoMessage, undefined);
        });
    });

    test('a failed quota summary does not write model-row values to the 5-hour history', async () => {
        const records: Record<string, number>[] = [];
        (vscode.window as any).lastWarningMessage = undefined;
        mockStorage.recordQuotaPoint = async usage => { records.push(usage); };
        mockQuota.fetchQuota = async () => ({
            timestamp: new Date(),
            summaryFailed: true,
            models: [{
                modelId: 'MODEL_PLACEHOLDER_M47', label: 'Gemini 3 Flash', remainingPercentage: 15, isExhausted: false,
                resetTime: new Date(Date.now() + 3 * 24 * 3_600_000), timeUntilReset: '3d'
            }]
        });

        await vm.refreshQuota();

        assert.ok(records.every(usage => usage.gemini === undefined));
        assert.strictEqual(vm.getState().quota.groups.find(g => g.id === 'gemini')?.remaining, 15);
        assert.strictEqual((vscode.window as any).lastWarningMessage, undefined, 'the value may be the weekly one');
    });

    test('a reset that happened while the window was closed is marked in the history', async () => {
        const resets: (string[] | undefined)[] = [];
        mockStorage.recordQuotaPoint = async (_usage, resetGroups) => { resets.push(resetGroups); };
        mockStorage.getRecentHistory = () => [{ timestamp: Date.now() - 20 * 60_000, usage: { gemini: 20 } }];
        mockQuota.fetchQuota = async () => ({
            timestamp: new Date(),
            models: [{
                modelId: 'MODEL_PLACEHOLDER_M47', label: 'Gemini 3 Flash', remainingPercentage: 100, isExhausted: false,
                resetTime: new Date(Date.now() + 5 * 3_600_000), timeUntilReset: '5h'
            }]
        });

        await vm.refreshQuota();
        await vm.refreshQuota();

        assert.deepStrictEqual(resets, [['gemini'], []]);
    });

    test('an exhausted pool with recent consumption is not reported as stable', async () => {
        const now = Date.now();
        mockStorage.calculateUsageBuckets = () => [{
            startTime: now - 60_000, endTime: now, items: [{ groupId: 'gemini', usage: 10, color: '' }]
        }];
        mockQuota.fetchQuota = async () => ({
            timestamp: new Date(),
            models: [{
                modelId: 'MODEL_PLACEHOLDER_M47', label: 'Gemini 3 Flash', remainingPercentage: 0, isExhausted: true,
                resetTime: new Date(now + 3_600_000), timeUntilReset: '1h'
            }]
        });

        await vm.refreshQuota();

        const prediction = vm.getState().quota.chart.prediction!;
        assert.ok(prediction.usageRate > 0);
        assert.strictEqual(prediction.runway, '~0m');

        // Used up while the window was closed: nothing consumed in the chart window
        mockStorage.calculateUsageBuckets = () => [];
        await vm.refreshQuota();
        assert.strictEqual(vm.getState().quota.chart.prediction!.runway, '~0m');
    });

    test('a pool without data is not reported as used up', async () => {
        const now = Date.now();
        mockStorage.calculateUsageBuckets = () => ['gemini', 'claude'].map(groupId => ({
            startTime: now - 60_000, endTime: now, items: [{ groupId, usage: 10, color: '' }]
        }));
        mockQuota.fetchQuota = async () => ({ timestamp: new Date(), models: [] });

        await vm.refreshQuota();

        assert.strictEqual(vm.getState().quota.chart.prediction!.runway, 'Stable');
    });

    test('switching Auto-Accept twice in a row ends where it started', async () => {
        await Promise.all([vm.toggleAutoAccept(), vm.toggleAutoAccept()]);
        assert.strictEqual(vm.getState().automation.enabled, false);
        assert.strictEqual(configManager.get('system.autoAccept', false), false);
    });

    test('deleteTask refreshes the tree when a file could not be deleted', async () => {
        let scans = 0;
        const getCacheInfo = mockCache.getCacheInfo;
        mockCache.getCacheInfo = async () => { scans++; return getCacheInfo(); };
        mockCache.deleteTask = async () => { throw new Error('EBUSY'); };
        const confirm = sinon.stub(vscode.window, 'showWarningMessage').resolves('Delete' as any);
        try {
            await assert.rejects(vm.deleteTask('task-1'), /EBUSY/);
        } finally {
            confirm.restore();
        }
        assert.strictEqual(scans, 1);
    });

    suite('Auto-Accept toggle when the setting cannot be written', () => {
        const createVm = (initial: boolean) => {
            vm.dispose();
            const calls: string[] = [];
            const reader = new MockConfigReader() as MockConfigReader & IConfigReader;
            reader.set('system.autoAccept', initial);
            reader.update = async () => { throw new Error('settings.json is invalid'); };
            vm = new AppViewModel(mockQuota, mockCache, mockStorage, new ConfigManager(reader), strategyManager, {
                ...defaultMockAutomationService,
                start: () => { calls.push('start'); },
                stop: () => { calls.push('stop'); }
            }, defaultMockContextService);
            const pushed: boolean[] = [];
            vm.onStateChange(state => { pushed.push(state.automation.enabled); });
            return { calls, pushed };
        };

        test('turning on does not start the automation', async () => {
            const { calls, pushed } = createVm(false);
            await assert.rejects(vm.toggleAutoAccept(), /settings\.json/);
            assert.deepStrictEqual(calls, []);
            assert.strictEqual(pushed.at(-1), false);
        });

        test('turning off stops it, shows it, and an unrelated setting change does not restart it', async () => {
            const { calls, pushed } = createVm(true);
            await assert.rejects(vm.toggleAutoAccept(), /settings\.json/);
            assert.strictEqual(pushed.at(-1), false);
            await vm.onConfigurationChanged();
            assert.deepStrictEqual(calls, ['start', 'stop']);
        });
    });

    suite('Abnormal quota drain alerts', () => {
        const makeSnapshot = (remainingPercentage: number): QuotaSnapshot => ({
            timestamp: new Date(),
            models: [{
                modelId: 'MODEL_PLACEHOLDER_M47',
                label: 'Gemini 3 Flash',
                remainingPercentage,
                isExhausted: false,
                resetTime: new Date(Date.now() + 60 * 60 * 1000),
                timeUntilReset: '1h'
            }]
        });

        setup(() => {
            (vscode.window as any).lastWarningMessage = undefined;
            (vscode.window as any).state.focused = true;
        });

        teardown(() => {
            (vscode.window as any).state.focused = true;
        });

        test('should warn when quota dropped while the IDE was closed', async () => {
            const now = Date.now();
            mockStorage.getRecentHistory = () => [{
                timestamp: now - 5 * 60 * 1000,
                usage: { gemini: 90 }
            }];
            mockStorage.getLastSnapshot = <T>() => makeSnapshot(90) as T;
            mockQuota.fetchQuota = async () => makeSnapshot(80);

            await vm.refreshQuota();

            assert.match(
                (vscode.window as any).lastWarningMessage || '',
                /^Abnormal quota drain:/
            );
        });

        test('should not treat a fallback reset timestamp as a real offline reset', async () => {
            const now = Date.now();
            mockStorage.getRecentHistory = () => [{
                timestamp: now - 2 * 60 * 60 * 1000,
                usage: { gemini: 90 }
            }];
            const stored = makeSnapshot(90);
            stored.models[0].resetTime = new Date(now - 60 * 60 * 1000);
            stored.models[0].resetTimeIsFallback = true;
            mockStorage.getLastSnapshot = <T>() => stored as T;
            mockQuota.fetchQuota = async () => makeSnapshot(80);

            await vm.refreshQuota();

            assert.match(
                (vscode.window as any).lastWarningMessage || '',
                /^Abnormal quota drain:/
            );
        });

        test('should treat a 5-hour bucket reset as an offline reset when the model row carries the weekly reset', async () => {
            const now = Date.now();
            mockStorage.getRecentHistory = () => [{
                timestamp: now - 2 * 60 * 60 * 1000,
                usage: { gemini: 90 }
            }];
            const withFiveHour = (remaining: number): QuotaSnapshot => {
                const snapshot = makeSnapshot(remaining);
                // Under a weekly constraint the model row reports the weekly reset
                snapshot.models[0].resetTime = new Date(now + 3 * 24 * 60 * 60 * 1000);
                snapshot.models[0].timeUntilReset = '3d';
                snapshot.fiveHourLimits = [{
                    bucketId: 'gemini-5h',
                    window: '5h',
                    remainingPercentage: remaining,
                    resetTime: new Date(now - 60 * 60 * 1000)
                }];
                return snapshot;
            };
            mockStorage.getLastSnapshot = <T>() => withFiveHour(90) as T;
            mockQuota.fetchQuota = async () => withFiveHour(80);

            await vm.refreshQuota();

            assert.strictEqual((vscode.window as any).lastWarningMessage, undefined);
        });

        test('should require an unfocused window before accumulating idle drain', async () => {
            const realNow = Date.now;
            const start = 1_700_000_000_000;
            let windowListener: ((e: vscode.WindowState) => void) | undefined;
            const windowStub = sinon.stub(vscode.window, 'onDidChangeWindowState').callsFake(listener => {
                windowListener = listener;
                return { dispose: () => { } };
            });

            try {
                global.Date.now = () => start;
                vm.dispose();
                vm = new AppViewModel(
                    mockQuota,
                    mockCache,
                    mockStorage,
                    configManager,
                    strategyManager,
                    defaultMockAutomationService, defaultMockContextService
                );

                mockQuota.fetchQuota = async () => makeSnapshot(100);
                await vm.refreshQuota();

                global.Date.now = () => start + 11 * 60 * 1000;
                mockQuota.fetchQuota = async () => makeSnapshot(94);
                await vm.refreshQuota();
                assert.strictEqual((vscode.window as any).lastWarningMessage, undefined);

                (vscode.window as any).state.focused = false;
                windowListener?.({ focused: false, active: false });
                global.Date.now = () => start + 22 * 60 * 1000;
                mockQuota.fetchQuota = async () => makeSnapshot(88);
                await vm.refreshQuota();
                assert.match(
                    (vscode.window as any).lastWarningMessage || '',
                    /^Abnormal quota drain:/
                );
            } finally {
                global.Date.now = realNow;
                windowStub.restore();
            }
        });

        test('should not blame idle drain on a drop that happened while focused', async () => {
            const clock = sinon.useFakeTimers({ now: Date.now(), toFake: ['Date'] });
            let windowListener: ((e: vscode.WindowState) => void) | undefined;
            const windowStub = sinon.stub(vscode.window, 'onDidChangeWindowState').callsFake(listener => {
                windowListener = listener;
                return { dispose: () => { } };
            });
            try {
                vm.dispose();
                vm = new AppViewModel(mockQuota, mockCache, mockStorage, configManager, strategyManager, defaultMockAutomationService, defaultMockContextService);
                mockQuota.fetchQuota = async () => makeSnapshot(60);
                await vm.refreshQuota();

                // Focused for 60 minutes, blurred one second before the next poll
                clock.tick(60 * 60 * 1000);
                (vscode.window as any).state.focused = false;
                windowListener?.({ focused: false, active: false });
                clock.tick(1000);
                mockQuota.fetchQuota = async () => makeSnapshot(54);
                await vm.refreshQuota();

                assert.strictEqual((vscode.window as any).lastWarningMessage, undefined);
            } finally {
                windowStub.restore();
                clock.restore();
            }
        });

        test('should warn when quota keeps dropping long after the window lost focus', async () => {
            const clock = sinon.useFakeTimers({ now: Date.now(), toFake: ['Date'] });
            let windowListener: ((e: vscode.WindowState) => void) | undefined;
            const windowStub = sinon.stub(vscode.window, 'onDidChangeWindowState').callsFake(listener => {
                windowListener = listener;
                return { dispose: () => { } };
            });
            try {
                vm.dispose();
                vm = new AppViewModel(mockQuota, mockCache, mockStorage, configManager, strategyManager, defaultMockAutomationService, defaultMockContextService);
                mockQuota.fetchQuota = async () => makeSnapshot(100);
                await vm.refreshQuota();

                clock.tick(60 * 1000);
                (vscode.window as any).state.focused = false;
                windowListener?.({ focused: false, active: false });

                clock.tick(11 * 60 * 1000);
                await vm.refreshQuota();
                clock.tick(11 * 60 * 1000);
                mockQuota.fetchQuota = async () => makeSnapshot(97);
                await vm.refreshQuota();
                assert.strictEqual((vscode.window as any).lastWarningMessage, undefined);

                clock.tick(11 * 60 * 1000);
                mockQuota.fetchQuota = async () => makeSnapshot(94);
                await vm.refreshQuota();
                assert.match(
                    (vscode.window as any).lastWarningMessage || '',
                    /with no editor activity/
                );
            } finally {
                windowStub.restore();
                clock.restore();
            }
        });
    });

    test('getSidebarData should include current and previous seven-day usage totals', () => {
        const queriedGroups: string[] = [];
        const todayStart = new Date(Date.now());
        todayStart.setHours(0, 0, 0, 0);
        const dayStarts = Array.from({ length: 14 }, (_, index) => {
            const date = new Date(todayStart);
            date.setDate(date.getDate() - (13 - index));
            return date.getTime();
        });
        mockStorage.getDailyConsumption = (groupId, days, maxSampleGapMs) => {
            queriedGroups.push(groupId);
            assert.strictEqual(days, 14);
            assert.strictEqual(maxSampleGapMs, 10 * 60 * 1000);
            return dayStarts.map((dayStart, index) => ({
                dayStart,
                usage: index < 7 ? 1 : 2,
                hasData: true
            }));
        };

        const weekly = vm.getSidebarData().weekly;

        assert.deepStrictEqual(queriedGroups, ['gemini', 'non-google']);
        assert.ok(weekly);
        assert.strictEqual(weekly.days.length, 7);
        assert.strictEqual(weekly.days[6].items.length, 2);
        assert.strictEqual(weekly.total, 28);
        assert.strictEqual(weekly.previousTotal, 14);
    });

    test('getSidebarData should align quota pools by local day instead of array index', () => {
        const todayStart = new Date(Date.now());
        todayStart.setHours(0, 0, 0, 0);
        const makeDayStarts = (lastDayOffset: number) => Array.from({ length: 14 }, (_, index) => {
            const date = new Date(todayStart);
            date.setDate(date.getDate() - (13 - index) + lastDayOffset);
            return date.getTime();
        });
        mockStorage.getDailyConsumption = groupId => {
            const dayStarts = makeDayStarts(groupId === 'gemini' ? 0 : -1);
            return dayStarts.map(dayStart => ({ dayStart, usage: 1, hasData: true }));
        };

        const weekly = vm.getSidebarData().weekly;

        assert.ok(weekly);
        assert.strictEqual(weekly.days[6].dayStart, todayStart.getTime());
        // The label date is the host's calendar date, independent of the Webview's time zone
        assert.strictEqual(
            new Date(weekly.days[6].labelDate).toISOString().slice(0, 10),
            `${todayStart.getFullYear()}-${String(todayStart.getMonth() + 1).padStart(2, '0')}-${String(todayStart.getDate()).padStart(2, '0')}`
        );
        assert.deepStrictEqual(weekly.days[6].items.map(item => item.label), ['Gemini']);
        assert.deepStrictEqual(weekly.days[5].items.map(item => item.label), ['Gemini', 'Claude']);
        assert.strictEqual(weekly.total, 13);
        assert.strictEqual(weekly.previousTotal, 14);
    });

    test('restoreFromCache should fire change events when something was restored', () => {
        mockStorage.getLastViewState = <T>() => vm.getState().quota as T;
        const fired: string[] = [];
        const disposables = [
            vm.onQuotaChange(() => fired.push('quota')),
            vm.onCacheChange(() => fired.push('cache')),
            vm.onTreeChange(() => fired.push('tree')),
            vm.onStateChange(() => fired.push('state'))
        ];

        assert.strictEqual(vm.restoreFromCache(), true);
        assert.deepStrictEqual(fired, ['quota', 'cache', 'tree', 'state']);
        disposables.forEach(d => d.dispose());
    });

    test('restoreFromCache should fire no events when nothing was cached', () => {
        let fired = false;
        const disposable = vm.onStateChange(() => { fired = true; });

        assert.strictEqual(vm.restoreFromCache(), false);
        assert.strictEqual(fired, false);
        disposable.dispose();
    });

    test('restoreFromCache should normalize reset timestamps serialized as strings', () => {
        const cachedQuota = vm.getState().quota;
        const cachedSnapshot = {
            timestamp: new Date().toISOString(),
            models: [{
                modelId: 'MODEL_PLACEHOLDER_M47',
                label: 'Gemini 3 Flash',
                remainingPercentage: 50,
                isExhausted: false,
                resetTime: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
                timeUntilReset: '1h'
            }]
        } as unknown as QuotaSnapshot;
        mockStorage.getLastViewState = <T>() => cachedQuota as T;
        mockStorage.getLastSnapshot = <T>() => cachedSnapshot as T;

        assert.strictEqual(vm.restoreFromCache(), true);
        const gemini = vm.getState().quota.displayItems[0];
        assert.strictEqual(typeof gemini?.resetDate, 'number');
    });

    test('dispose should invalidate a quota fetch that is still in flight', async () => {
        let resolveFetch!: (snapshot: QuotaSnapshot) => void;
        let recordCount = 0;
        mockQuota.fetchQuota = () => new Promise(resolve => { resolveFetch = resolve; });
        mockStorage.recordQuotaPoint = async () => { recordCount++; };

        const refresh = vm.refreshQuota();
        vm.dispose();
        resolveFetch({ timestamp: new Date(), models: [] });
        await refresh;

        assert.strictEqual(recordCount, 0);
    });

    test('serialized quota updates should not let an older refresh overwrite a newer one', async () => {
        const snapshot = (remainingPercentage: number): QuotaSnapshot => ({
            timestamp: new Date(),
            models: [{
                modelId: 'MODEL_PLACEHOLDER_M47',
                label: 'Gemini 3 Flash',
                remainingPercentage,
                isExhausted: false,
                resetTime: new Date(Date.now() + 60 * 60 * 1000),
                timeUntilReset: '1h'
            }]
        });
        let firstRecordStarted!: () => void;
        const firstRecord = new Promise<void>(resolve => { firstRecordStarted = resolve; });
        let releaseFirstRecord!: () => void;
        const firstRecordBlocked = new Promise<void>(resolve => { releaseFirstRecord = resolve; });
        let recordCount = 0;
        mockStorage.recordQuotaPoint = async () => {
            recordCount++;
            if (recordCount === 1) {
                firstRecordStarted();
                await firstRecordBlocked;
            }
        };

        mockQuota.fetchQuota = async () => snapshot(50);
        const olderRefresh = vm.refreshQuota();
        await firstRecord;
        mockQuota.fetchQuota = async () => snapshot(40);
        const newerRefresh = vm.refreshQuota();
        releaseFirstRecord();
        await Promise.all([olderRefresh, newerRefresh]);

        const gemini = vm.getState().quota.groups.find(group => group.id === 'gemini');
        assert.strictEqual(gemini?.remaining, 40);
    });
    suite('Configuration change re-render', () => {
        const makeSnapshot = (remainingPercentage: number): QuotaSnapshot => ({
            timestamp: new Date(),
            models: [{
                modelId: 'MODEL_PLACEHOLDER_M47',
                label: 'Gemini 3 Flash',
                remainingPercentage,
                isExhausted: false,
                resetTime: new Date(Date.now() + 60 * 60 * 1000),
                timeUntilReset: '1h'
            }]
        });

        setup(() => {
            (vscode.window as any).lastWarningMessage = undefined;
        });

        const restoreSnapshot = (remainingPercentage: number) => {
            const cachedQuota = vm.getState().quota;
            const snapshot = makeSnapshot(remainingPercentage);
            mockStorage.getLastViewState = <T>() => cachedQuota as T;
            mockStorage.getLastSnapshot = <T>() => snapshot as T;
            assert.strictEqual(vm.restoreFromCache(), true);
        };

        test('config change keeps a failed connection status and writes nothing', async () => {
            restoreSnapshot(70);
            vm.setConnectionStatus('failed', 'no_process');
            let records = 0;
            let snapshotWrites = 0;
            mockStorage.recordQuotaPoint = async () => { records++; };
            mockStorage.setLastSnapshot = async () => { snapshotWrites++; };
            let quotaEvents = 0;
            const sub = vm.onQuotaChange(() => { quotaEvents++; });

            configReader.set('dashboard.historyRange', 30);
            await vm.onConfigurationChanged();
            sub.dispose();

            assert.strictEqual(vm.getState().connectionStatus, 'failed');
            assert.strictEqual(vm.getState().failureReason, 'no_process');
            assert.strictEqual(records, 0);
            assert.strictEqual(snapshotWrites, 0);
            assert.strictEqual(quotaEvents, 1);
            assert.strictEqual(vm.getState().quota.groups.find(g => g.id === 'gemini')?.remaining, 70);
        });

        test('first live refresh after a config change still checks offline drain', async () => {
            mockStorage.getRecentHistory = () => [{ timestamp: Date.now() - 5 * 60 * 1000, usage: { gemini: 90 } }];
            restoreSnapshot(90);

            configReader.set('dashboard.historyRange', 30);
            await vm.onConfigurationChanged();
            mockQuota.fetchQuota = async () => makeSnapshot(80);
            await vm.refreshQuota();

            assert.match((vscode.window as any).lastWarningMessage || '', /while the IDE was closed/);
        });

        test('a refresh in flight during a config change still applies its value', async () => {
            mockQuota.fetchQuota = async () => makeSnapshot(60);
            await vm.refreshQuota();

            let resolveFetch!: (snapshot: QuotaSnapshot) => void;
            mockQuota.fetchQuota = () => new Promise(resolve => { resolveFetch = resolve; });
            const refresh = vm.refreshQuota();
            configReader.set('dashboard.historyRange', 30);
            await vm.onConfigurationChanged();
            resolveFetch(makeSnapshot(40));

            assert.strictEqual(await refresh, true);
            assert.strictEqual(vm.getState().quota.groups.find(g => g.id === 'gemini')?.remaining, 40);
            assert.strictEqual(vm.getState().connectionStatus, 'connected');
        });

        test('only cache settings trigger a cache rescan', async () => {
            restoreSnapshot(70);
            let scans = 0;
            mockCache.getCacheInfo = async () => {
                scans++;
                return { totalSize: 0, brainSize: 0, conversationsSize: 0, brainTasks: [], codeContexts: [] };
            };

            configReader.set('system.autoAccept', true);
            await vm.onConfigurationChanged();
            configReader.set('dashboard.viewMode', 'models');
            await vm.onConfigurationChanged();
            assert.strictEqual(scans, 0);

            configReader.set('cache.hideEmptyFolders', true);
            await vm.onConfigurationChanged();
            assert.strictEqual(scans, 1);
        });
    });

    test('refreshCache should keep the files of expanded folders', async () => {
        const tasks = [{ id: 'task-1', label: 'Task One', path: '/brain/task-1', size: 100, createdAt: 1000 }];
        const contexts = [{ id: 'ctx-1', name: 'Context One', size: 100, lastModified: 1000 }];
        mockCache.getCacheInfo = async () => ({ totalSize: 200, brainSize: 100, conversationsSize: 100, brainTasks: tasks, codeContexts: contexts });
        let taskLoads = 0;
        mockCache.getTaskFiles = async id => {
            taskLoads++;
            return [{ name: 'a.md', path: `/brain/${id}/a.md` }, { name: 'b.md', path: `/brain/${id}/b.md` }];
        };
        mockCache.getContextFiles = async id => [{ name: 'c.ts', path: `/ctx/${id}/c.ts` }];

        await vm.refreshCache();
        await vm.toggleTaskExpansion('task-1');
        await vm.toggleContextExpansion('ctx-1');
        await vm.refreshCache();

        const task = vm.getState().tree.tasks.folders.find(f => f.id === 'task-1');
        const ctx = vm.getState().tree.contexts.folders.find(f => f.id === 'ctx-1');
        assert.strictEqual(task?.expanded, true);
        assert.strictEqual(task?.files.length, 2);
        assert.strictEqual(ctx?.files.length, 1);
        assert.strictEqual(taskLoads, 1, 'cached files are reused');
    });

    test('checkCache should rescan disk before checking thresholds and notify on orphan-only auto-clean', async () => {
        let scans = 0;
        const overThresholdBytes = 150 * 1024 * 1024; // Exceeds 100 MB minimum warning threshold
        mockCache.getCacheInfo = async () => {
            scans++;
            return {
                totalSize: scans === 1 ? 1024 : overThresholdBytes,
                brainSize: 0,
                conversationsSize: scans === 1 ? 1024 : overThresholdBytes,
                brainTasks: [],
                codeContexts: []
            };
        };
        configReader.set('cache.warningSize', 100);
        configReader.set('cache.autoClean', false);

        await vm.refreshCache();
        assert.strictEqual(scans, 1);

        const warnStub = sinon.stub(vscode.window, 'showWarningMessage').resolves(undefined);
        const infoStub = sinon.stub(vscode.window, 'showInformationMessage').resolves(undefined);
        try {
            await vm.checkCache();
            assert.strictEqual(scans, 2, 'checkCache must rescan cache before evaluating thresholds');
            assert.strictEqual(vm.getState().cache.totalSize, overThresholdBytes);
            assert.strictEqual(warnStub.callCount, 1, 'Manual warning should fire once disk usage exceeds threshold');

            // Orphan-only auto-clean should also trigger completion info message
            configReader.set('cache.autoClean', true);
            mockCache.cleanCache = async () => ({
                deletedCount: 0,
                deletedConversationCount: 2,
                freedBytes: 50 * 1024 * 1024,
                failedCount: 0
            });
            await vm.checkCache();
            assert.strictEqual(infoStub.callCount, 1, 'Orphan-only auto-clean must show completion notification');
        } finally {
            warnStub.restore();
            infoStub.restore();
        }
    });

    test('reset refresh timer should not fire early for a reset beyond the setTimeout limit', async () => {
        const clock = sinon.useFakeTimers({ now: Date.now(), toFake: ['Date', 'setTimeout', 'clearTimeout'] });
        try {
            const dayMs = 24 * 60 * 60 * 1000;
            const resetTime = new Date(Date.now() + 30 * dayMs);
            let fetches = 0;
            mockQuota.fetchQuota = async () => {
                fetches++;
                return {
                    timestamp: new Date(),
                    models: [{
                        modelId: 'MODEL_PLACEHOLDER_M47',
                        label: 'Gemini 3 Flash',
                        remainingPercentage: 50,
                        isExhausted: false,
                        resetTime,
                        timeUntilReset: '30d'
                    }]
                };
            };

            await vm.refreshQuota();
            await clock.tickAsync(5000);
            assert.strictEqual(fetches, 1);

            await clock.tickAsync(30 * dayMs - 15_000);
            assert.strictEqual(fetches, 1, 'no refresh before the reset');

            await clock.tickAsync(60_000);
            assert.strictEqual(fetches, 2, 'one refresh after the reset');
        } finally {
            clock.restore();
        }
    });

    suite('Usage prediction', () => {
        const runPrediction = async (latestReset: number | null) => {
            const now = Date.now();
            configReader.set('dashboard.historyRange', 90);
            mockStorage.getLatestResetTime = groupId => (groupId === 'gemini' ? latestReset : null);
            mockStorage.calculateUsageBuckets = (displayMinutes, bucketMinutes) => {
                const bucketMs = bucketMinutes * 60 * 1000;
                const buckets = [];
                for (let end = now; end > now - displayMinutes * 60 * 1000; end -= bucketMs) {
                    buckets.unshift({
                        startTime: end - bucketMs,
                        endTime: end,
                        items: end === now ? [{ groupId: 'gemini', usage: 5, color: '' }] : []
                    });
                }
                return buckets;
            };
            mockQuota.fetchQuota = async () => ({
                timestamp: new Date(),
                models: [{
                    modelId: 'MODEL_PLACEHOLDER_M47',
                    label: 'Gemini 3 Flash',
                    remainingPercentage: 95,
                    isExhausted: false,
                    resetTime: new Date(now + 4.8 * 60 * 60 * 1000),
                    timeUntilReset: '4h 48m'
                }]
            });
            await vm.refreshQuota();
            return vm.getState().quota.chart.prediction!;
        };

        test('rate after a reset is measured over the time since the reset', async () => {
            const prediction = await runPrediction(Date.now() - 10 * 60 * 1000);
            assert.ok(Math.abs(prediction.usageRate - 30) < 0.5, `usageRate ${prediction.usageRate}`);
            assert.notStrictEqual(prediction.runway, 'Stable');
        });

        test('rate without a reset in the window still uses the whole history range', async () => {
            const prediction = await runPrediction(null);
            assert.ok(Math.abs(prediction.usageRate - 5 / 1.5) < 0.01, `usageRate ${prediction.usageRate}`);
        });

        test('rate excludes pre-reset consumption in a bucket straddling latestReset', async () => {
            const now = Date.now();
            const resetAt = now - 10 * 60 * 1000; // straddles [now - 12m, now - 8m] for 4-min buckets
            configReader.set('dashboard.historyRange', 90);
            mockStorage.getLatestResetTime = groupId => (groupId === 'gemini' ? resetAt : null);
            mockStorage.getRecentHistory = () => [
                { timestamp: resetAt - 60_000, usage: { gemini: 25 } },
                { timestamp: resetAt, usage: { gemini: 100 }, resets: ['gemini'] },
                { timestamp: resetAt + 60_000, usage: { gemini: 99 } },
                { timestamp: now - 60_000, usage: { gemini: 94 } },
            ];
            mockStorage.calculateUsageBuckets = (displayMinutes, bucketMinutes) => {
                const bucketMs = bucketMinutes * 60 * 1000;
                const buckets = [];
                for (let end = now; end > now - displayMinutes * 60 * 1000; end -= bucketMs) {
                    const start = end - bucketMs;
                    const items = [];
                    if (start < resetAt && end > resetAt) {
                        items.push({ groupId: 'gemini', usage: 30, color: '' }); // polluted by pre-reset consumption
                    } else if (end === now) {
                        items.push({ groupId: 'gemini', usage: 5, color: '' });
                    }
                    buckets.unshift({ startTime: start, endTime: end, items });
                }
                return buckets;
            };
            mockQuota.fetchQuota = async () => ({
                timestamp: new Date(),
                models: [{
                    modelId: 'MODEL_PLACEHOLDER_M47',
                    label: 'Gemini 3 Flash',
                    remainingPercentage: 94,
                    isExhausted: false,
                    resetTime: new Date(now + 4.8 * 60 * 60 * 1000),
                    timeUntilReset: '4h 48m'
                }]
            });

            await vm.refreshQuota();
            const rate = vm.getState().quota.chart.prediction!.usageRate;
            // Only 1pp (in straddling bucket post-reset) + 5pp = 6pp over 10m = 36pp/h (not 35pp/10m = 210pp/h)
            assert.ok(Math.abs(rate - 36) < 0.5, `Expected ~36pp/h post-reset rate, got ${rate}`);
        });

        test('straddling non-final bucket does not double-count a sample at its exact endTime boundary', async () => {
            const now = Date.now();
            const resetAt = now - 10 * 60 * 1000; // straddles non-final bucket [now - 12m, now - 8m]
            const boundary = now - 8 * 60 * 1000;  // exact endTime of straddling bucket (= startTime of next bucket)
            configReader.set('dashboard.historyRange', 90);
            mockStorage.getLatestResetTime = groupId => (groupId === 'gemini' ? resetAt : null);
            mockStorage.getRecentHistory = () => [
                { timestamp: resetAt, usage: { gemini: 100 }, resets: ['gemini'] },
                { timestamp: resetAt + 60_000, usage: { gemini: 99 } }, // +1pp inside [resetAt, boundary)
                { timestamp: boundary, usage: { gemini: 95 } },         // +4pp assigned to next bucket [boundary, now - 4m)
            ];
            mockStorage.calculateUsageBuckets = (displayMinutes, bucketMinutes) => {
                const bucketMs = bucketMinutes * 60 * 1000;
                const buckets = [];
                for (let end = now; end > now - displayMinutes * 60 * 1000; end -= bucketMs) {
                    const start = end - bucketMs;
                    const items = [];
                    if (start < resetAt && end > resetAt) {
                        items.push({ groupId: 'gemini', usage: 20, color: '' });
                    } else if (start === boundary) {
                        items.push({ groupId: 'gemini', usage: 4, color: '' }); // already accounts for the boundary sample
                    }
                    buckets.unshift({ startTime: start, endTime: end, items });
                }
                return buckets;
            };
            mockQuota.fetchQuota = async () => ({
                timestamp: new Date(),
                models: [{
                    modelId: 'MODEL_PLACEHOLDER_M47',
                    label: 'Gemini 3 Flash',
                    remainingPercentage: 95,
                    isExhausted: false,
                    resetTime: new Date(now + 4.8 * 60 * 60 * 1000),
                    timeUntilReset: '4h 48m'
                }]
            });

            await vm.refreshQuota();
            const rate = vm.getState().quota.chart.prediction!.usageRate;
            // Post-reset total is 1pp + 4pp = 5pp over 10m = 30pp/h (not 1 + 4 + 4 = 9pp = 54pp/h)
            assert.ok(Math.abs(rate - 30) < 0.5, `Expected ~30pp/h without boundary double-count, got ${rate}`);
        });
    });

    test('cache.hideEmptyFolders filters 0-byte tasks and code contexts in refreshCache and restoreFromCache', async () => {
        const tasks = [
            { id: 't-empty', label: 'Empty Task', path: '/brain/t-empty', size: 0, createdAt: 100 },
            { id: 't-full', label: 'Full Task', path: '/brain/t-full', size: 512, createdAt: 200 },
        ];
        const contexts = [
            { id: 'c-empty', name: 'Empty Ctx', size: 0, lastModified: 100 },
            { id: 'c-full', name: 'Full Ctx', size: 256, lastModified: 200 },
        ];
        mockCache.getCacheInfo = async () => ({
            totalSize: 768,
            brainSize: 512,
            conversationsSize: 256,
            brainTasks: tasks,
            codeContexts: contexts,
        });
        mockStorage.getLastTreeState = () => ({
            brainTasks: tasks.map(t => ({ id: t.id, title: t.label, size: String(t.size), lastModified: t.createdAt })),
            codeContexts: contexts.map(c => ({ ...c, size: String(c.size) })),
            brainExpanded: true,
            contextsExpanded: true,
        });

        configReader.set('cache.hideEmptyFolders', true);
        await vm.refreshCache();
        assert.deepStrictEqual(vm.getState().tree.tasks.folders.map(f => f.id), ['t-full']);
        assert.deepStrictEqual(vm.getState().tree.contexts.folders.map(f => f.id), ['c-full']);

        const vmRestored = new AppViewModel(mockQuota, mockCache, mockStorage, configManager, strategyManager, defaultMockAutomationService, defaultMockContextService);
        try {
            vmRestored.restoreFromCache();
            assert.deepStrictEqual(vmRestored.getState().tree.tasks.folders.map(f => f.id), ['t-full']);
            assert.deepStrictEqual(vmRestored.getState().tree.contexts.folders.map(f => f.id), ['c-full']);
        } finally {
            vmRestored.dispose();
        }
    });

    test('low-quota and weekly notifications also trigger for inactive pools', async () => {
        const warnStub = sinon.stub(vscode.window, 'showWarningMessage').resolves(undefined);
        const now = Date.now();
        try {
            mockQuota.fetchQuota = async () => ({
                timestamp: new Date(),
                models: [
                    // Gemini drops 5pp so it is selected as activeGroup, well above warning threshold
                    { modelId: 'MODEL_PLACEHOLDER_M47', label: 'Gemini 3 Flash', remainingPercentage: 95, isExhausted: false, resetTime: new Date(now + 3600_000), timeUntilReset: '1h' },
                    // Inactive non-google pool is critically low
                    { modelId: 'MODEL_PLACEHOLDER_M35', label: 'Claude Sonnet 4.6 (Thinking)', remainingPercentage: 10, isExhausted: false, resetTime: new Date(now + 3600_000), timeUntilReset: '1h' },
                ],
                weeklyLimits: [
                    { bucketId: 'gemini-weekly', remainingFraction: 0.9, remainingPercentage: 90, resetDate: now + 86400_000 },
                    { bucketId: 'claude-weekly', remainingFraction: 0, remainingPercentage: 0, resetDate: now + 86400_000 },
                ],
            });
            await vm.refreshQuota();
            assert.strictEqual(vm.getState().quota.activeGroupId, 'gemini');
            assert.ok(warnStub.callCount >= 1, 'Inactive pool low quota / weekly exhaustion must still warn');
        } finally {
            warnStub.restore();
        }
    });

    test('idle drain skips alert when another IDE window recorded recent editor activity', async () => {
        const warnStub = sinon.stub(vscode.window, 'showWarningMessage').resolves(undefined);
        const clock = sinon.useFakeTimers({ now: 10_000_000, toFake: ['Date'] });
        let lastExternalActivity = 10_000_000;
        const multiWinStorage: IStorageService = {
            ...mockStorage,
            getLastEditorActivityTime: () => lastExternalActivity,
            setLastEditorActivityTime: async (ts: number) => { lastExternalActivity = ts; },
        };
        const bgVm = new AppViewModel(mockQuota, mockCache, multiWinStorage, configManager, strategyManager, defaultMockAutomationService, defaultMockContextService);
        const origFocus = vscode.window.state.focused;
        try {
            (vscode.window.state as { focused: boolean }).focused = false;
            (bgVm as unknown as { _idleSinceTs: number | null; _lastActivityTs: number })._idleSinceTs = 10_000_000;
            (bgVm as unknown as { _idleSinceTs: number | null; _lastActivityTs: number })._lastActivityTs = 10_000_000;

            mockQuota.fetchQuota = async () => ({
                timestamp: new Date(),
                models: [{ modelId: 'MODEL_PLACEHOLDER_M47', label: 'Gemini 3 Flash', remainingPercentage: 100, isExhausted: false, resetTime: new Date(Date.now() + 3600_000), timeUntilReset: '1h' }],
            });
            await bgVm.refreshQuota();

            // Advance 12 minutes; another window had editor activity 2 minutes ago
            clock.setSystemTime(10_000_000 + 12 * 60_000);
            lastExternalActivity = Date.now() - 2 * 60_000;

            mockQuota.fetchQuota = async () => ({
                timestamp: new Date(),
                models: [{ modelId: 'MODEL_PLACEHOLDER_M47', label: 'Gemini 3 Flash', remainingPercentage: 90, isExhausted: false, resetTime: new Date(Date.now() + 3600_000), timeUntilReset: '1h' }],
            });
            await bgVm.refreshQuota();

            assert.strictEqual(warnStub.callCount, 0, 'Recent activity in another window must suppress background idle-drain warning');
        } finally {
            (vscode.window.state as { focused: boolean }).focused = origFocus;
            bgVm.dispose();
            clock.restore();
            warnStub.restore();
        }
    });

    test('refreshQuota clears failureReason and config change routes through registered quota refresh handler', async () => {
        vm.setConnectionStatus('failed', 'no_process');
        let handlerCalls = 0;
        vm.setQuotaRefreshHandler(async () => {
            handlerCalls++;
            return true;
        });

        await vm.onConfigurationChanged();
        assert.strictEqual(handlerCalls, 1, 'onConfigurationChanged with no snapshot should route through quotaRefreshHandler');

        mockQuota.fetchQuota = async () => ({
            timestamp: new Date(),
            models: [{ modelId: 'MODEL_PLACEHOLDER_M47', label: 'Gemini 3 Flash', remainingPercentage: 90, isExhausted: false, resetTime: new Date(Date.now() + 3600_000), timeUntilReset: '1h' }],
        });
        assert.strictEqual(await vm.refreshQuota(), true);
        assert.strictEqual(vm.getState().connectionStatus, 'connected');
        assert.strictEqual(vm.getState().failureReason, null);
    });

    test('#24 observeContext only triggers compression when checkpointIndex increases, not on revert 0 -> -1', async () => {
        const infoStub = sinon.stub(vscode.window, 'showInformationMessage').resolves(undefined);
        let ctx: ConversationContext | null = null;
        const customVm = new AppViewModel(
            mockQuota,
            mockCache,
            mockStorage,
            configManager,
            strategyManager,
            defaultMockAutomationService,
            { setServerInfo: () => { }, fetchContext: async () => ctx }
        );

        try {
            const makeCtx = (cp: number, subCp: number): ConversationContext => ({
                cascadeId: 'conv-1',
                title: 'Main',
                stepCount: 1,
                running: true,
                model: 'Gemini',
                usedTokens: 1000,
                maxTokens: 10000,
                checkpointIndex: cp,
                truncated: false,
                agents: [{
                    cascadeId: 'sub-1',
                    label: 'Sub',
                    isSubagent: true,
                    running: true,
                    model: 'Gemini',
                    usedTokens: 500,
                    maxTokens: 10000,
                    checkpointIndex: subCp,
                    truncated: false,
                }]
            });

            // Initial observation at checkpointIndex 0, subagent 0 (never emits notification)
            ctx = makeCtx(0, 0);
            await customVm.refreshContext();
            assert.strictEqual(infoStub.callCount, 0);
            assert.strictEqual(customVm.getSidebarData().context?.compressedAt, null);
            assert.strictEqual(customVm.getSidebarData().context?.agents?.[0].compressedAt, null);

            // Revert/edit drops checkpointIndex 0 -> -1: must NOT trigger compression
            ctx = makeCtx(-1, -1);
            await customVm.refreshContext();
            assert.strictEqual(infoStub.callCount, 0, 'checkpointIndex 0 -> -1 must not fire compression notification');
            assert.strictEqual(customVm.getSidebarData().context?.compressedAt, null);
            assert.strictEqual(customVm.getSidebarData().context?.agents?.[0].compressedAt, null);

            // Increasing -1 -> 0 DOES trigger compression
            ctx = makeCtx(0, 0);
            await customVm.refreshContext();
            assert.strictEqual(infoStub.callCount, 1, 'checkpointIndex -1 -> 0 must fire compression notification');
            assert.ok(customVm.getSidebarData().context?.compressedAt !== null);
            assert.ok(customVm.getSidebarData().context?.agents?.[0].compressedAt !== null);
        } finally {
            infoStub.restore();
            customVm.dispose();
        }
    });

    test('#25 snapshot omitting userInfo/tokenUsage clears stale user/tokenUsage in state, storage, and sidebar data', async () => {
        let savedUser: unknown = 'unset';
        let savedToken: unknown = 'unset';
        mockStorage.setLastUserInfo = async (u) => { savedUser = u; };
        mockStorage.setLastTokenUsage = async (t) => { savedToken = t; };

        let nextSnapshot: QuotaSnapshot | null = {
            timestamp: new Date(),
            userInfo: { email: 'a@example.com', tier: 'Pro' },
            tokenUsage: { promptCredits: { available: 10, monthly: 100, usedPercentage: 90, remainingPercentage: 10 }, totalAvailable: 10, totalMonthly: 100, overallRemainingPercentage: 10 },
            models: [{ modelId: 'MODEL_PLACEHOLDER_M47', label: 'Gemini 3 Flash', remainingPercentage: 80, isExhausted: false, resetTime: new Date(Date.now() + 3600_000), timeUntilReset: '1h' }]
        };
        mockQuota.fetchQuota = async () => nextSnapshot;

        await vm.refreshQuota();
        assert.strictEqual(vm.getState().user?.email, 'a@example.com');
        assert.ok(vm.getState().tokenUsage?.promptCredits);

        // Next poll omits userInfo and tokenUsage
        nextSnapshot = {
            timestamp: new Date(),
            models: [{ modelId: 'MODEL_PLACEHOLDER_M47', label: 'Gemini 3 Flash', remainingPercentage: 75, isExhausted: false, resetTime: new Date(Date.now() + 3600_000), timeUntilReset: '1h' }]
        };
        await vm.refreshQuota();

        assert.strictEqual(vm.getState().user, undefined);
        assert.strictEqual(vm.getState().tokenUsage, undefined);
        assert.strictEqual(savedUser, null);
        assert.strictEqual(savedToken, null);
        assert.strictEqual(vm.getSidebarData().user, null);
        assert.strictEqual(vm.getSidebarData().tokenUsage, null);
    });

    test('#26 cleanCache, performAutoClean, and collapse+re-expand clear stale file caches', async () => {
        let taskFiles = [{ name: 'old.md', path: '/brain/t1/old.md' }];
        let contextFiles = [{ name: 'ctx1.pb', path: '/conv/c1/ctx1.pb' }];
        let taskCalls = 0;
        let ctxCalls = 0;
        mockCache.getTaskFiles = async () => { taskCalls++; return taskFiles; };
        mockCache.getContextFiles = async () => { ctxCalls++; return contextFiles; };
        mockCache.getCacheInfo = async () => ({
            totalSize: 100,
            brainSize: 50,
            conversationsSize: 50,
            brainTasks: [{ id: 't1', label: 'Task 1', path: '/brain/t1', size: 50, createdAt: 1 }],
            codeContexts: [{ id: 'c1', name: 'Ctx 1', path: '/conv/c1', size: 50, lastModified: 1 }]
        });

        await vm.refreshCache();
        await vm.toggleTaskExpansion('t1');
        await vm.toggleContextExpansion('c1');
        assert.strictEqual(taskCalls, 1);
        assert.strictEqual(ctxCalls, 1);

        // Collapse both, update underlying files on disk, re-expand -> must reload
        await vm.toggleTaskExpansion('t1');
        await vm.toggleContextExpansion('c1');
        taskFiles = [{ name: 'new.md', path: '/brain/t1/new.md' }];
        contextFiles = [{ name: 'ctx2.pb', path: '/conv/c1/ctx2.pb' }];
        await vm.toggleTaskExpansion('t1');
        await vm.toggleContextExpansion('c1');
        assert.strictEqual(taskCalls, 2);
        assert.strictEqual(ctxCalls, 2);
        assert.deepStrictEqual(vm.getState().tree.tasks.folders[0].files, [{ name: 'new.md', path: '/brain/t1/new.md' }]);
        assert.deepStrictEqual(vm.getState().tree.contexts.folders[0].files, [{ name: 'ctx2.pb', path: '/conv/c1/ctx2.pb' }]);

        // performAutoClean keeps folder expanded on disk, updates disk files -> must clear cache & reload
        configReader.set('cache.autoClean', true);
        taskFiles = [{ name: 'after-auto.md', path: '/brain/t1/after-auto.md' }];
        mockCache.cleanCache = async () => ({ deletedCount: 1, deletedConversationCount: 0, freedBytes: 10, failedCount: 0 });
        await vm.performAutoClean();
        assert.deepStrictEqual(vm.getState().tree.tasks.folders[0].files, [{ name: 'after-auto.md', path: '/brain/t1/after-auto.md' }]);
    });

    test('#10 formatRunwayDuration handles rounding boundaries without overflow (0m, 60m, 24h, 7d, 1w 7d)', () => {
        const fmt = (vm as unknown as { formatRunwayDuration(hours: number): string }).formatRunwayDuration.bind(vm);
        assert.strictEqual(fmt(0.001), '~1m');
        assert.strictEqual(fmt(0.995), '~1h');
        assert.strictEqual(fmt(23.6), '~1d');
        assert.strictEqual(fmt(6.6 * 24), '~1w');
        assert.strictEqual(fmt(13.6 * 24), '~2w');
    });

    test('#11 getHoursUntilResetForGroup returns null when non-disabled fiveHour bucket has missing or past resetDate', () => {
        const now = Date.now();
        const vmInternal = vm as unknown as {
            _lastSnapshot: QuotaSnapshot | null;
            getHoursUntilResetForGroup(groupId: string): number | null;
        };
        const snapshot: QuotaSnapshot = {
            timestamp: new Date(now),
            fiveHourLimits: [{
                bucketId: 'gemini-5h',
                remainingPercentage: 80,
                disabled: false,
                resetTime: new Date(now - 60_000)
            }],
            models: [{
                modelId: 'MODEL_PLACEHOLDER_M47',
                label: 'Gemini 3 Flash',
                remainingPercentage: 80,
                isExhausted: false,
                resetTime: new Date(now + 48 * 3600_000),
                timeUntilReset: '2d'
            }]
        };
        vmInternal._lastSnapshot = snapshot;
        assert.strictEqual(vmInternal.getHoursUntilResetForGroup('gemini'), null);

        snapshot.fiveHourLimits![0].resetTime = undefined;
        assert.strictEqual(vmInternal.getHoursUntilResetForGroup('gemini'), null);
    });

    test('#12 aggregateGroups recomputes resetTime from resetDate on model-fallback cache restore', () => {
        const past = new Date(Date.now() - 5 * 60_000);
        const snapshot: QuotaSnapshot = {
            timestamp: new Date(Date.now() - 3 * 3600_000),
            models: [{
                modelId: 'MODEL_PLACEHOLDER_M47',
                label: 'Gemini 3 Flash',
                remainingPercentage: 40,
                isExhausted: false,
                resetTime: past,
                timeUntilReset: '3h 0m'
            }]
        };
        mockStorage.getLastViewState = <T>() => vm.getState().quota as T;
        mockStorage.getLastSnapshot = <T>() => snapshot as T;
        assert.strictEqual(vm.restoreFromCache(), true);

        const gemini = vm.getState().quota.groups.find(g => g.id === 'gemini');
        assert.strictEqual(gemini?.resetTime, 'Ready');
        assert.strictEqual(gemini?.remaining, 100);
    });
});
