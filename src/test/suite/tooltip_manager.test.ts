import * as assert from 'assert';
import { TooltipManager } from '../../view/webview/utils/tooltip-manager';

suite('TooltipManager Test Suite', () => {
    let originalDocument: any;
    let originalWindow: any;

    let mockElement: any;
    let mockBody: any;
    let eventListeners: Map<string, Function> = new Map();
    let createdElements: any[] = [];

    setup(() => {
        // Save original globals
        originalDocument = (global as any).document;
        originalWindow = (global as any).window;

        // Reset mocks
        eventListeners.clear();
        createdElements = [];

        // Mock Style
        const createMockStyle = () => new Proxy({}, {
            set: (target: any, prop: string, value: string) => {
                target[prop] = value;
                return true;
            },
            get: (target: any, prop: string) => target[prop]
        });

        // Mock Element
        class MockElement {
            style = createMockStyle();
            className = '';
            textContent = '';
            offsetHeight = 0;
            removed = false;

            closest(selector: string) {
                return selector === '[data-tooltip]' ? this : null;
            }

            getAttribute(name: string) {
                return name === 'data-tooltip' ? 'Test Tooltip Content' : null;
            }

            getBoundingClientRect() {
                return { top: 200, bottom: 230, left: 100, right: 150, width: 50, height: 30 };
            }

            remove() {
                this.removed = true;
            }
        }

        mockElement = new MockElement();

        // Mock Body
        mockBody = {
            appendChild: (el: any) => createdElements.push(el),
            addEventListener: (event: string, cb: Function) => eventListeners.set(event, cb),
            removeEventListener: (event: string, cb: Function) => {
                if (eventListeners.get(event) === cb) {
                    eventListeners.delete(event);
                }
            },
            clientWidth: 800 // Fallback width
        };

        // Mock Document
        (global as any).document = {
            createElement: (tag: string) => {
                const el = new MockElement();
                return el;
            },
            body: mockBody,
            documentElement: {
                clientWidth: 1024 // Viewport width
            }
        };

        // Mock Window
        (global as any).window = {
            setTimeout: (cb: Function, ms: number) => {
                cb(); // Execute immediately for testing
                return 123;
            },
            clearTimeout: (id: number) => { }
        };
    });

    teardown(() => {
        // Restore globals
        (global as any).document = originalDocument;
        (global as any).window = originalWindow;
    });

    test('should create tooltip element on initialization', () => {
        new TooltipManager();
        assert.strictEqual(createdElements.length, 1);
        assert.strictEqual(createdElements[0].className, 'global-tooltip');
        assert.strictEqual(createdElements[0].style.position, 'fixed');
    });

    test('should show tooltip on mouseover', () => {
        new TooltipManager();
        const mouseOverHandler = eventListeners.get('mouseover');
        assert.ok(mouseOverHandler, 'Mouseover listener should be attached');

        // Simulate mouseover event
        const mockEvent = { target: mockElement };
        mouseOverHandler!(mockEvent);

        const tooltipEl = createdElements[0];

        // Check visibility
        assert.strictEqual(tooltipEl.style.visibility, 'visible');
        assert.strictEqual(tooltipEl.style.opacity, '1');
        assert.strictEqual(tooltipEl.textContent, 'Test Tooltip Content');

        // Check Positioning logic
        // Top should be: rect.top (200) - 8 = 192
        assert.strictEqual(tooltipEl.style.top, '192px');

        // Left should be fixed 10px
        assert.strictEqual(tooltipEl.style.left, '10px');

        // Max-width should be viewport (1024) - 20 = 1004px
        assert.strictEqual(tooltipEl.style.maxWidth, '1004px');
    });

    test('should place tooltip above the element when it fits', () => {
        new TooltipManager();
        const tooltipEl = createdElements[0];
        tooltipEl.offsetHeight = 100; // rect.top (200) - 8 - 100 >= 0

        eventListeners.get('mouseover')!({ target: mockElement });

        assert.strictEqual(tooltipEl.style.top, '192px');
        assert.strictEqual(tooltipEl.style.transform, 'translateY(-100%)');
    });

    test('should flip tooltip below the element when there is no room above', () => {
        new TooltipManager();
        const tooltipEl = createdElements[0];
        tooltipEl.offsetHeight = 50;
        mockElement.getBoundingClientRect = () => ({ top: 20, bottom: 50, left: 100, right: 150, width: 50, height: 30 });

        eventListeners.get('mouseover')!({ target: mockElement });

        // Below: rect.bottom (50) + 8 = 58
        assert.strictEqual(tooltipEl.style.top, '58px');
        assert.strictEqual(tooltipEl.style.transform, 'none');
    });

    test('should hide tooltip on mouseout', () => {
        new TooltipManager();
        const mouseOverHandler = eventListeners.get('mouseover');
        const mouseOutHandler = eventListeners.get('mouseout');

        // 1. Show it first to set active target
        mouseOverHandler!({ target: mockElement });

        const tooltipEl = createdElements[0];
        assert.strictEqual(tooltipEl.style.visibility, 'visible');

        // 2. Hide it
        // We mocked setTimeout to execute immediately
        mouseOutHandler!({ target: mockElement });

        assert.strictEqual(tooltipEl.style.visibility, 'hidden');
        assert.strictEqual(tooltipEl.style.opacity, '0');
    });

    test('should remove listeners and tooltip element on dispose', () => {
        const manager = new TooltipManager();
        const tooltipEl = createdElements[0];

        assert.ok(eventListeners.has('mouseover'));
        assert.ok(eventListeners.has('mouseout'));

        manager.dispose();

        assert.strictEqual(eventListeners.has('mouseover'), false);
        assert.strictEqual(eventListeners.has('mouseout'), false);
        assert.strictEqual(tooltipEl.removed, true);
    });

    test('should hide tooltip when active target is detached from DOM without mouseout', () => {
        const manager = new TooltipManager();
        const mouseOverHandler = eventListeners.get('mouseover')!;
        const mouseOutHandler = eventListeners.get('mouseout')!;
        const tooltipEl = createdElements[0];

        mockElement.isConnected = true;
        mouseOverHandler({ target: mockElement });
        assert.strictEqual(tooltipEl.style.visibility, 'visible');

        // Lit re-render detaches the hovered element before mouseout fires on it
        mockElement.isConnected = false;
        const plainElement = {
            closest: () => null,
        };
        mouseOverHandler({ target: plainElement });
        assert.strictEqual(tooltipEl.style.visibility, 'hidden');
        assert.strictEqual(tooltipEl.style.opacity, '0');

        // Also cover mouseout arriving on another node after active target detached
        mockElement.isConnected = true;
        mouseOverHandler({ target: mockElement });
        assert.strictEqual(tooltipEl.style.visibility, 'visible');
        mockElement.isConnected = false;
        mouseOutHandler({ target: plainElement });
        assert.strictEqual(tooltipEl.style.visibility, 'hidden');
        assert.strictEqual(tooltipEl.style.opacity, '0');

        manager.dispose();
    });

    test('#8 should hide tooltip on capture-phase scroll and remove scroll listener on dispose', () => {
        const docScrollListeners: Array<{ type: string; cb: Function; capture: unknown }> = [];
        const doc = (global as any).document;
        doc.addEventListener = (type: string, cb: Function, capture: unknown) => {
            docScrollListeners.push({ type, cb, capture });
        };
        doc.removeEventListener = (type: string, cb: Function, capture: unknown) => {
            const idx = docScrollListeners.findIndex(l => l.type === type && l.cb === cb && l.capture === capture);
            if (idx !== -1) docScrollListeners.splice(idx, 1);
        };

        const manager = new TooltipManager();
        const scrollEntry = docScrollListeners.find(l => l.type === 'scroll' && l.capture === true);
        assert.ok(scrollEntry, 'Capture-phase scroll listener should be registered on document');

        const tooltipEl = createdElements[0];
        eventListeners.get('mouseover')!({ target: mockElement });
        assert.strictEqual(tooltipEl.style.visibility, 'visible');

        scrollEntry!.cb();
        assert.strictEqual(tooltipEl.style.visibility, 'hidden');
        assert.strictEqual(tooltipEl.style.opacity, '0');

        manager.dispose();
        assert.strictEqual(docScrollListeners.filter(l => l.type === 'scroll').length, 0, 'Scroll listener must be removed on dispose');
    });
});
