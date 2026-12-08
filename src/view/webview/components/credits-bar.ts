/**
 * CreditsBar - Credits display bar component
 * Shows subscription credits and optionally the static Prompt/Flow rows
 */

import { LitElement, html } from 'lit';
import { customElement, property } from 'lit/decorators.js';
import type { TokenUsageData, WindowWithVsCode } from '../types.js';

@customElement('credits-bar')
export class CreditsBar extends LitElement {
  @property({ type: Object })
  tokenUsage: TokenUsageData | null = null;

  @property({ type: Boolean })
  showPromptFlowCredits = false;

  // Light DOM mode for consistent styling
  createRenderRoot() { return this; }

  render() {
    if (!this.tokenUsage) {
      return html``;
    }

    const { promptCredits, flowCredits, formatted, userCredits } = this.tokenUsage;
    const t = (window as unknown as WindowWithVsCode).__TRANSLATIONS__ || {};

    const showPromptCredits = this.showPromptFlowCredits && Boolean(promptCredits);
    const showFlowCredits = this.showPromptFlowCredits && Boolean(flowCredits);

    // Subscription credits remain visible even when static Prompt/Flow rows are hidden.
    if (!showPromptCredits && !showFlowCredits && (!userCredits || userCredits.length === 0)) {
      return html``;
    }

    const availText = (v: number | string) => (t.creditsAvailable || 'Available: {0}').replace('{0}', String(v));
    const limitText = (v: number | string) => (t.creditsLimit || 'Limit: {0}').replace('{0}', String(v));

    return html`
      <div class="credits-bar">
        ${showPromptCredits || showFlowCredits ? html`<div class="credits-title">AI Credits</div>` : ''}
        ${showPromptCredits && promptCredits ? html`
          <div class="credit-item" data-tooltip="${t.promptTooltip || 'Reasoning Credits: Consumed by conversation input and result generation (thinking).'}\n${availText(promptCredits.available)}\n${limitText(promptCredits.monthly)}">
            <div class="credit-header">
              <span class="credit-label">${t.promptCredits || 'Prompt'}</span>
              <span class="credit-value">${formatted.promptAvailable}/${formatted.promptMonthly}</span>
            </div>
            <div class="credit-progress">
              <div class="credit-fill" style="width: ${promptCredits.remainingPercentage}%; background: ${this._getColor(promptCredits.remainingPercentage)};"></div>
            </div>
          </div>
        ` : ''}
        ${showFlowCredits && flowCredits ? html`
          <div class="credit-item" data-tooltip="${t.flowTooltip || 'Execution Credits: Consumed by steps during search, modification, and command execution (operation).'}\n${availText(flowCredits.available)}\n${limitText(flowCredits.monthly)}">
            <div class="credit-header">
              <span class="credit-label">${t.flowCredits || 'Flow'}</span>
              <span class="credit-value">${formatted.flowAvailable}/${formatted.flowMonthly}</span>
            </div>
            <div class="credit-progress">
              <div class="credit-fill" style="width: ${flowCredits.remainingPercentage}%; background: ${this._getColor(flowCredits.remainingPercentage)};"></div>
            </div>
          </div>
        ` : ''}
        ${userCredits ? userCredits.map(c => {
          const label = c.creditType.split('_').map(w => w.toLowerCase() === 'ai' ? 'AI' : w.charAt(0).toUpperCase() + w.slice(1).toLowerCase()).join(' ');
          const tooltip = (t.userCreditsTooltip || '{0} Credits\nAvailable: {1}')
            .replace('{0}', label)
            .replace('{1}', String(c.creditAmount));
          return html`
            <div class="credit-item" data-tooltip="${tooltip}">
              <div class="credit-header">
                <span class="credit-label">${label}</span>
                <span class="credit-value">${c.creditAmount}</span>
              </div>
              <div class="credit-progress">
                <div class="credit-fill" style="width: 100%; background: var(--vscode-charts-blue, #3794ff);"></div>
              </div>
            </div>
          `;
        }) : ''}
      </div>
    `;
  }

  private _getColor(remainingPct: number): string {
    if (remainingPct <= 10) return 'var(--vscode-charts-red, #f14c4c)';
    if (remainingPct <= 30) return 'var(--vscode-charts-yellow, #cca700)';
    return 'var(--vscode-charts-green, #89d185)';
  }
}
