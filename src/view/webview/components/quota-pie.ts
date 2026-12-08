/**
 * QuotaPie - Quota pie chart component (Light DOM)
 */

import { LitElement, html, nothing } from 'lit';
import { customElement, property } from 'lit/decorators.js';

import { formatTimeUntilReset } from '../../../shared/utils/format';
import { getGaugeRenderer } from './quota/renderers/index';
import { QuotaData } from './quota/types';
import type { WeeklyLimitData, WindowWithVsCode } from '../types.js';

/** Re-render cadence for the live countdown (display granularity is 1 minute) */
const COUNTDOWN_TICK_MS = 30_000;

@customElement('quota-pie')
export class QuotaPie extends LitElement {
  @property({ type: Object }) data?: QuotaData;

  @property({ type: String }) color: string = '#007acc';

  @property({ type: String }) label: string = '';

  @property({ type: String }) gaugeStyle: string = 'semi-arc';

  private _tickTimer: ReturnType<typeof setInterval> | null = null;

  // Light DOM mode
  createRenderRoot() { return this; }

  connectedCallback() {
    super.connectedCallback();
    this._tickTimer = setInterval(() => {
      if (this.data?.resetDate !== undefined || this.data?.weekly?.resetDate !== undefined) this.requestUpdate();
    }, COUNTDOWN_TICK_MS);
  }

  disconnectedCallback() {
    if (this._tickTimer) {
      clearInterval(this._tickTimer);
      this._tickTimer = null;
    }
    super.disconnectedCallback();
  }

  /** Live countdown from the absolute reset timestamp; server-formatted string as fallback */
  private get resetTimeText(): string {
    if (this.data?.resetDate !== undefined) {
      return formatTimeUntilReset(this.data.resetDate - Date.now());
    }
    return this.data?.resetTime ?? '';
  }

  private renderWeekly(weekly: WeeklyLimitData) {
    const t = (window as unknown as WindowWithVsCode).__TRANSLATIONS__;
    const resetText = weekly.resetDate !== undefined
      ? formatTimeUntilReset(weekly.resetDate - Date.now())
      : weekly.resetTime;
    const remaining = resetText === 'Ready'
      ? 100
      : Math.min(100, Math.max(0, weekly.remaining));
    const isFiveHour = weekly.kind === '5h';
    const label = isFiveHour ? '5h' : (t?.weekly || 'Weekly');
    const tooltip = isFiveHour
      ? (t?.fiveHourLimitTooltip || 'Official 5-hour limit reported by Antigravity, shared by all models in this pool.')
      : (t?.weeklyLimitTooltip || 'Official weekly limit reported by Antigravity, shared by all models in this pool.');
    return html`
      <div class="weekly-limit"
           data-tooltip="${tooltip}">
        <div class="weekly-limit-header">
          <span>${label}</span>
          <span class="weekly-limit-value">${remaining.toFixed(0)}%</span>
        </div>
        <div class="weekly-limit-track">
          <div class="weekly-limit-fill" style="width: ${remaining}%; background: ${this.color};"></div>
        </div>
        <div class="weekly-limit-reset">↻ ${resetText}</div>
      </div>
    `;
  }

  protected render() {
    const renderFunc = getGaugeRenderer(this.gaugeStyle);
    const weekly = this.data?.weekly;
    const hasData = this.data?.hasData ?? false;
    const resetTime = this.resetTimeText;
    const remaining = hasData && resetTime === 'Ready' ? 100 : (this.data?.remaining ?? 0);
    return html`
      ${renderFunc({
        data: {
          hasData,
          remaining,
          resetTime
        },
        color: this.color,
        label: this.label
      })}
      ${weekly ? this.renderWeekly(weekly) : nothing}
    `;
  }
}
