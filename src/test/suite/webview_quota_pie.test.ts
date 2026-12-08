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

function collectTemplates(value: unknown, output: LitTemplate[] = []): LitTemplate[] {
    if (Array.isArray(value)) {
        value.forEach(item => collectTemplates(item, output));
        return output;
    }
    if (!value || typeof value !== 'object') return output;
    const candidate = value as Partial<LitTemplate>;
    if (candidate._$litType$ !== undefined && candidate.strings && candidate.values) {
        output.push(candidate as LitTemplate);
        candidate.values.forEach(item => collectTemplates(item, output));
    }
    return output;
}

function renderHtmlText(value: unknown): string {
    if (Array.isArray(value)) return value.map(renderHtmlText).join('');
    if (!value || typeof value !== 'object') {
        return typeof value === 'string' || typeof value === 'number' ? String(value) : '';
    }
    const candidate = value as Partial<LitTemplate>;
    if (candidate._$litType$ !== undefined && candidate.strings && candidate.values) {
        return candidate.strings.map((s, i) => s + renderHtmlText(candidate.values![i])).join('');
    }
    return '';
}

function textOf(templates: LitTemplate[]): string {
    return templates.map(t => renderHtmlText(t)).join('\n');
}

suite('Webview Quota Pie Test Suite', () => {
    test('renderWeekly switches between Weekly and 5h labels and tooltips', async () => {
        const piePath = path.resolve(process.cwd(), 'src/view/webview/components/quota-pie.ts');
        const result = await build({
            stdin: { contents: `export { QuotaPie } from ${JSON.stringify(piePath)};`, loader: 'ts', resolveDir: process.cwd() },
            bundle: true, platform: 'node', format: 'esm', target: 'node20', write: false, logLevel: 'silent'
        });
        const outputPath = path.join(os.tmpdir(), `antigravity-quota-pie-${process.pid}-${Date.now()}.mjs`);
        fs.writeFileSync(outputPath, result.outputFiles[0].contents);

        const originalWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
        Object.defineProperty(globalThis, 'window', {
            configurable: true,
            value: {
                __TRANSLATIONS__: {
                    weekly: 'Weekly',
                    weeklyLimitTooltip: 'WEEKLY_TIP',
                    fiveHourLimitTooltip: 'FIVE_HOUR_TIP'
                }
            }
        });
        const originalRegistry = Object.getOwnPropertyDescriptor(globalThis, 'customElements');
        delete (globalThis as { customElements?: unknown }).customElements;

        try {
            const importModule = new Function('specifier', 'return import(specifier)') as
                (specifier: string) => Promise<{ QuotaPie: { prototype: Record<string, any> } }>;
            const { QuotaPie } = await importModule(`${pathToFileURL(outputPath).href}?t=${Date.now()}`);

            const renderWeekly = (weekly: Record<string, unknown>) =>
                textOf(collectTemplates(QuotaPie.prototype.renderWeekly.call({ color: '#40C4FF' }, weekly)));

            const defaultWeekly = renderWeekly({ remaining: 60, resetTime: '4d 2h' });
            assert.match(defaultWeekly, /Weekly/);
            assert.match(defaultWeekly, /60%/);
            assert.match(defaultWeekly, /4d 2h/);
            assert.match(defaultWeekly, /WEEKLY_TIP/);

            const swappedFiveHour = renderWeekly({ remaining: 82, resetTime: '3h 0m', kind: '5h' });
            assert.match(swappedFiveHour, /5h/);
            assert.match(swappedFiveHour, /82%/);
            assert.match(swappedFiveHour, /3h 0m/);
            assert.match(swappedFiveHour, /FIVE_HOUR_TIP/);

            // #20 reproduction: weekly countdown reaching Ready must sync remaining to 100%
            const readyWeekly = renderWeekly({ remaining: 40, resetTime: '1m', resetDate: Date.now() - 1000 });
            assert.match(readyWeekly, /Ready/);
            assert.match(readyWeekly, /100%/);

            // #20 reproduction: SemiArc omits '%' when hasData is false, and QuotaPie.render syncs Ready -> 100%
            const pieInstance = Object.create(QuotaPie.prototype);
            Object.defineProperties(pieInstance, {
                color: { value: '#40C4FF', writable: true, configurable: true },
                label: { value: 'Gemini', writable: true, configurable: true },
                gaugeStyle: { value: 'semi-arc', writable: true, configurable: true },
                data: { value: undefined, writable: true, configurable: true },
            });

            const stripTags = (s: string) => s.replace(/<[^>]+>/g, '');

            pieInstance.data = { hasData: false, remaining: 0, resetTime: 'N/A' };
            const noDataRender = stripTags(renderHtmlText(pieInstance.render()));
            assert.ok(noDataRender.includes('N/A'), 'Should show N/A when hasData is false');
            assert.ok(!noDataRender.includes('N/A%'), 'SemiArc must not append % to N/A');

            pieInstance.data = { hasData: true, remaining: 25, resetTime: '1m', resetDate: Date.now() - 1000 };
            const readyGaugeRender = stripTags(renderHtmlText(pieInstance.render()));
            assert.ok(readyGaugeRender.includes('Ready'));
            assert.ok(readyGaugeRender.includes('100%'), 'Countdown reaching Ready must sync gauge remaining to 100%');
        } finally {
            if (originalWindow) Object.defineProperty(globalThis, 'window', originalWindow);
            else delete (globalThis as { window?: unknown }).window;
            if (originalRegistry) Object.defineProperty(globalThis, 'customElements', originalRegistry);
            else delete (globalThis as { customElements?: unknown }).customElements;
            fs.rmSync(outputPath, { force: true });
        }
    });
});
