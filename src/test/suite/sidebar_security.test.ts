import * as assert from 'assert';
import { isAllowedExternalUrl } from '../../view/sidebar-provider';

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
});
