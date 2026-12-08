import * as assert from 'assert';
import * as fs from 'fs';
import * as sinon from 'sinon';
import * as vscode from 'vscode';
import { isAllowedExternalUrl, SidebarProvider } from '../../view/sidebar-provider';

suite('Sidebar Security Test Suite', () => {
    test('isAllowedExternalUrl allows only valid HTTPS URLs', () => {
        assert.strictEqual(isAllowedExternalUrl('https://github.com/n2ns/antigravity-panel'), true);
        assert.strictEqual(isAllowedExternalUrl('https://github.com/n2ns/antigravity-panel/issues'), true);

        assert.strictEqual(isAllowedExternalUrl('http://example.com'), false);
        assert.strictEqual(isAllowedExternalUrl('file:///etc/passwd'), false);
        assert.strictEqual(isAllowedExternalUrl('command:workbench.action.terminal.new'), false);
        assert.strictEqual(isAllowedExternalUrl('javascript:alert(1)'), false);
        assert.strictEqual(isAllowedExternalUrl('vscode://settings'), false);
        assert.strictEqual(isAllowedExternalUrl('not a url'), false);
    });

    test('SidebarProvider disposes view listeners and stops postMessage on onDidDispose and re-resolve', () => {
        const ws = vscode.workspace as unknown as {
            onDidChangeConfiguration?: (cb: unknown) => vscode.Disposable;
        };
        const uriApi = vscode.Uri as unknown as {
            joinPath?: (base: vscode.Uri, ...segments: string[]) => vscode.Uri;
        };
        const vsAny = vscode as unknown as { extensions?: unknown };
        const origOnConfig = ws.onDidChangeConfiguration;
        const origJoinPath = uriApi.joinPath;
        const origExtensions = vsAny.extensions;

        ws.onDidChangeConfiguration = () => ({ dispose: () => { } });
        uriApi.joinPath = (base: vscode.Uri, ...segments: string[]) =>
            vscode.Uri.file(`${base.fsPath}/${segments.join('/')}`);
        vsAny.extensions = { getExtension: () => ({ packageJSON: { version: '0.0.0-test' } }) };

        try {
            const onStateChange = new vscode.EventEmitter<unknown>();
            const onQuotaChange = new vscode.EventEmitter<unknown>();
            const onCacheChange = new vscode.EventEmitter<unknown>();
            const onTreeChange = new vscode.EventEmitter<unknown>();
            const mockVm = {
                onStateChange: onStateChange.event,
                onQuotaChange: onQuotaChange.event,
                onCacheChange: onCacheChange.event,
                onTreeChange: onTreeChange.event,
                getSidebarData: () => ({ quotas: [] }),
            };

            const provider = new SidebarProvider(vscode.Uri.file('/ext') as vscode.Uri, mockVm as any);

            const makeView = () => {
                let receiveDisposed = 0;
                const disposeListeners: Array<() => void> = [];
                const posted: unknown[] = [];
                const view = {
                    onDidDispose: (cb: () => void) => {
                        disposeListeners.push(cb);
                        return { dispose: () => { } };
                    },
                    webview: {
                        options: {},
                        html: '',
                        cspSource: 'vscode-resource:',
                        asWebviewUri: (u: vscode.Uri) => u,
                        onDidReceiveMessage: () => ({ dispose: () => { receiveDisposed++; } }),
                        postMessage: (msg: unknown) => {
                            posted.push(msg);
                            return Promise.resolve(true);
                        },
                    },
                };
                return {
                    view: view as unknown as vscode.WebviewView,
                    posted,
                    getReceiveDisposed: () => receiveDisposed,
                    fireDispose: () => { disposeListeners.forEach(cb => cb()); },
                };
            };

            const v1 = makeView();
            provider.resolveWebviewView(v1.view, {} as any, {} as any);
            assert.strictEqual(v1.posted.length, 1);

            // Simulates collapsing/hiding sidebar when retainContextWhenHidden is false
            v1.fireDispose();
            assert.strictEqual(v1.getReceiveDisposed(), 1, 'Disposing view must dispose its message listener');

            onStateChange.fire({});
            assert.strictEqual(v1.posted.length, 1, 'Disposed view must not receive postMessage updates');

            // Re-resolving must dispose previous view listeners cleanly without accumulating
            const v2 = makeView();
            const v3 = makeView();
            provider.resolveWebviewView(v2.view, {} as any, {} as any);
            provider.resolveWebviewView(v3.view, {} as any, {} as any);
            assert.strictEqual(v2.getReceiveDisposed(), 1, 'Re-resolving must clean up previous view listeners');

            onStateChange.fire({});
            assert.strictEqual(v2.posted.length, 1, 'Replaced view must not receive later postMessage');
            assert.strictEqual(v3.posted.length, 2, 'Active view receives state updates');

            provider.dispose();
        } finally {
            ws.onDidChangeConfiguration = origOnConfig;
            uriApi.joinPath = origJoinPath;
            vsAny.extensions = origExtensions;
        }
    });

    test('openRules shows only one error popup when ensureFileExists fails to create the file', async () => {
        const ws = vscode.workspace as unknown as {
            onDidChangeConfiguration?: (cb: unknown) => vscode.Disposable;
        };
        const uriApi = vscode.Uri as unknown as {
            joinPath?: (base: vscode.Uri, ...segments: string[]) => vscode.Uri;
        };
        const vsAny = vscode as unknown as { extensions?: unknown };
        const origOnConfig = ws.onDidChangeConfiguration;
        const origJoinPath = uriApi.joinPath;
        const origExtensions = vsAny.extensions;

        ws.onDidChangeConfiguration = () => ({ dispose: () => { } });
        uriApi.joinPath = (base: vscode.Uri, ...segments: string[]) =>
            vscode.Uri.file(`${base.fsPath}/${segments.join('/')}`);
        vsAny.extensions = { getExtension: () => ({ packageJSON: { version: '0.0.0-test' } }) };

        const errStub = sinon.stub(vscode.window, 'showErrorMessage').resolves(undefined);
        const cmdSpy = sinon.spy(vscode.commands, 'executeCommand');
        sinon.stub(fs.promises, 'access').rejects(new Error('ENOENT'));
        sinon.stub(fs.promises, 'mkdir').rejects(new Error('EACCES: permission denied'));

        try {
            const onStateChange = new vscode.EventEmitter<unknown>();
            const onQuotaChange = new vscode.EventEmitter<unknown>();
            const onCacheChange = new vscode.EventEmitter<unknown>();
            const onTreeChange = new vscode.EventEmitter<unknown>();
            const mockVm = {
                onStateChange: onStateChange.event,
                onQuotaChange: onQuotaChange.event,
                onCacheChange: onCacheChange.event,
                onTreeChange: onTreeChange.event,
                getSidebarData: () => ({ quotas: [] }),
            };

            const provider = new SidebarProvider(vscode.Uri.file('/ext') as vscode.Uri, mockVm as any);
            let messageHandler: ((msg: { type: string }) => unknown) | undefined;
            const view = {
                onDidDispose: () => ({ dispose: () => { } }),
                webview: {
                    options: {},
                    html: '',
                    cspSource: 'vscode-resource:',
                    asWebviewUri: (u: vscode.Uri) => u,
                    onDidReceiveMessage: (cb: (msg: { type: string }) => unknown) => {
                        messageHandler = cb;
                        return { dispose: () => { } };
                    },
                    postMessage: () => Promise.resolve(true),
                },
            } as unknown as vscode.WebviewView;

            provider.resolveWebviewView(view, {} as any, {} as any);
            assert.ok(messageHandler, 'onDidReceiveMessage handler should be registered');

            messageHandler!({ type: 'openRules' });
            await new Promise(resolve => setTimeout(resolve, 20));

            assert.strictEqual(errStub.callCount, 1, 'File creation failure must show error popup once, not twice');
            assert.strictEqual(cmdSpy.withArgs('vscode.open').callCount, 0, 'Must not attempt vscode.open when ensureFileExists failed');

            provider.dispose();
        } finally {
            sinon.restore();
            ws.onDidChangeConfiguration = origOnConfig;
            uriApi.joinPath = origJoinPath;
            vsAny.extensions = origExtensions;
        }
    });
});
