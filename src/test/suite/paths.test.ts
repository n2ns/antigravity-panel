import * as assert from 'assert';
import * as os from 'os';
import * as path from 'path';
import {
    getGeminiRootDir,
    getGeminiBaseDir,
    getBrainDir,
    getConversationsDir,
    getCacheBaseDir,
    getMcpConfigPath,
    getBrowserAllowlistPath
} from '../../shared/utils/paths';

suite('Paths Utils Test Suite', () => {
    const homeDir = os.homedir();

    test('getGeminiRootDir should return ~/.gemini', () => {
        const result = getGeminiRootDir();
        const expected = path.join(homeDir, '.gemini');
        assert.strictEqual(result, expected);
    });

    test('getCacheBaseDir uses the IDE caches in Antigravity and the agy CLI caches elsewhere', () => {
        const root = path.join(path.sep, 'mock-home', '.gemini');
        const deps = { rootDir: root, exists: () => false };
        assert.strictEqual(getCacheBaseDir('Antigravity IDE', deps), path.join(root, 'antigravity'));
        assert.strictEqual(getCacheBaseDir('Antigravity', deps), path.join(root, 'antigravity'));
        assert.strictEqual(getCacheBaseDir('Visual Studio Code', deps), path.join(root, 'antigravity-cli'));
        assert.strictEqual(getBrainDir(getCacheBaseDir('Visual Studio Code', deps)), path.join(root, 'antigravity-cli', 'brain'));
    });

    test('getCacheBaseDir follows the Antigravity extension in other editors (#237)', () => {
        const root = path.join('tmp-root', '.gemini');
        const ide = path.join(root, 'antigravity');
        const cli = path.join(root, 'antigravity-cli');
        const resolve = (antigravityExtension: boolean, ...dirs: string[]) => getCacheBaseDir('Visual Studio Code', {
            rootDir: root,
            exists: (p) => dirs.some((dir) => p === path.join(dir, 'conversations')),
            antigravityExtension,
        });
        // The extension's backend keeps its data in the IDE's directory
        assert.strictEqual(resolve(true, ide), ide);
        assert.strictEqual(resolve(true, ide, cli), ide);
        assert.strictEqual(resolve(true), ide);
        const legacy = path.join(root, 'antigravity-ide');
        assert.strictEqual(resolve(true, legacy), legacy);
        // Installed but unused: the agy CLI's caches stay visible
        assert.strictEqual(resolve(true, cli), cli);
        // Not installed: the agy CLI's caches, whatever the IDE left behind
        assert.strictEqual(resolve(false, ide), cli);
        assert.strictEqual(resolve(false, ide, cli), cli);
        assert.strictEqual(resolve(false, cli), cli);
    });

    test('getGeminiBaseDir should resolve modern ~/.gemini/antigravity when no legacy cache exists', () => {
        const root = path.join(path.sep, 'mock-home', '.gemini');
        const result = getGeminiBaseDir({ rootDir: root, exists: () => false });
        assert.strictEqual(result, path.join(root, 'antigravity'));
    });

    test('getBrainDir should return <baseDir>/brain', () => {
        const base = getGeminiBaseDir();
        assert.strictEqual(getBrainDir(), path.join(base, 'brain'));
    });

    test('getConversationsDir should return <baseDir>/conversations', () => {
        const base = getGeminiBaseDir();
        assert.strictEqual(getConversationsDir(), path.join(base, 'conversations'));
    });

    test('getMcpConfigPath should return ~/.gemini/config/mcp_config.json', () => {
        const result = getMcpConfigPath();
        const expected = path.join(homeDir, '.gemini', 'config', 'mcp_config.json');
        assert.strictEqual(result, expected);
    });

    test('getBrowserAllowlistPath should return ~/.gemini/config/browserAllowlist.txt', () => {
        const result = getBrowserAllowlistPath();
        const expected = path.join(homeDir, '.gemini', 'config', 'browserAllowlist.txt');
        assert.strictEqual(result, expected);
    });

    test('all paths should use platform-specific separators', () => {
        const paths = [
            getGeminiRootDir(),
            getGeminiBaseDir(),
            getBrainDir(),
            getConversationsDir(),
            getMcpConfigPath(),
            getBrowserAllowlistPath()
        ];

        for (const p of paths) {
            // Path should be normalized (no mixed separators)
            assert.strictEqual(p, path.normalize(p), `Path should be normalized: ${p}`);
        }
    });

    test('all paths should be absolute', () => {
        const paths = [
            getGeminiRootDir(),
            getGeminiBaseDir(),
            getBrainDir(),
            getConversationsDir(),
            getMcpConfigPath(),
            getBrowserAllowlistPath()
        ];

        for (const p of paths) {
            assert.ok(path.isAbsolute(p), `Path should be absolute: ${p}`);
        }
    });

    test('all directory paths should not end with separator', () => {
        const dirPaths = [
            getGeminiRootDir(),
            getGeminiBaseDir(),
            getBrainDir(),
            getConversationsDir()
        ];

        for (const p of dirPaths) {
            assert.ok(!p.endsWith(path.sep), `Directory path should not end with separator: ${p}`);
        }
    });

    test('file paths should have correct extensions', () => {
        assert.ok(getMcpConfigPath().endsWith('.json'), 'MCP config should be .json file');
        assert.ok(getBrowserAllowlistPath().endsWith('.txt'), 'Browser allowlist should be .txt file');
    });

    test('paths should maintain hierarchy', () => {
        const rootDir = getGeminiRootDir();
        const baseDir = getGeminiBaseDir();
        const brainDir = getBrainDir();
        const conversationsDir = getConversationsDir();

        // Base dir should be under root dir
        assert.ok(baseDir.startsWith(rootDir), 'Base dir should be under root dir');

        // Brain and conversations should be under base dir
        assert.ok(brainDir.startsWith(baseDir), 'Brain dir should be under base dir');
        assert.ok(conversationsDir.startsWith(baseDir), 'Conversations dir should be under base dir');
    });

    test('getGeminiBaseDir and getCacheBaseDir prefer antigravity (2.6+) and fall back to antigravity-ide', () => {
        const root = path.join(path.sep, 'mock-home', '.gemini');
        const modernBrain = path.join(root, 'antigravity', 'brain');
        const legacyBrain = path.join(root, 'antigravity-ide', 'brain');
        const legacyConvs = path.join(root, 'antigravity-ide', 'conversations');

        // Antigravity 2.6+: antigravity/brain exists while antigravity-ide only has .ide_migration
        assert.strictEqual(
            getGeminiBaseDir({ rootDir: root, exists: (p) => p === modernBrain || p === path.join(root, 'antigravity-ide', '.ide_migration') }),
            path.join(root, 'antigravity')
        );
        // Legacy IDE install: only antigravity-ide/{brain,conversations} exists
        assert.strictEqual(
            getGeminiBaseDir({ rootDir: root, exists: (p) => p === legacyBrain }),
            path.join(root, 'antigravity-ide')
        );
        assert.strictEqual(
            getGeminiBaseDir({ rootDir: root, exists: (p) => p === legacyConvs }),
            path.join(root, 'antigravity-ide')
        );
        // Clean install: neither exists -> default to antigravity
        assert.strictEqual(
            getGeminiBaseDir({ rootDir: root, exists: () => false }),
            path.join(root, 'antigravity')
        );
        // Non-Antigravity editor still uses antigravity-cli under rootDir
        assert.strictEqual(
            getCacheBaseDir('Visual Studio Code', { rootDir: root, exists: () => true }),
            path.join(root, 'antigravity-cli')
        );
    });
});

