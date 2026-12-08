
import * as assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';

suite('Package NLS Alignment Test Suite', () => {
    let baseKeys: string[];
    let projectRoot: string;
    let nlsFiles: string[];

    setup(() => {
        // Find project root
        projectRoot = path.resolve(__dirname, '../../../');
        const baseFile = path.join(projectRoot, 'package.nls.json');

        if (!fs.existsSync(baseFile)) {
            throw new Error(`Base NLS file not found at ${baseFile}`);
        }

        const baseContent = JSON.parse(fs.readFileSync(baseFile, 'utf8'));
        baseKeys = Object.keys(baseContent);

        nlsFiles = fs.readdirSync(projectRoot).filter(f =>
            f.startsWith('package.nls.') && f.endsWith('.json') && f !== 'package.nls.json'
        );
    });

    test('All package.nls.<locale>.json files should have exactly matching keys with base bundle (1:1 alignment)', () => {
        assert.ok(nlsFiles.length >= 12, 'Should have all supported language files');

        nlsFiles.forEach(file => {
            const filePath = path.join(projectRoot, file);
            const content = JSON.parse(fs.readFileSync(filePath, 'utf8'));
            const fileKeys = Object.keys(content);

            // Check for missing keys
            const missingKeys = baseKeys.filter(k => !fileKeys.includes(k));

            // Check for extra keys
            const extraKeys = fileKeys.filter(k => !baseKeys.includes(k));

            assert.strictEqual(
                missingKeys.length,
                0,
                `[${file}] Missing keys found in NLS file: \n${missingKeys.join('\n')}`
            );

            assert.strictEqual(
                extraKeys.length,
                0,
                `[${file}] Extra keys found in NLS file: \n${extraKeys.join('\n')}`
            );
        });
    });

    test('All placeholders in package.json should exist in package.nls.json', () => {
        const packageJsonPath = path.join(projectRoot, 'package.json');
        const packageJson = JSON.parse(fs.readFileSync(packageJsonPath, 'utf8'));

        const placeholders = new Set<string>();

        function findPlaceholders(obj: any) {
            if (typeof obj === 'string' && obj.startsWith('%') && obj.endsWith('%')) {
                placeholders.add(obj.slice(1, -1));
            } else if (typeof obj === 'object' && obj !== null) {
                Object.values(obj).forEach(v => findPlaceholders(v));
            }
        }

        findPlaceholders(packageJson);

        placeholders.forEach(p => {
            assert.ok(
                baseKeys.includes(p),
                `Placeholder "%${p}%" found in package.json but missing from package.nls.json`
            );
        });
    });

    test('Auto-Accept terminal setting should be described and translated in every locale', () => {
        const base = JSON.parse(fs.readFileSync(path.join(projectRoot, 'package.nls.json'), 'utf8'));
        const key = 'config.system.autoAcceptTerminal.description';
        assert.ok(base[key], 'English description must exist');
        assert.ok(String(base['config.system.autoAccept.description']).includes('tfa.system.autoAcceptTerminal'));

        nlsFiles.forEach(file => {
            const content = JSON.parse(fs.readFileSync(path.join(projectRoot, file), 'utf8'));
            assert.ok(typeof content[key] === 'string' && content[key].trim(), `[${file}] ${key} must be set`);
            assert.notStrictEqual(content[key], base[key], `[${file}] ${key} must be translated`);
            assert.ok(
                String(content['config.system.autoAccept.description']).includes('tfa.system.autoAcceptTerminal'),
                `[${file}] Auto-Accept description must point to the terminal opt-in`
            );
        });
    });
});

suite('Package Manifest Command Palette Test Suite', () => {
    test('Antigravity-only commands are hidden from the command palette outside Antigravity', () => {
        const projectRoot = path.resolve(__dirname, '../../../');
        const manifest = JSON.parse(fs.readFileSync(path.join(projectRoot, 'package.json'), 'utf8'));
        const palette: Array<{ command: string; when?: string }> = manifest.contributes.menus?.commandPalette ?? [];
        for (const command of ['tfa.restartLanguageServer', 'tfa.restartUserStatusUpdater', 'tfa.toggleAutoAccept']) {
            const entry = palette.find(item => item.command === command);
            assert.strictEqual(entry?.when, 'tfa.antigravity', `${command} must be shown only when tfa.antigravity is set`);
        }
    });

    test('Security-sensitive settings are application-scoped so workspaces cannot override them', () => {
        const projectRoot = path.resolve(__dirname, '../../../');
        const manifest = JSON.parse(fs.readFileSync(path.join(projectRoot, 'package.json'), 'utf8'));
        const allProperties: Record<string, { scope?: string }> = {};
        for (const section of manifest.contributes.configuration ?? []) {
            Object.assign(allProperties, section.properties ?? {});
        }
        const appScopedKeys = [
            'tfa.cache.autoClean',
            'tfa.cache.autoCleanKeepCount',
            'tfa.cache.warningSize',
            'tfa.system.serverHost',
            'tfa.system.apiPath',
            'tfa.system.autoAccept',
            'tfa.system.autoAcceptTerminal',
            'tfa.commitMessageClaude.endpoint',
        ];
        for (const key of appScopedKeys) {
            assert.strictEqual(
                allProperties[key]?.scope,
                'application',
                `${key} must declare "scope": "application"`
            );
        }
    });
});
