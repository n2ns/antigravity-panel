import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { pathToFileURL } from 'url';
import { build } from 'esbuild';

interface LitTemplate {
    _$litType$: unknown;
    strings: readonly string[];
    values: readonly unknown[];
}

interface RenderableComponent {
    prototype: {
        render: (this: Record<string, unknown>) => unknown;
    };
}

function collectTemplates(value: unknown, output: LitTemplate[] = []): LitTemplate[] {
    if (Array.isArray(value)) {
        value.forEach(item => collectTemplates(item, output));
        return output;
    }
    if (!value || typeof value !== 'object') return output;

    const candidate = value as Partial<LitTemplate>;
    if (candidate._$litType$ !== undefined && candidate.strings && candidate.values) {
        const template = candidate as LitTemplate;
        output.push(template);
        template.values.forEach(item => collectTemplates(item, output));
    }
    return output;
}

suite('Webview Usage Chart Test Suite', () => {
    test('sidebar should mount charts and keep subscription credits visible independently', async () => {
        const sidebarPath = path.resolve(process.cwd(), 'src/view/webview/components/sidebar-app.ts');
        const chartPath = path.resolve(process.cwd(), 'src/view/webview/components/usage-chart.ts');
        const weeklyPath = path.resolve(process.cwd(), 'src/view/webview/components/weekly-usage.ts');
        const quotaPiePath = path.resolve(process.cwd(), 'src/view/webview/components/quota-pie.ts');
        const creditsPath = path.resolve(process.cwd(), 'src/view/webview/components/credits-bar.ts');
        const treePath = path.resolve(process.cwd(), 'src/view/webview/components/folder-tree.ts');
        const nodePath = path.resolve(process.cwd(), 'src/view/webview/components/folder-node.ts');
        const fileItemPath = path.resolve(process.cwd(), 'src/view/webview/components/file-item.ts');
        const entrySource = [
            `export { SidebarApp } from ${JSON.stringify(sidebarPath)};`,
            `export { UsageChart } from ${JSON.stringify(chartPath)};`,
            `export { WeeklyUsage } from ${JSON.stringify(weeklyPath)};`,
            `export { QuotaPie } from ${JSON.stringify(quotaPiePath)};`,
            `export { CreditsBar } from ${JSON.stringify(creditsPath)};`,
            `export { FolderTree } from ${JSON.stringify(treePath)};`,
            `export { FolderNode } from ${JSON.stringify(nodePath)};`,
            `export { FileItemComponent } from ${JSON.stringify(fileItemPath)};`
        ].join('\n');
        const result = await build({
            stdin: {
                contents: entrySource,
                loader: 'ts',
                resolveDir: process.cwd()
            },
            bundle: true,
            platform: 'node',
            format: 'esm',
            target: 'node20',
            write: false,
            logLevel: 'silent'
        });
        const outputPath = path.join(os.tmpdir(), `antigravity-webview-chart-${process.pid}-${Date.now()}.mjs`);
        fs.writeFileSync(outputPath, result.outputFiles[0].contents);

        const originalWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
        Object.defineProperty(globalThis, 'window', {
            configurable: true,
            value: {
                __TRANSLATIONS__: {
                    usageStable: '用量稳定',
                    noReportedQuotaChange: '未上报配额变化',
                    totalConsumed: '已消耗',
                    weeklyUsageTooltip: '本地 7 天估算：所有短期配额池累计消耗的百分点，并非官方周限额。',
                    noSamplingData: '无采样数据',
                    previous7Days: '前 7 天',
                    noPreviousWeekData: '无前一周数据',
                    connectingService: '正在连接 Antigravity 服务...',
                    creditsAvailable: '可用：{0}',
                    creditsLimit: '上限：{0}',
                    userCreditsTooltip: '{0} 积分\n可用：{1}',
                    runDiagnostics: '运行诊断',
                    tryPrefix: '请尝试'
                }
            }
        });

        try {
            const importModule = new Function('specifier', 'return import(specifier)') as
                (specifier: string) => Promise<{
                    SidebarApp: RenderableComponent;
                    UsageChart: RenderableComponent;
                    WeeklyUsage: RenderableComponent;
                    QuotaPie: RenderableComponent & { new(): any };
                    CreditsBar: RenderableComponent;
                    FolderTree: RenderableComponent;
                    FolderNode: RenderableComponent;
                    FileItemComponent: RenderableComponent;
                }>;
            const moduleUrl = `${pathToFileURL(outputPath).href}?t=${Date.now()}`;
            const { SidebarApp, UsageChart, WeeklyUsage, QuotaPie, CreditsBar, FolderTree, FolderNode, FileItemComponent } = await importModule(moduleUrl);
            const chartData = {
                buckets: [
                    { endTime: 1, items: [] },
                    { endTime: 2, items: [{ groupId: 'gemini-flash', usage: 0.25, color: '#40C4FF' }] },
                    { endTime: 3, items: [{ groupId: 'claude', usage: 0.5, color: '#FFAB40' }] }
                ],
                groupLabels: { 'gemini-flash': 'Gemini Flash', claude: 'Claude' },
                displayMinutes: 90,
                interval: 240,
                prediction: { usageRate: 0.5, runway: 'Stable' }
            };
            const weeklyData = {
                days: Array.from({ length: 7 }, (_, index) => ({
                    dayStart: index * 24 * 60 * 60 * 1000,
                    labelDate: Date.UTC(2026, 0, index + 1),
                    hasData: index !== 0,
                    items: index === 0 ? [] : [
                        { usage: index, color: '#40C4FF', label: 'Gemini Flash' },
                        ...(index === 6 ? [{ usage: 3, color: '#FFAB40', label: 'Claude' }] : [])
                    ]
                })),
                total: 24,
                previousTotal: 12
            };
            const sidebarTokenUsage = { userCredits: [{ creditType: 'GOOGLE_ONE_AI', creditAmount: '0' }] };

            const sidebarTemplate = SidebarApp.prototype.render.call({
                _connectionStatus: 'connected',
                _failureReason: null,
                _quotas: [],
                _gaugeStyle: 'semi-arc',
                _chartData: chartData,
                _weekly: weeklyData,
                _showCreditsCard: false,
                _showUserInfoCard: false,
                _tokenUsage: sidebarTokenUsage,
                _user: null,
                _tasks: { stats: '', collapsed: true, loading: false, folders: [] },
                _contexts: { stats: '', collapsed: true, loading: false, folders: [] },
                _autoAcceptEnabled: false,
                _vscode: { postMessage: () => undefined }
            });
            const sidebarTemplates = collectTemplates(sidebarTemplate);
            const sidebarMarkup = sidebarTemplates
                .map(template => template.strings.join(''))
                .join('\n');
            assert.match(sidebarMarkup, /<usage-chart\s+\.data=/, 'Sidebar must mount UsageChart with current chart data');
            const chartBindingTemplate = sidebarTemplates.find(template =>
                template.strings.some(part => part.includes('<usage-chart .data='))
            );
            assert.ok(chartBindingTemplate, 'Sidebar chart binding template must exist');
            const chartDataValueIndex = chartBindingTemplate.strings.findIndex(part =>
                part.includes('<usage-chart .data=')
            );
            assert.strictEqual(
                chartBindingTemplate.values[chartDataValueIndex],
                chartData,
                'Sidebar must pass its current chart data object to UsageChart'
            );
            assert.match(sidebarMarkup, /<weekly-usage\s+\.data=/, 'Sidebar must mount WeeklyUsage');
            const weeklyBindingTemplate = sidebarTemplates.find(template =>
                template.strings.some(part => part.includes('<weekly-usage .data='))
            );
            assert.ok(weeklyBindingTemplate, 'Sidebar weekly binding template must exist');
            const weeklyDataValueIndex = weeklyBindingTemplate.strings.findIndex(part =>
                part.includes('<weekly-usage .data=')
            );
            assert.strictEqual(weeklyBindingTemplate.values[weeklyDataValueIndex], weeklyData);
            assert.match(sidebarMarkup, /<credits-bar\s+\.tokenUsage=/, 'Sidebar must always mount CreditsBar');
            assert.match(sidebarMarkup, /\.showPromptFlowCredits=/, 'Prompt/Flow visibility must be passed separately');
            const creditsBindingTemplate = sidebarTemplates.find(template =>
                template.strings.some(part => part.includes('<credits-bar'))
            );
            assert.ok(creditsBindingTemplate, 'Sidebar credits binding template must exist');
            const tokenUsageValueIndex = creditsBindingTemplate.strings.findIndex(part => part.includes('.tokenUsage='));
            const creditsFlagValueIndex = creditsBindingTemplate.strings.findIndex(part => part.includes('.showPromptFlowCredits='));
            assert.strictEqual(creditsBindingTemplate.values[tokenUsageValueIndex], sidebarTokenUsage);
            assert.strictEqual(creditsBindingTemplate.values[creditsFlagValueIndex], false);

            const enabledSidebarTemplate = SidebarApp.prototype.render.call({
                _connectionStatus: 'connected',
                _failureReason: null,
                _quotas: [],
                _gaugeStyle: 'semi-arc',
                _chartData: chartData,
                _weekly: weeklyData,
                _showCreditsCard: true,
                _showUserInfoCard: false,
                _tokenUsage: sidebarTokenUsage,
                _user: null,
                _tasks: { stats: '', collapsed: true, loading: false, folders: [] },
                _contexts: { stats: '', collapsed: true, loading: false, folders: [] },
                _autoAcceptEnabled: false,
                _vscode: { postMessage: () => undefined }
            });
            const enabledCreditsBinding = collectTemplates(enabledSidebarTemplate).find(template =>
                template.strings.some(part => part.includes('<credits-bar'))
            );
            assert.ok(enabledCreditsBinding);
            const enabledFlagIndex = enabledCreditsBinding.strings.findIndex(part => part.includes('.showPromptFlowCredits='));
            assert.strictEqual(enabledCreditsBinding.values[enabledFlagIndex], true);

            const emptyChartData = {
                ...chartData,
                buckets: chartData.buckets.map(bucket => ({ ...bucket, items: [] }))
            };
            assert.strictEqual(
                collectTemplates(UsageChart.prototype.render.call({ data: emptyChartData })).length,
                0,
                'UsageChart must stay hidden until the first positive usage sample'
            );

            const chartTemplate = UsageChart.prototype.render.call({ data: chartData });
            const chartTemplates = collectTemplates(chartTemplate);
            const chartValues = chartTemplates.flatMap(template => template.values);
            assert.ok(chartValues.includes('用量稳定'), 'Stable runway should use the visible localized status');
            const usageRateTemplate = chartTemplates.find(template =>
                template.strings.some(part => part.includes('pp/h'))
            );
            assert.ok(usageRateTemplate, 'UsageChart must keep the pp/h usage rate');
            const usageRateValueIndex = usageRateTemplate.strings.findIndex(part => part.includes('🔥'));
            assert.strictEqual(usageRateTemplate.values[usageRateValueIndex], '0.5');
            const renderedBars = chartTemplates.filter(template =>
                template.strings.some(part => part.includes('class="usage-bar'))
            );
            assert.strictEqual(renderedBars.length, chartData.buckets.length, 'UsageChart must render one bar per time bucket');
            const barClasses = renderedBars.map(template => {
                const index = template.strings.findIndex(part => part.includes('class="usage-bar '));
                return template.values[index];
            });
            const barHeights = renderedBars.map(template => {
                const index = template.strings.findIndex(part => part.includes('style="height: '));
                return template.values[index] as number;
            });
            const barBackgrounds = renderedBars.map(template => {
                const index = template.strings.findIndex(part => part.includes('px; background: '));
                return template.values[index] as string;
            });
            assert.deepStrictEqual(barClasses, ['empty', '', '']);
            assert.strictEqual(barHeights[0], 1);
            assert.ok(barHeights[1] > 1 && barHeights[2] > 1, 'Positive buckets must render visible bars');
            assert.ok(barBackgrounds[1].includes('#40C4FF') && barBackgrounds[2].includes('#FFAB40'));
            const barTooltips = renderedBars.map(template => {
                const index = template.strings.findIndex(part => part.includes('data-tooltip="'));
                return template.values[index] as string;
            });
            assert.ok(barTooltips[0].includes('未上报配额变化'), 'Empty bucket tooltip should be localized');

            const weeklyTemplate = WeeklyUsage.prototype.render.call({ data: weeklyData });
            const weeklyTemplates = collectTemplates(weeklyTemplate);
            const weeklyValues = weeklyTemplates.flatMap(template => template.values);
            const weeklyBars = weeklyTemplates.filter(template =>
                template.strings.some(part => part.includes('class="usage-bar'))
            );
            assert.strictEqual(weeklyBars.length, 7, 'WeeklyUsage must render one bar per current-day bucket');
            assert.ok(weeklyValues.includes('24.0'), 'WeeklyUsage must render the current seven-day total');
            assert.ok(
                weeklyValues.includes('本地 7 天估算：所有短期配额池累计消耗的百分点，并非官方周限额。'),
                'WeeklyUsage must explain its cross-pool estimate boundary'
            );
            const weeklyTooltips = weeklyBars.map(template => {
                const index = template.strings.findIndex(part => part.includes('data-tooltip="'));
                return template.values[index] as string;
            });
            assert.ok(weeklyTooltips[0].includes('无采样数据'), 'Unsampled days must not render as zero usage');
            const expectedLabel = new Date(Date.UTC(2026, 0, 7)).toLocaleDateString([], { month: 'numeric', day: 'numeric', timeZone: 'UTC' });
            assert.ok(weeklyTooltips[6].startsWith(`${expectedLabel}\n`), 'Day labels must come from labelDate in UTC, not dayStart');
            assert.ok(
                weeklyTooltips[6].includes('Gemini Flash: -6.0 pp') && weeklyTooltips[6].includes('Claude: -3.0 pp'),
                'Multi-pool days must list every pool in the tooltip'
            );
            const weeklyBackgrounds = weeklyBars.map(template => {
                const index = template.strings.findIndex(part => part.includes('px; background: '));
                return template.values[index] as string;
            });
            assert.ok(
                weeklyBackgrounds[6].includes('#40C4FF') && weeklyBackgrounds[6].includes('#FFAB40'),
                'Multi-pool days must stack every pool color in one bar'
            );
            const smallStack = WeeklyUsage.prototype.render.call({
                data: {
                    ...weeklyData,
                    days: weeklyData.days.map((day, index) => index === 1
                        ? {
                            ...day,
                            hasData: true,
                            items: [
                                { usage: 0.1, color: '#40C4FF', label: 'Gemini Flash' },
                                { usage: 0.1, color: '#FFAB40', label: 'Claude' }
                            ]
                        }
                        : day)
                }
            });
            const smallStackBars = collectTemplates(smallStack).filter(template =>
                template.strings.some(part => part.includes('class="usage-bar'))
            );
            const smallHeightIndex = smallStackBars[1].strings.findIndex(part => part.includes('style="height: '));
            const smallBackgroundIndex = smallStackBars[1].strings.findIndex(part => part.includes('px; background: '));
            assert.strictEqual(smallStackBars[1].values[smallHeightIndex], 3);
            assert.ok(
                (smallStackBars[1].values[smallBackgroundIndex] as string)
                    .includes('#40C4FF 0% 50%, #FFAB40 50% 100%'),
                'Minimum-height bars must preserve each pool share'
            );
            assert.ok(
                weeklyValues.some(value => value === '前 7 天: 12.0 pp'),
                'WeeklyUsage must render the localized previous-period comparison'
            );

            const noPreviousData = WeeklyUsage.prototype.render.call({
                data: { ...weeklyData, previousTotal: null }
            });
            assert.ok(
                collectTemplates(noPreviousData).flatMap(template => template.values).includes('无前一周数据'),
                'WeeklyUsage must render the no-previous-period state'
            );

            const dashboardGauge = QuotaPie.prototype.render.call({
                data: {
                    remaining: 50,
                    resetTime: '1h',
                    hasData: true,
                    subLabel: '🔥2.0 pp/h'
                },
                color: '#40C4FF',
                label: 'Gemini Flash',
                gaugeStyle: 'classic-donut',
                resetTimeText: '1h'
            });
            const dashboardGaugeTemplates = collectTemplates(dashboardGauge);
            assert.ok(
                !dashboardGaugeTemplates.some(template =>
                    template.strings.some(part => part.includes('gauge-sub-label'))
                ),
                'Dashboard gauges must not render a pp/h sub-label'
            );
            assert.ok(
                !dashboardGaugeTemplates.flatMap(template => template.values).includes('🔥2.0 pp/h'),
                'Dashboard gauges must ignore legacy pp/h sub-label data'
            );

            const resetTimeGetter = Object.getOwnPropertyDescriptor(QuotaPie.prototype, 'resetTimeText')?.get;
            assert.ok(resetTimeGetter, 'QuotaPie live countdown getter must exist');
            const realNow = Date.now;
            const start = 1_700_000_000_000;
            try {
                global.Date.now = () => start;
                const countdownHost = { data: { resetDate: start + 90 * 60_000, resetTime: 'stale' } };
                assert.strictEqual(resetTimeGetter.call(countdownHost), '1h 30m');
                global.Date.now = () => start + 30 * 60_000;
                assert.strictEqual(resetTimeGetter.call(countdownHost), '1h 0m');
            } finally {
                global.Date.now = realNow;
            }

            const realSetInterval = global.setInterval;
            const realClearInterval = global.clearInterval;
            let tick: (() => void) | undefined;
            let cleared = false;
            try {
                global.setInterval = ((handler: () => void) => {
                    tick = handler;
                    return 123 as unknown as NodeJS.Timeout;
                }) as typeof setInterval;
                global.clearInterval = ((timer: NodeJS.Timeout) => {
                    cleared = timer === (123 as unknown as NodeJS.Timeout);
                }) as typeof clearInterval;
                const quotaPie = new QuotaPie();
                quotaPie.data = { resetDate: start + 60_000, resetTime: '1m', remaining: 50, hasData: true };
                let updates = 0;
                quotaPie.requestUpdate = () => { updates++; };
                quotaPie.connectedCallback();
                tick?.();
                quotaPie.disconnectedCallback();
                assert.strictEqual(updates, 1, 'Countdown interval must request a repaint');
                assert.strictEqual(cleared, true, 'Countdown interval must be cleared on disconnect');
            } finally {
                global.setInterval = realSetInterval;
                global.clearInterval = realClearInterval;
            }

            const tokenUsage = {
                promptCredits: { available: 500, monthly: 50000, remainingPercentage: 1 },
                flowCredits: { available: 100, monthly: 150000, remainingPercentage: 1 },
                userCredits: [{ creditType: 'GOOGLE_ONE_AI', creditAmount: '0' }],
                formatted: {
                    promptAvailable: '500', promptMonthly: '50.0K',
                    flowAvailable: '100', flowMonthly: '150.0K'
                }
            };
            const subscriptionOnly = CreditsBar.prototype.render.call({
                tokenUsage,
                showPromptFlowCredits: false,
                _getColor: () => '#fff'
            });
            const subscriptionTemplates = collectTemplates(subscriptionOnly);
            const subscriptionMarkup = subscriptionTemplates.map(template => template.strings.join('')).join('\n');
            const subscriptionValues = subscriptionTemplates.flatMap(template => template.values);
            assert.ok(subscriptionValues.includes('Google One AI'), 'Google One AI must remain visible by default');
            assert.ok(!subscriptionValues.some(value => typeof value === 'string' && /Reasoning Credits|Execution Credits/.test(value)), 'Static Prompt/Flow rows must stay hidden by default');
            assert.match(subscriptionMarkup, /class="credit-header"/, 'Credit label and value must share an aligned row');

            const allCredits = CreditsBar.prototype.render.call({
                tokenUsage,
                showPromptFlowCredits: true,
                _getColor: () => '#fff'
            });
            const allCreditValues = collectTemplates(allCredits).flatMap(template => template.values);
            assert.ok(allCreditValues.some(value => typeof value === 'string' && value.includes('Reasoning Credits')), 'Prompt credits must render when explicitly enabled');
            assert.ok(allCreditValues.some(value => typeof value === 'string' && value.includes('Execution Credits')), 'Flow credits must render when explicitly enabled');
            assert.ok(allCreditValues.some(value => typeof value === 'string' && value.includes('可用：500')), 'CreditsBar tooltip must use translated Available label');
            assert.ok(allCreditValues.some(value => typeof value === 'string' && value.includes('上限：50000')), 'CreditsBar tooltip must use translated Limit label');
            assert.ok(subscriptionValues.some(value => typeof value === 'string' && value.includes('Google One AI 积分\n可用：0')), 'User credits tooltip must use translated template');

            // #17(1) Clamped tiny UsageChart bars must use percentage gradient stops rather than raw sub-3px stops
            const tinyBarRender = UsageChart.prototype.render.call({
                data: {
                    buckets: [
                        { endTime: 1, items: [{ groupId: 'gemini', usage: 100, color: '#69F0AE' }] },
                        { endTime: 2, items: [{ groupId: 'gemini', usage: 0.05, color: '#69F0AE' }, { groupId: 'claude', usage: 0.05, color: '#FFAB40' }] }
                    ],
                    groupLabels: { gemini: 'Gemini', claude: 'Claude' }
                }
            });
            const tinyValues = collectTemplates(tinyBarRender).flatMap(template => template.values);
            assert.ok(
                tinyValues.some(value => typeof value === 'string' && value.includes('0.00% 50.00%') && value.includes('50.00% 100.00%')),
                'Clamped multi-pool bar gradient must use percentage stops matching rendered bar height'
            );
            // #18 Optional displayMinutes / interval must not render "undefined" or "NaNs/bar"
            assert.ok(!tinyValues.some(value => typeof value === 'string' && value.includes('undefined')));
            assert.ok(!tinyValues.some(value => typeof value === 'string' && value.includes('NaNs/bar')));

            // #17(2) Reactive file selection + keyed tree directives
            const selectedItemRender = FileItemComponent.prototype.render.call({
                name: 'notes.md',
                path: '/brain/1/notes.md',
                selected: true,
                _getIconClass: () => 'codicon'
            });
            const selectedItemValues = collectTemplates(selectedItemRender).flatMap(template => template.values);
            assert.ok(selectedItemValues.includes('selected'), 'FileItemComponent must render selected class reactively');

            const unselectedItemRender = FileItemComponent.prototype.render.call({
                name: 'notes.md',
                path: '/brain/1/notes.md',
                selected: false,
                _getIconClass: () => 'codicon'
            });
            assert.ok(!collectTemplates(unselectedItemRender).flatMap(t => t.values).includes('selected'));

            const detectingSidebar = SidebarApp.prototype.render.call({
                _connectionStatus: 'detecting',
                _backend: 'ide',
                _quotas: [],
                _context: null,
                _chartData: null,
                _weekly: null,
                _tokenUsage: null,
                _user: null,
                _showUserInfoCard: false,
                _showCreditsCard: false,
                _tasks: { stats: '0', collapsed: false, folders: [], loading: false },
                _contexts: { stats: '0', collapsed: false, folders: [], loading: false },
                _gaugeStyle: 'semi-arc',
                _autoAcceptEnabled: false,
                _autoAcceptStatus: null,
                _uiScale: 1,
                _selectedFilePath: null,
                _onToggleTasks: () => { },
                _onToggleContexts: () => { },
            });
            const detectingText = collectTemplates(detectingSidebar).flatMap(t => t.values).filter(v => typeof v === 'string').join(' ');
            assert.ok(detectingText.includes('正在连接 Antigravity 服务...'), 'SidebarApp connection hint must use translated string');
            assert.ok(FolderTree && FolderNode);
        } finally {
            if (originalWindow) {
                Object.defineProperty(globalThis, 'window', originalWindow);
            } else {
                Reflect.deleteProperty(globalThis, 'window');
            }
            fs.rmSync(outputPath, { force: true });
        }
    });
});
