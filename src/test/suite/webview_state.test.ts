import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { execFileSync } from 'child_process';
import { build } from 'esbuild';

suite('Webview State Test Suite', () => {
    test('backend updates should preserve local footer collapse state', async () => {
        const sidebarPath = path.resolve(process.cwd(), 'src/view/webview/components/sidebar-app.ts');
        const result = await build({
            stdin: {
                contents: `export { SidebarApp } from ${JSON.stringify(sidebarPath)};`,
                loader: 'ts',
                resolveDir: process.cwd()
            },
            bundle: true,
            platform: 'node',
            format: 'cjs',
            target: 'node20',
            write: false,
            logLevel: 'silent'
        });
        const outputPath = path.join(os.tmpdir(), `antigravity-webview-state-${process.pid}-${Date.now()}.cjs`);
        fs.writeFileSync(outputPath, result.outputFiles[0].contents);

        try {
            const script = `
                let persistedState = {
                    payload: { connectionStatus: 'detecting' },
                    footerCollapsed: true
                };
                const vscodeApi = {
                    postMessage() {},
                    getState() { return persistedState; },
                    setState(state) { persistedState = state; }
                };
                global.window = {};
                global.acquireVsCodeApi = () => vscodeApi;
                const { SidebarApp } = require(${JSON.stringify(outputPath)});
                const sidebar = new SidebarApp();
                sidebar._handleMessage({
                    data: {
                        type: 'update',
                        payload: { connectionStatus: 'connected' }
                    }
                });
                process.stdout.write(JSON.stringify(persistedState));
            `;
            const output = execFileSync(process.execPath, ['-e', script], {
                encoding: 'utf8'
            });
            const persistedState = JSON.parse(output) as Record<string, unknown>;

            assert.strictEqual(
                persistedState.footerCollapsed,
                true,
                'Backend payload updates must not erase local Webview UI state'
            );
            assert.deepStrictEqual(
                persistedState.payload,
                { connectionStatus: 'connected' }
            );

            // Reproduce: _selectedFilePath is cleared when file is removed from expanded folder or folder is deleted,
            // while collapsing a folder preserves it.
            const selectionScript = `
                global.window = {};
                global.acquireVsCodeApi = () => ({ postMessage() {}, getState() { return undefined; }, setState() {} });
                const { SidebarApp } = require(${JSON.stringify(outputPath)});
                const s = new SidebarApp();
                s._handleMessage({ data: { type: 'update', payload: {
                    tasks: { expanded: true, folders: [{ id: 't1', label: 'T1', size: '1 B', expanded: true, files: [{ name: 'a.md', path: '/t1/a.md' }] }] }
                } } });
                s._handleFileClick({ detail: { path: '/t1/a.md' } });
                const afterClick = s._selectedFilePath;

                // Collapsing folder keeps selection
                s._handleMessage({ data: { type: 'update', payload: {
                    tasks: { expanded: true, folders: [{ id: 't1', label: 'T1', size: '1 B', expanded: false, files: [] }] }
                } } });
                const afterCollapse = s._selectedFilePath;

                // Deleting file while expanded clears selection
                s._handleMessage({ data: { type: 'update', payload: {
                    tasks: { expanded: true, folders: [{ id: 't1', label: 'T1', size: '1 B', expanded: true, files: [] }] }
                } } });
                const afterFileDelete = s._selectedFilePath;

                // Select again, then delete parent folder -> clears selection
                s._handleMessage({ data: { type: 'update', payload: {
                    tasks: { expanded: true, folders: [{ id: 't1', label: 'T1', size: '1 B', expanded: true, files: [{ name: 'b.md', path: '/t1/b.md' }] }] }
                } } });
                s._handleFileClick({ detail: { path: '/t1/b.md' } });
                s._handleMessage({ data: { type: 'update', payload: {
                    tasks: { expanded: true, folders: [] }
                } } });
                const afterFolderDelete = s._selectedFilePath;

                process.stdout.write(JSON.stringify({ afterClick, afterCollapse, afterFileDelete, afterFolderDelete }));
            `;
            const selOut = JSON.parse(execFileSync(process.execPath, ['-e', selectionScript], { encoding: 'utf8' }));
            assert.strictEqual(selOut.afterClick, '/t1/a.md');
            assert.strictEqual(selOut.afterCollapse, '/t1/a.md');
            assert.strictEqual(selOut.afterFileDelete, null, 'Deleting selected file must clear _selectedFilePath');
            assert.strictEqual(selOut.afterFolderDelete, null, 'Deleting parent folder must clear _selectedFilePath');

            // #21 & #25 reproduction:
            // #21: narrow sidebar updated() waits for sidebar-footer updateComplete and syncs .single-column
            // #25: _applyState clears _user and _tokenUsage when explicitly null
            const batch4Script = `
                const classes = new Set();
                const actionBtnRow = {
                    classList: {
                        add: (c) => classes.add(c),
                        remove: (c) => classes.delete(c)
                    }
                };
                global.window = {};
                global.acquireVsCodeApi = () => ({ postMessage() {}, getState() { return undefined; }, setState() {} });
                const { SidebarApp } = require(${JSON.stringify(outputPath)});
                global.document = { body: { clientWidth: 180 } };
                const s = new SidebarApp();
                s.isConnected = true;
                s.querySelectorAll = (sel) => sel === '.action-buttons' ? [actionBtnRow] : [];
                let resolveFooter;
                const footerUpdate = new Promise(r => { resolveFooter = r; });
                s.querySelector = (sel) => sel === 'sidebar-footer' ? { updateComplete: footerUpdate } : null;

                s.updated(new Map());
                const beforeFooterDone = classes.has('single-column');
                // Simulate async footer render populating .action-buttons later
                classes.clear();
                resolveFooter();
                footerUpdate.then(() => {
                    const afterNarrowFooterDone = classes.has('single-column');
                    global.document.body.clientWidth = 260;
                    s.updated(new Map());
                    const afterWide = classes.has('single-column');

                    s._handleMessage({ data: { type: 'update', payload: {
                        user: { email: 'u@example.com', tier: 'Pro' },
                        tokenUsage: { formatted: { promptAvailable: '10', promptMonthly: '100', flowAvailable: '0', flowMonthly: '0' } }
                    } } });
                    const hadUser = s._user !== null;
                    const hadToken = s._tokenUsage !== null;
                    s._handleMessage({ data: { type: 'update', payload: { user: null, tokenUsage: null } } });

                    process.stdout.write(JSON.stringify({
                        beforeFooterDone,
                        afterNarrowFooterDone,
                        afterWide,
                        hadUser,
                        hadToken,
                        clearedUser: s._user,
                        clearedToken: s._tokenUsage
                    }));
                });
            `;
            const b4Out = JSON.parse(execFileSync(process.execPath, ['-e', batch4Script], { encoding: 'utf8' }));
            assert.strictEqual(b4Out.beforeFooterDone, true);
            assert.strictEqual(b4Out.afterNarrowFooterDone, true, 'Narrow sidebar must add single-column after footer updateComplete');
            assert.strictEqual(b4Out.afterWide, false, 'Wide sidebar must remove single-column');
            assert.strictEqual(b4Out.hadUser, true);
            assert.strictEqual(b4Out.hadToken, true);
            assert.strictEqual(b4Out.clearedUser, null, 'Explicit null user update must clear stale _user');
            assert.strictEqual(b4Out.clearedToken, null, 'Explicit null tokenUsage update must clear stale _tokenUsage');
        } finally {
            fs.unlinkSync(outputPath);
        }
    });
});
