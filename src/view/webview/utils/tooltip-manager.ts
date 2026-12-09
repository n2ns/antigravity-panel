/**
 * Global Tooltip Manager
 * Handles creating and positioning a dedicated tooltip element.
 * Detached from CSS :after pseudo-elements for better control.
 */

export class TooltipManager {
    private _tooltipEl: HTMLElement;
    private _activeTarget: HTMLElement | null = null;
    private _hideTimeout: number | undefined;
    private _mutationObserver: MutationObserver | null = null;
    private readonly _mouseOverHandler = this._handleMouseOver.bind(this);
    private readonly _mouseOutHandler = this._handleMouseOut.bind(this);
    private readonly _scrollHandler = this._handleScroll.bind(this);

    constructor() {
        this._tooltipEl = this._createTooltipElement();
        this._attachListeners();
    }

    private _createTooltipElement(): HTMLElement {
        const el = document.createElement('div');
        el.className = 'global-tooltip';
        el.style.position = 'fixed';
        el.style.zIndex = '10000';
        el.style.visibility = 'hidden';
        el.style.opacity = '0';
        el.style.pointerEvents = 'none';
        el.style.transition = 'opacity 0.15s ease';
        document.body.appendChild(el);
        return el;
    }

    private _attachListeners(): void {
        document.body.addEventListener('mouseover', this._mouseOverHandler);
        document.body.addEventListener('mouseout', this._mouseOutHandler);
        if (typeof document.addEventListener === 'function') {
            document.addEventListener('scroll', this._scrollHandler, true);
        }
        if (typeof MutationObserver !== 'undefined' && typeof Node !== 'undefined' && document.body instanceof Node) {
            this._mutationObserver = new MutationObserver(() => {
                if (this._activeTarget && this._activeTarget.isConnected === false) {
                    this._clearHideTimeout();
                    this._hideTooltip();
                }
            });
            this._mutationObserver.observe(document.body, { childList: true, subtree: true });
        }
    }

    private _clearHideTimeout(): void {
        if (this._hideTimeout !== undefined) {
            window.clearTimeout(this._hideTimeout);
            this._hideTimeout = undefined;
        }
    }

    dispose(): void {
        document.body.removeEventListener('mouseover', this._mouseOverHandler);
        document.body.removeEventListener('mouseout', this._mouseOutHandler);
        if (typeof document.removeEventListener === 'function') {
            document.removeEventListener('scroll', this._scrollHandler, true);
        }
        this._mutationObserver?.disconnect();
        this._mutationObserver = null;
        this._clearHideTimeout();

        this._activeTarget = null;
        this._tooltipEl.remove();
    }

    private _handleScroll(): void {
        if (this._activeTarget) {
            this._clearHideTimeout();
            this._hideTooltip();
        }
    }

    private _handleMouseOver(e: MouseEvent): void {
        const target = e.target as HTMLElement | null;
        const tooltipSource = target?.closest?.('[data-tooltip]') as HTMLElement | null;

        if (!tooltipSource) {
            if (
                this._activeTarget
                && (this._activeTarget.isConnected === false
                    || (target && typeof this._activeTarget.contains === 'function' && !this._activeTarget.contains(target)))
            ) {
                this._clearHideTimeout();
                this._hideTooltip();
            }
            return;
        }

        // Determine content
        const content = tooltipSource.getAttribute('data-tooltip');
        if (!content) return;

        this._clearHideTimeout();

        this._activeTarget = tooltipSource;
        this._showTooltip(content, tooltipSource);
    }

    private _handleMouseOut(e: MouseEvent): void {
        if (this._activeTarget && this._activeTarget.isConnected === false) {
            this._clearHideTimeout();
            this._hideTooltip();
            return;
        }
        const target = e.target as HTMLElement | null;
        const tooltipSource = target?.closest?.('[data-tooltip]') as HTMLElement | null;

        // Only hide if we are leaving the current target
        if (tooltipSource && tooltipSource === this._activeTarget) {
            this._hideTimeout = window.setTimeout(() => {
                this._hideTooltip();
            }, 50);
        }
    }

    private _showTooltip(content: string, target: HTMLElement): void {
        this._tooltipEl.textContent = content;
        this._tooltipEl.style.visibility = 'visible';
        this._tooltipEl.style.opacity = '1';

        // Position Calculation
        const rect = target.getBoundingClientRect();
        // Use document.documentElement for viewport width (ignoring scrollbars if possible)
        const viewportWidth = document.documentElement.clientWidth || document.body.clientWidth;

        // 1. Horizontal Positioning: Always left-aligned with panel, full width allowed
        // (set first: the width decides the wrapped height measured below)
        this._tooltipEl.style.left = '10px';
        this._tooltipEl.style.right = 'auto'; // Reset right
        this._tooltipEl.style.width = 'auto';  // Reset width
        this._tooltipEl.style.boxSizing = 'border-box';
        // Max width = viewport width - 20px (10px margin on each side)
        this._tooltipEl.style.maxWidth = `${viewportWidth - 20}px`;

        // 2. Vertical Positioning: Above the element + gap, shifted up by own height via transform;
        // below the element when there is no room above (e.g. near the top of the sidebar)
        const gap = 8;
        if (rect.top - gap - this._tooltipEl.offsetHeight >= 0) {
            this._tooltipEl.style.top = `${rect.top - gap}px`;
            this._tooltipEl.style.transform = 'translateY(-100%)';
        } else {
            this._tooltipEl.style.top = `${rect.bottom + gap}px`;
            this._tooltipEl.style.transform = 'none';
        }
    }

    private _hideTooltip(): void {
        this._tooltipEl.style.opacity = '0';
        this._tooltipEl.style.visibility = 'hidden';
        this._activeTarget = null;
    }
}
