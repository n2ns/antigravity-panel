import * as assert from 'assert';
import * as vscode from 'vscode';
import { StatusBarManager } from '../../view/status-bar';
import { AppViewModel } from '../../view-model/app.vm';
import { ConfigManager } from '../../shared/config/config_manager';
import { StatusBarData, StatusBarGroupItem } from '../../view-model/types';

suite('StatusBarManager Test Suite', () => {
    let statusBarManager: StatusBarManager;
    let mockViewModel: any;
    let mockConfigManager: any;
    let mockStatusBarItem: any;
    let isShown: boolean;
    let isHidden: boolean;

    const mockGroupItem: StatusBarGroupItem = {
        id: 'gemini',
        label: 'Gemini',
        shortLabel: 'Fls',
        percentage: 75,
        resetTime: '2h 30m'
    };

    const mockGptGroupItem: StatusBarGroupItem = {
        id: 'gpt',
        label: 'GPT',
        shortLabel: 'Gpt',
        percentage: 50,
        resetTime: '1h'
    };

    const mockStatusBarData: StatusBarData = {
        primary: mockGroupItem,
        allGroups: [mockGroupItem, mockGptGroupItem]
    };

    const mockCacheState = {
        totalSize: 1024 * 1024 * 10, // 10MB
        formattedTotal: '10 MB',
        formattedBrain: '0 B',
        formattedConversations: '0 B'
    };

    const mockTokenUsageState = {
        userCredits: [
            {
                creditType: 'GOOGLE_ONE_AI',
                creditAmount: '998',
                minimumCreditAmountForUsage: '50'
            }
        ]
    };

    setup(() => {
        mockGroupItem.percentage = 75;
        isShown = false;
        isHidden = false;

        // Mock StatusBarItem
        mockStatusBarItem = {
            text: '',
            tooltip: '',
            show: () => { isShown = true; },
            hide: () => { isHidden = true; },
            dispose: () => { },
            backgroundColor: undefined
        };

        // Mock vscode.MarkdownString
        (vscode as any).MarkdownString = class MockMarkdownString {
            value: string = '';
            isTrusted = true;
            supportHtml = true;
            supportThemeIcons = false;
            constructor(value?: string) {
                this.value = value || '';
            }
            appendMarkdown(value: string) {
                this.value += value;
                return this;
            }
        };

        // Stub vscode.window.createStatusBarItem
        (vscode.window.createStatusBarItem as unknown) = () => mockStatusBarItem;

        // Mock ViewModel
        mockViewModel = {
            onStateChange: () => ({ dispose: () => { } }),
            onQuotaChange: () => ({ dispose: () => { } }),
            onCacheChange: () => ({ dispose: () => { } }),
            getState: () => ({
                cache: mockCacheState,
                tokenUsage: mockTokenUsageState,
                connectionStatus: 'connected'
            }),
            getStatusBarData: () => mockStatusBarData
        };

        // Mock ConfigManager
        mockConfigManager = {
            getConfig: () => ({
                "status.showQuota": true,
                "status.showCache": false,
                "status.scope": "primary",
                "status.warningThreshold": 30,
                "status.criticalThreshold": 10,
                "dashboard.includeSecondaryModels": false
            })
        };

        statusBarManager = new StatusBarManager(
            mockViewModel as AppViewModel,
            mockConfigManager as ConfigManager
        );

        // Inject mock item directly
        (statusBarManager as any).item = mockStatusBarItem;
    });

    teardown(() => {
        statusBarManager.dispose();
    });

    test('should show loading state', () => {
        statusBarManager.showLoading();
        assert.strictEqual(mockStatusBarItem.text, '$(sync~spin) TFA');
        assert.strictEqual(mockStatusBarItem.tooltip, 'Antigravity Panel: Detecting...');
        assert.strictEqual(isShown, true);
    });

    test('should show error state', () => {
        statusBarManager.showError('Connection failed');
        assert.strictEqual(mockStatusBarItem.text, '$(warning) TFA');
        assert.strictEqual(mockStatusBarItem.tooltip, 'Antigravity Panel: Connection failed');
        assert.strictEqual(isShown, true);
    });

    test('should show error state when quota connection fails', () => {
        mockViewModel.getState = () => ({
            cache: mockCacheState,
            tokenUsage: mockTokenUsageState,
            connectionStatus: 'failed'
        });

        statusBarManager.update();

        assert.strictEqual(mockStatusBarItem.text, '$(warning) TFA');
        assert.strictEqual(mockStatusBarItem.tooltip, 'Antigravity Panel: Connection failed');
        assert.strictEqual(isShown, true);
    });

    test('should hide when both showQuota and showCache are disabled', () => {
        mockConfigManager.getConfig = () => ({
            "status.showQuota": false,
            "status.showCache": false
        });
        statusBarManager.update();
        assert.strictEqual(isHidden, true);
    });

    test('should format status bar text in primary mode', () => {
        statusBarManager.update();
        assert.ok(mockStatusBarItem.text.includes('🟢 Fls 75% 2h 30m'));
    });

    test('should color the status by the tighter of the 5-hour and weekly limits', () => {
        const weeklyGroup: StatusBarGroupItem = { ...mockGroupItem, weekly: { percentage: 5, resetTime: '6d 23h' } };
        mockViewModel.getStatusBarData = () => ({ primary: weeklyGroup, allGroups: [weeklyGroup] });

        statusBarManager.update();

        assert.ok(mockStatusBarItem.text.includes('🔴 Fls 75% 2h 30m'), 'text stays the 5-hour value');
        const tooltip: string = mockStatusBarItem.tooltip.value;
        assert.ok(tooltip.includes('| 🟢 Gemini | 75% |  | ⏱ 2h 30m |'));
        assert.ok(tooltip.includes('| 🔴 Gemini Weekly | 5% |  | ⏱ 6d 23h |'));
    });

    test('should keep the 5-hour color and add no weekly row without weekly data', () => {
        statusBarManager.update();
        assert.ok(mockStatusBarItem.text.includes('🟢 Fls 75%'));
        assert.ok(!mockStatusBarItem.tooltip.value.includes('Weekly'));
    });

    test('should show all model groups when scope is all', () => {
        mockConfigManager.getConfig = () => ({
            "status.showQuota": true,
            "status.showCache": false,
            "status.scope": "all",
            "status.warningThreshold": 30,
            "status.criticalThreshold": 10,
            "dashboard.includeSecondaryModels": true
        });
        statusBarManager.update();
        // Should contain primary group and secondary group
        assert.ok(mockStatusBarItem.text.includes('Fls 75% 2h 30m'));
        assert.ok(mockStatusBarItem.text.includes('Gpt 50% 1h'));
    });

    test('should show cache size when showCache is enabled', () => {
        mockConfigManager.getConfig = () => ({
            "status.showQuota": false,
            "status.showCache": true,
            "status.warningThreshold": 30,
            "status.criticalThreshold": 10
        });
        statusBarManager.update();
        assert.ok(mockStatusBarItem.text.includes('💿 10.0 MB'));
    });

    test('should show warning yellow indicator when below warning threshold', () => {
        mockGroupItem.percentage = 25; // warningThreshold is 30, criticalThreshold is 10
        statusBarManager.update();
        assert.ok(mockStatusBarItem.text.includes('🟡 Fls 25% 2h 30m'));
    });

    test('should show critical red indicator when below critical threshold', () => {
        mockGroupItem.percentage = 5; // warningThreshold is 30, criticalThreshold is 10
        statusBarManager.update();
        assert.ok(mockStatusBarItem.text.includes('🔴 Fls 5% 2h 30m'));
    });

    test('should keep the higher color when exactly at a threshold', () => {
        mockGroupItem.percentage = 30; // warningThreshold is 30
        statusBarManager.update();
        assert.ok(mockStatusBarItem.text.includes('🟢 Fls 30% 2h 30m'));

        mockGroupItem.percentage = 10; // criticalThreshold is 10
        statusBarManager.update();
        assert.ok(mockStatusBarItem.text.includes('🟡 Fls 10% 2h 30m'));
    });

    test('should pick the color from the unrounded value and round only the text', () => {
        mockGroupItem.percentage = 9.6; // criticalThreshold is 10
        statusBarManager.update();
        assert.ok(mockStatusBarItem.text.includes('🔴 Fls 10% 2h 30m'), mockStatusBarItem.text);

        mockGroupItem.percentage = 29.7; // warningThreshold is 30
        statusBarManager.update();
        assert.ok(mockStatusBarItem.text.includes('🟡 Fls 30% 2h 30m'), mockStatusBarItem.text);
    });

    test('weekly mode should follow a lower 5-hour limit in its color', () => {
        const config = mockConfigManager.getConfig();
        mockConfigManager.getConfig = () => ({ ...config, "status.quotaWindow": "weekly" });
        mockGroupItem.percentage = 5;
        mockGroupItem.weekly = { percentage: 80, resetTime: '3d 8h' };
        try {
            statusBarManager.update();
            assert.ok(mockStatusBarItem.text.includes('🔴 Fls 80% 3d 8h'), mockStatusBarItem.text);
        } finally {
            delete mockGroupItem.weekly;
        }
    });

    test('should show credits when tokenUsage userCredits are available', () => {
        mockConfigManager.getConfig = () => ({
            "status.showQuota": true,
            "status.showCache": false,
            "status.scope": "primary",
            "status.warningThreshold": 30,
            "status.criticalThreshold": 10,
            "dashboard.includeSecondaryModels": false
        });
        statusBarManager.update();
        assert.ok(mockStatusBarItem.text.includes('$(credit-card) 998'));
        assert.ok(mockStatusBarItem.tooltip.value.includes('$(credit-card) Google One AI'));
        assert.strictEqual(mockStatusBarItem.tooltip.supportThemeIcons, true);
    });

    test('should show loading text instead of N/A placeholder when no quota data yet', () => {
        mockViewModel.getState = () => ({
            cache: mockCacheState,
            tokenUsage: null,
            connectionStatus: 'detecting'
        });
        mockViewModel.getStatusBarData = () => ({
            primary: { id: 'none', label: 'N/A', shortLabel: 'N/A', percentage: 0, resetTime: 'N/A' },
            allGroups: []
        });
        statusBarManager.update();
        assert.ok(mockStatusBarItem.text.startsWith('$(sync~spin) TFA'));
        assert.ok(!mockStatusBarItem.text.includes('N/A'));
        assert.strictEqual(mockStatusBarItem.tooltip, 'Antigravity Panel: Detecting...');
        assert.strictEqual(isShown, true);
    });

    test('should display weekly or both quota windows when status.quotaWindow is configured', () => {
        const geminiWithWeekly: StatusBarGroupItem = {
            id: 'gemini',
            label: 'Gemini',
            shortLabel: 'Gemini',
            percentage: 95,
            resetTime: '4h 30m',
            weekly: { percentage: 80, resetTime: '5d 12h' }
        };
        const claudeNoWeekly: StatusBarGroupItem = {
            id: 'non-google',
            label: 'Claude',
            shortLabel: 'Claude',
            percentage: 100,
            resetTime: '5h'
        };
        mockViewModel.getStatusBarData = () => ({ primary: geminiWithWeekly, allGroups: [geminiWithWeekly, claudeNoWeekly] });

        mockConfigManager.getConfig = () => ({
            "status.showQuota": true,
            "status.showCache": false,
            "status.showCredits": false,
            "status.quotaWindow": "weekly",
            "status.scope": "all",
            "status.hiddenPools": [],
            "status.warningThreshold": 40,
            "status.criticalThreshold": 20,
            "dashboard.includeSecondaryModels": false
        });
        statusBarManager.update();
        assert.strictEqual(mockStatusBarItem.text, '🟢 Gemini 80% 5d 12h | 🟢 Claude 100% 5h');

        mockConfigManager.getConfig = () => ({
            "status.showQuota": true,
            "status.showCache": false,
            "status.showCredits": false,
            "status.quotaWindow": "both",
            "status.scope": "primary",
            "status.hiddenPools": [],
            "status.warningThreshold": 40,
            "status.criticalThreshold": 20,
            "dashboard.includeSecondaryModels": false
        });
        statusBarManager.update();
        assert.strictEqual(mockStatusBarItem.text, '🟢 Gemini 5h 95% 4h 30m | 🟢 Week 80% 5d 12h');
    });

    test('should hide configured pools from status bar text and tooltip and fall back when primary is hidden', () => {
        const geminiGroup: StatusBarGroupItem = {
            id: 'gemini',
            label: 'Gemini',
            shortLabel: 'Gemini',
            percentage: 90,
            resetTime: '4h',
            weekly: { percentage: 70, resetTime: '4d' }
        };
        const claudeGroup: StatusBarGroupItem = {
            id: 'non-google',
            label: 'Claude',
            shortLabel: 'Claude',
            percentage: 50,
            resetTime: '3h',
            weekly: { percentage: 25, resetTime: '2d' }
        };
        mockViewModel.getStatusBarData = () => ({ primary: claudeGroup, allGroups: [geminiGroup, claudeGroup] });

        mockConfigManager.getConfig = () => ({
            "status.showQuota": true,
            "status.showCache": false,
            "status.showCredits": true,
            "status.quotaWindow": "5h",
            "status.scope": "primary",
            "status.hiddenPools": ["non-google"],
            "status.warningThreshold": 40,
            "status.criticalThreshold": 20,
            "dashboard.includeSecondaryModels": false
        });
        statusBarManager.update();

        assert.ok(mockStatusBarItem.text.includes('🟢 Gemini 90% 4h'));
        assert.ok(!mockStatusBarItem.text.includes('Claude'));
        assert.ok(!mockStatusBarItem.tooltip.value.includes('Claude'));
        assert.ok(mockStatusBarItem.text.includes('$(credit-card) 998'));
    });

    test('should hide user credits when status.showCredits is false', () => {
        mockConfigManager.getConfig = () => ({
            "status.showQuota": true,
            "status.showCache": false,
            "status.showCredits": false,
            "status.quotaWindow": "5h",
            "status.scope": "primary",
            "status.hiddenPools": [],
            "status.warningThreshold": 30,
            "status.criticalThreshold": 10,
            "dashboard.includeSecondaryModels": false
        });
        statusBarManager.update();

        assert.ok(mockStatusBarItem.text.includes('🟢 Fls 75% 2h 30m'));
        assert.ok(!mockStatusBarItem.text.includes('$(credit-card)'));
        assert.ok(!mockStatusBarItem.tooltip.value.includes('Google One AI'));
    });

    test('should show pool labels on Week in multi-pool both mode, handle fiveHourDisabled, and fall back when all pools hidden', () => {
        const geminiGroup: StatusBarGroupItem = {
            id: 'gemini',
            label: 'Gemini',
            shortLabel: 'Gemini',
            percentage: 95,
            resetTime: '4h',
            weekly: { percentage: 80, resetTime: '5d' }
        };
        const claudeExhaustedWeekly: StatusBarGroupItem = {
            id: 'non-google',
            label: 'Claude',
            shortLabel: 'Claude',
            percentage: 0,
            resetTime: '5h',
            fiveHourDisabled: true,
            weekly: { percentage: 0, resetTime: '5h' }
        };
        mockViewModel.getStatusBarData = () => ({ primary: geminiGroup, allGroups: [geminiGroup, claudeExhaustedWeekly] });

        mockConfigManager.getConfig = () => ({
            "status.showQuota": true,
            "status.showCache": false,
            "status.showCredits": false,
            "status.quotaWindow": "both",
            "status.scope": "all",
            "status.hiddenPools": [],
            "status.warningThreshold": 40,
            "status.criticalThreshold": 20,
            "dashboard.includeSecondaryModels": false
        });
        statusBarManager.update();
        assert.strictEqual(
            mockStatusBarItem.text,
            '🟢 Gemini 5h 95% 4h | 🟢 Gemini Week 80% 5d | 🔴 Claude Week 0% 5h'
        );

        // Hiding all pools with cache and credits off falls back to $(check) TFA
        mockConfigManager.getConfig = () => ({
            "status.showQuota": true,
            "status.showCache": false,
            "status.showCredits": false,
            "status.quotaWindow": "both",
            "status.scope": "all",
            "status.hiddenPools": ["gemini", "non-google"],
            "status.warningThreshold": 40,
            "status.criticalThreshold": 20,
            "dashboard.includeSecondaryModels": false
        });
        statusBarManager.update();
        assert.strictEqual(mockStatusBarItem.text, '$(check) TFA');
        assert.strictEqual(mockStatusBarItem.tooltip, 'Antigravity Panel');

        // showQuota: false suppresses credits even when showCredits is true
        mockConfigManager.getConfig = () => ({
            "status.showQuota": false,
            "status.showCache": false,
            "status.showCredits": true,
            "status.quotaWindow": "5h",
            "status.scope": "all",
            "status.hiddenPools": [],
            "status.warningThreshold": 40,
            "status.criticalThreshold": 20,
            "dashboard.includeSecondaryModels": false
        });
        statusBarManager.update();
        assert.strictEqual(mockStatusBarItem.text, '$(check) TFA');
    });

    test('should react to tfa.status configuration changes directly', () => {
        let listener: ((e: { affectsConfiguration: (s: string) => boolean }) => void) | undefined;
        const ws = vscode.workspace as unknown as {
            onDidChangeConfiguration?: (cb: (e: { affectsConfiguration: (s: string) => boolean }) => void) => vscode.Disposable;
        };
        const original = ws.onDidChangeConfiguration;
        ws.onDidChangeConfiguration = (cb) => {
            listener = cb;
            return { dispose: () => { } };
        };

        try {
            const localManager = new StatusBarManager(
                mockViewModel as AppViewModel,
                mockConfigManager as ConfigManager
            );
            (localManager as any).item = mockStatusBarItem;

            mockConfigManager.getConfig = () => ({
                "status.showQuota": true,
                "status.showCache": false,
                "status.showCredits": false,
                "status.quotaWindow": "5h",
                "status.scope": "primary",
                "status.hiddenPools": [],
                "status.warningThreshold": 30,
                "status.criticalThreshold": 10,
                "dashboard.includeSecondaryModels": false
            });
            listener?.({ affectsConfiguration: (s) => s === 'tfa.status' });
            assert.strictEqual(mockStatusBarItem.text, '🟢 Fls 75% 2h 30m');

            localManager.dispose();
        } finally {
            ws.onDidChangeConfiguration = original;
        }
    });

    test('should keep Detecting hint in tooltip when cache loads while quota is still detecting', () => {
        mockViewModel.getState = () => ({
            cache: mockCacheState,
            tokenUsage: null,
            connectionStatus: 'detecting'
        });
        mockViewModel.getStatusBarData = () => ({
            primary: { id: 'none', label: 'N/A', shortLabel: 'N/A', percentage: 0, resetTime: 'N/A' },
            allGroups: []
        });
        mockConfigManager.getConfig = () => ({
            "status.showQuota": true,
            "status.showCache": true,
            "status.showCredits": false,
            "status.quotaWindow": "5h",
            "status.scope": "primary",
            "status.hiddenPools": [],
            "status.warningThreshold": 40,
            "status.criticalThreshold": 20,
            "dashboard.includeSecondaryModels": false
        });

        statusBarManager.update();

        assert.strictEqual(mockStatusBarItem.text, '$(sync~spin) TFA | 💿 10.0 MB');
        const tooltipValue = typeof mockStatusBarItem.tooltip === 'string'
            ? mockStatusBarItem.tooltip
            : mockStatusBarItem.tooltip.value;
        assert.ok(tooltipValue.includes('Antigravity Panel: Detecting...'), 'Tooltip must keep Detecting hint when cache arrives first');
        assert.ok(tooltipValue.includes('| 💿 Cache | 10.0 MB |'), 'Tooltip must still include cache row');
    });

    test('#7 tooltip omits duplicate 5h row when group has fiveHourDisabled and weekly', () => {
        const claudeWeeklyOnly: StatusBarGroupItem = {
            id: 'non-google',
            label: 'Claude',
            shortLabel: 'Claude',
            percentage: 40,
            resetTime: '3d 4h',
            fiveHourDisabled: true,
            weekly: { percentage: 40, resetTime: '3d 4h' }
        };
        mockViewModel.getStatusBarData = () => ({ primary: claudeWeeklyOnly, allGroups: [claudeWeeklyOnly] });
        mockConfigManager.getConfig = () => ({
            "status.showQuota": true,
            "status.showCache": false,
            "status.showCredits": false,
            "status.quotaWindow": "both",
            "status.scope": "all",
            "status.hiddenPools": [],
            "status.warningThreshold": 40,
            "status.criticalThreshold": 20,
            "dashboard.includeSecondaryModels": false
        });

        statusBarManager.update();
        const tooltipValue = (mockStatusBarItem.tooltip as { value: string }).value;
        assert.ok(tooltipValue.includes('| 🟢 Claude Weekly | 40% |'), 'Weekly tooltip row must appear');
        assert.ok(!tooltipValue.includes('| 🟢 Claude |'), 'Duplicate 5h tooltip row must not appear when fiveHourDisabled');
    });

    test('#12 showLoading hides item when status.showQuota and status.showCache are both false', () => {
        mockConfigManager.getConfig = () => ({
            "status.showQuota": false,
            "status.showCache": false,
            "status.showCredits": false,
            "status.quotaWindow": "5h",
            "status.scope": "primary",
            "status.hiddenPools": [],
            "status.warningThreshold": 40,
            "status.criticalThreshold": 20,
            "dashboard.includeSecondaryModels": false
        });
        statusBarManager.showLoading();
        assert.strictEqual(isShown, false);
    });
});
