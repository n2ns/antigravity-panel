
import * as assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';

suite('Localization Alignment Test Suite', () => {
    let baseKeys: string[];
    let l10nDir: string;

    setup(() => {
        // Adjust path based on execution context (out/test/suite vs src/test/suite)
        // We need to find the project root from the built test file location
        // Usually: [project]/out/test/suite/l10n.test.js -> up 3 levels -> [project]
        // But source is: [project]/src/test/suite/l10n.test.ts

        // Let's try to find l10n directory relative to this file
        // Since tests run from 'out', __dirname will be .../out/test/suite
        const projectRoot = path.resolve(__dirname, '../../../');
        l10nDir = path.join(projectRoot, 'l10n');

        const baseFile = path.join(l10nDir, 'bundle.l10n.json');

        if (!fs.existsSync(baseFile)) {
            // Fallback for dev environment structure if needed
            throw new Error(`Base l10n file not found at ${baseFile}`);
        }

        const baseContent = JSON.parse(fs.readFileSync(baseFile, 'utf8'));
        baseKeys = Object.keys(baseContent);
    });

    test('All language files should have exactly matching keys with base bundle (1:1 alignment)', () => {
        const files = fs.readdirSync(l10nDir).filter(f => f.endsWith('.json') && f !== 'bundle.l10n.json');

        assert.ok(files.length > 0, 'Should have language files to check');

        files.forEach(file => {
            const filePath = path.join(l10nDir, file);
            const content = JSON.parse(fs.readFileSync(filePath, 'utf8'));
            const fileKeys = Object.keys(content);

            // Check for missing keys (present in base but missing in translation)
            const missingKeys = baseKeys.filter(k => !fileKeys.includes(k));

            // Check for extra keys (present in translation but missing in base)
            const extraKeys = fileKeys.filter(k => !baseKeys.includes(k));

            assert.strictEqual(
                missingKeys.length,
                0,
                `[${file}] Missing keys found (should be translated): \n${missingKeys.join('\n')}`
            );

            assert.strictEqual(
                extraKeys.length,
                0,
                `[${file}] Extra keys found (not in base bundle): \n${extraKeys.join('\n')}`
            );
        });
    });

    test('Technical AI terminology should remain in English across all languages', () => {
        const technicalTerms = ['Tokens', 'Prompt', 'Flow', 'max', 'Rules', 'MCP'];
        const files = fs.readdirSync(l10nDir).filter(f => f.endsWith('.json') && f !== 'bundle.l10n.json');

        files.forEach(file => {
            const filePath = path.join(l10nDir, file);
            const content = JSON.parse(fs.readFileSync(filePath, 'utf8'));

            technicalTerms.forEach(term => {
                if (content[term] !== undefined) {
                    assert.strictEqual(
                        content[term],
                        term,
                        `[${file}] Technical term "${term}" should remain in English, but found: "${content[term]}"`
                    );
                }
            });
        });
    });

    test('Translated locale bundles do not leave default-English gaps in UI hints or NLS descriptions', () => {
        const projectRoot = path.resolve(__dirname, '../../../');
        const zhCn = JSON.parse(fs.readFileSync(path.join(projectRoot, 'package.nls.zh-cn.json'), 'utf8'));
        assert.ok(zhCn['config.status.warningThreshold.description'].includes('40%'));
        assert.ok(zhCn['config.status.criticalThreshold.description'].includes('20%'));

        for (const loc of ['es', 'ko', 'pt-br']) {
            const nls = JSON.parse(fs.readFileSync(path.join(projectRoot, `package.nls.${loc}.json`), 'utf8'));
            assert.ok(
                nls['config.dashboard.refreshRate.description'].includes('30'),
                `package.nls.${loc}.json refreshRate minimum should be 30`
            );
        }

        const ja = JSON.parse(fs.readFileSync(path.join(projectRoot, 'package.nls.ja.json'), 'utf8'));
        assert.ok(!ja['config.commitMessageClaude.format.simple'].includes('シンプルなな'));

        const mustBeTranslated = ['No tasks found', 'No code context cache', 'Set API Key', 'Generating commit message...'];
        const files = fs.readdirSync(l10nDir).filter(f => f.endsWith('.json') && f !== 'bundle.l10n.json');
        for (const file of files) {
            const data = JSON.parse(fs.readFileSync(path.join(l10nDir, file), 'utf8'));
            for (const key of mustBeTranslated) {
                assert.notStrictEqual(data[key], key, `${file}: "${key}" should be translated`);
            }
        }
    });

    test('check_l10n validates source vscode.l10n.t calls and manifest %key% references', () => {
        const projectRoot = path.resolve(__dirname, '../../../');
        const checkL10n = require(path.join(projectRoot, 'scripts', 'check_l10n.js'));
        assert.strictEqual(typeof checkL10n.extractSourceL10nKeys, 'function');
        assert.strictEqual(typeof checkL10n.extractManifestNlsKeys, 'function');

        const sourceKeys = checkL10n.extractSourceL10nKeys(`
            vscode.l10n.t("Hello {0}", name);
            vscode.l10n.t('Single quoted');
        `);
        assert.deepStrictEqual(sourceKeys, ['Hello {0}', 'Single quoted']);

        const manifestKeys = checkL10n.extractManifestNlsKeys(`{ "description": "%config.foo.description%" }`);
        assert.deepStrictEqual(manifestKeys, ['config.foo.description']);
    });

    test('#14 check_l10n unescapes backslashes before quotes in single-quoted keys and detects orphan keys', () => {
        const projectRoot = path.resolve(__dirname, '../../../');
        const checkL10n = require(path.join(projectRoot, 'scripts', 'check_l10n.js'));

        const sourceKeys = checkL10n.extractSourceL10nKeys(`vscode.l10n.t('path \\\\ "quoted"')`);
        assert.deepStrictEqual(sourceKeys, ['path \\ "quoted"']);

        assert.strictEqual(typeof checkL10n.findOrphanKeys, 'function');
        const orphans = checkL10n.findOrphanKeys({ usedKey: 'Used', unusedKey: 'Unused' }, new Set(['usedKey']));
        assert.deepStrictEqual(orphans, ['unusedKey']);
    });
});
