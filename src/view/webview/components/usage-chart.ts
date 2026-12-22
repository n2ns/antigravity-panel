/**
 * UsageChart - Usage bar chart component (Light DOM)
 */

import { LitElement, html, nothing } from 'lit';
import { customElement, property } from 'lit/decorators.js';
import type { UsageChartData, WindowWithVsCode } from '../types.js';

@customElement('usage-chart')
export class UsageChart extends LitElement {
  @property({ type: Object })
  data: UsageChartData | null = null;

  // Light DOM mode
  createRenderRoot() { return this; }

  protected render() {
    if (!this.data || !this.data.buckets || this.data.buckets.length === 0) {
      return nothing;
    }

    const { buckets, interval, prediction, groupLabels } = this.data;
    const bucketTotals = buckets.map(bucket => bucket.items.reduce(
      (sum, item) => sum + (Number.isFinite(item.usage) && item.usage > 0 ? item.usage : 0),
      0
    ));
    const totalConsumption = bucketTotals.reduce((sum, usage) => sum + usage, 0);
    if (totalConsumption <= 0) {
      return nothing;
    }

    const t = (window as unknown as WindowWithVsCode).__TRANSLATIONS__;
    const runwayText = prediction?.runway === 'Stable'
      ? (t?.usageStable || 'Usage stable')
      : prediction?.runway;
    const effectiveMaxUsage = Math.max(...bucketTotals, 0.01);

    const formatUsage = (usage: number): string => usage > 0 && usage < 0.1
      ? usage.toFixed(2)
      : usage.toFixed(1);
    const formatInterval = (seconds: number): string => seconds >= 60 && seconds % 60 === 0
      ? `${seconds / 60}m/bar`
      : `${seconds}s/bar`;

    const displayMinutes = typeof this.data.displayMinutes === 'number' && Number.isFinite(this.data.displayMinutes) && this.data.displayMinutes > 0
      ? this.data.displayMinutes
      : 90;
    const intervalSeconds = typeof interval === 'number' && Number.isFinite(interval) && interval > 0
      ? interval
      : Math.max(1, Math.round((displayMinutes * 60) / buckets.length));
    const titleText = (t?.lastNMin || 'Last {0} min').replace('{0}', String(displayMinutes));

    return html`
      <div class="usage-chart">
        <div class="usage-chart-title"
             data-tooltip="${t?.chartLegendTooltip || 'Each bar shows quota percentage points consumed per interval. Height = consumption intensity.'}">
          <span>${titleText}</span>
          <span class="usage-total">${t?.totalConsumed || 'consumed'}: ${formatUsage(totalConsumption)} pp</span>
        </div>
        <div class="usage-chart-bars">
          ${buckets.map(bucket => {
      const maxHeight = 34;
      const gradientStops: string[] = [];
      const tooltipParts: string[] = [];
      const validItems = bucket.items.filter(item => Number.isFinite(item.usage) && item.usage > 0);
      const bucketTotal = validItems.reduce((sum, item) => sum + item.usage, 0);

      if (bucketTotal > 0) {
        let cumulative = 0;
        for (const item of validItems) {
          const startPct = (cumulative / bucketTotal) * 100;
          cumulative += item.usage;
          const endPct = (cumulative / bucketTotal) * 100;
          const color = item.color || '#888';
          gradientStops.push(`${color} ${startPct.toFixed(2)}% ${endPct.toFixed(2)}%`);

          const label = groupLabels?.[item.groupId] || item.groupId;
          tooltipParts.push(`${label}: -${formatUsage(item.usage)} pp`);
        }
      }

      const rawHeight = (bucketTotal / effectiveMaxUsage) * maxHeight;
      const hasUsage = bucketTotal > 0;
      const totalHeight = hasUsage ? Math.min(Math.max(3, rawHeight), maxHeight) : 1;
      const background = gradientStops.length > 0
        ? `linear-gradient(to top, ${gradientStops.join(', ')})`
        : 'var(--vscode-widget-border, rgba(255, 255, 255, 0.15))';

      const bucketTime = new Date(bucket.endTime).toLocaleTimeString([], {
        hour: '2-digit',
        minute: '2-digit'
      });
      const tooltip = tooltipParts.length > 0
        ? `${bucketTime}\n${tooltipParts.join('\n')}`
        : `${bucketTime}\n${t?.noReportedQuotaChange || 'No reported quota change'}`;

      return html`
              <div class="usage-bar ${hasUsage ? '' : 'empty'}"
                   style="height: ${totalHeight}px; background: ${background}" 
                   data-tooltip="${tooltip}">
              </div>`;
    })}
        </div>
        <div class="usage-legend">
          <div class="timeline-info">${formatInterval(intervalSeconds)}</div>
          <div class="prediction-info" style="display: flex; gap: 6px;">
            ${prediction && prediction.usageRate > 0 ? html`
              <span data-tooltip="${t?.usageRateTooltip || 'Usage Rate: Average percentage of quota consumed per hour'}">
                🔥${prediction.usageRate.toFixed(1)} pp/h
              </span>
              <span class="legend-sep">·</span>
              <span data-tooltip="${t?.runwayTooltip || 'Runway: Estimated remaining time before quota is exhausted'}">
                ⏱️${runwayText}
              </span>
            ` : (prediction ? html`
              <span data-tooltip="${prediction.runway === 'Stable'
        ? (t?.stableStatusTooltip || 'Quota usage status: Stable')
        : (t?.runwayTooltip || 'Runway: Estimated remaining time before quota is exhausted')}">
                ⏱️${runwayText}
              </span>
            ` : nothing)}
          </div>
        </div>
      </div>
    `;
  }
}
