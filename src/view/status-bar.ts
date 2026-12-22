/**
 * StatusBarManager: Encapsulates status bar UI
 * 
 * Subscribes to AppViewModel for updates.
 */

import * as vscode from "vscode";
import { AppViewModel } from "../view-model/app.vm";
import { StatusBarData, StatusBarGroupItem } from "../view-model/types";
import { ConfigManager } from "../shared/config/config_manager";
import { formatBytes } from "../shared/utils/format";

export class StatusBarManager implements vscode.Disposable {
    private item: vscode.StatusBarItem;
    private _disposables: vscode.Disposable[] = [];

    constructor(
        private readonly viewModel: AppViewModel,
        private readonly configManager: ConfigManager
    ) {
        this.item = vscode.window.createStatusBarItem(
            vscode.StatusBarAlignment.Right,
            100
        );
        this.item.command = "tfa.openPanel";

        // Subscribe to state changes
        this._disposables.push(
            this.viewModel.onStateChange(() => this.update()),
            this.viewModel.onQuotaChange(() => this.update()),
            this.viewModel.onCacheChange(() => this.update())
        );

        const configWatcher = (vscode.workspace as unknown as {
            onDidChangeConfiguration?: (cb: (e: { affectsConfiguration: (s: string) => boolean }) => void) => vscode.Disposable;
        }).onDidChangeConfiguration;
        if (typeof configWatcher === "function") {
            this._disposables.push(
                configWatcher((e) => {
                    if (
                        e.affectsConfiguration("tfa.status") ||
                        e.affectsConfiguration("tfa.dashboard.includeSecondaryModels")
                    ) {
                        this.update();
                    }
                })
            );
        }
    }

    showLoading(): void {
        const config = this.configManager.getConfig();
        if (!config["status.showQuota"] && !config["status.showCache"]) {
            this.item.hide();
            return;
        }
        this.item.text = "$(sync~spin) TFA";
        this.item.tooltip = `Antigravity Panel: ${vscode.l10n.t('Detecting...')}`;
        this.item.show();
    }

    showError(message: string): void {
        this.item.text = "$(warning) TFA";
        this.item.tooltip = `Antigravity Panel: ${message}`;
        this.item.show();
    }

    /**
     * Update StatusBar from ViewModel data
     */
    update(): void {
        const config = this.configManager.getConfig();
        const appState = this.viewModel.getState();

        if (!config["status.showQuota"] && !config["status.showCache"]) {
            this.item.hide();
            return;
        }

        if (config["status.showQuota"] && appState.connectionStatus === 'failed') {
            this.showError(vscode.l10n.t('Connection failed'));
            return;
        }

        this.render(
            this.viewModel.getStatusBarData(),
            appState.cache,
            config["status.showQuota"],
            config["status.showCache"],
            config["status.showCredits"] ?? true,
            config["status.quotaWindow"] ?? "5h",
            config["status.scope"],
            config["status.hiddenPools"] ?? [],
            config["status.warningThreshold"],
            config["status.criticalThreshold"],
            config["dashboard.includeSecondaryModels"]
        );
    }

    private render(
        statusData: StatusBarData,
        cache: { totalSize: number } | null,
        showQuota: boolean,
        showCache: boolean,
        showCredits: boolean,
        quotaWindow: '5h' | 'weekly' | 'both',
        scope: 'primary' | 'all',
        hiddenPools: string[],
        warningThreshold: number,
        criticalThreshold: number,
        includeSecondaryModels: boolean
    ): void {
        const parts: string[] = [];
        const tooltipRows: string[] = [];
        const hiddenPoolSet = new Set(hiddenPools.map(id => id.toLowerCase()));

        // Filter groups based on config
        const visibleGroups = statusData.allGroups.filter(g =>
            (includeSecondaryModels || g.id !== 'gpt') && !hiddenPoolSet.has(g.id.toLowerCase())
        );

        // No quota data yet (e.g. still detecting): show loading instead of a placeholder
        const quotaLoading = showQuota && statusData.allGroups.length === 0;

        const includePoolOnWeek = scope === 'all' && visibleGroups.length > 1;
        const appendGroupParts = (group: StatusBarGroupItem): void => {
            if (quotaWindow === 'weekly' && group.weekly) {
                const emoji = this.getStatusEmoji(this.getEffectivePercentage(group), warningThreshold, criticalThreshold);
                parts.push(`${emoji} ${group.shortLabel} ${Math.round(group.weekly.percentage)}% ${group.weekly.resetTime}`);
                return;
            }
            if (quotaWindow === 'both' && group.weekly) {
                const weeklyEmoji = this.getStatusEmoji(group.weekly.percentage, warningThreshold, criticalThreshold);
                if (group.fiveHourDisabled) {
                    parts.push(`${weeklyEmoji} ${group.shortLabel} Week ${Math.round(group.weekly.percentage)}% ${group.weekly.resetTime}`);
                    return;
                }
                const fiveHourEmoji = this.getStatusEmoji(group.percentage, warningThreshold, criticalThreshold);
                parts.push(`${fiveHourEmoji} ${group.shortLabel} 5h ${Math.round(group.percentage)}% ${group.resetTime}`);
                const weekPrefix = includePoolOnWeek ? `${group.shortLabel} ` : '';
                parts.push(`${weeklyEmoji} ${weekPrefix}Week ${Math.round(group.weekly.percentage)}% ${group.weekly.resetTime}`);
                return;
            }
            const statusEmoji = this.getStatusEmoji(
                this.getEffectivePercentage(group),
                warningThreshold,
                criticalThreshold
            );
            parts.push(`${statusEmoji} ${this.formatCombinedDisplay(group)}`);
        };

        if (quotaLoading) {
            parts.push("$(sync~spin) TFA");
        } else if (showQuota) {
            if (scope === 'all' && visibleGroups.length > 0) {
                visibleGroups.forEach(appendGroupParts);
            } else if (scope === 'primary') {
                const primary = statusData.primary;
                const primaryVisible = (includeSecondaryModels || primary.id !== 'gpt')
                    && !hiddenPoolSet.has(primary.id.toLowerCase());
                const targetGroup = primaryVisible ? primary : visibleGroups[0];
                if (targetGroup) {
                    appendGroupParts(targetGroup);
                }
            }

            // Build markdown table rows for each visible group
            visibleGroups.forEach(g => {
                if (g.fiveHourDisabled && g.weekly) {
                    const weeklyEmoji = this.getStatusEmoji(g.weekly.percentage, warningThreshold, criticalThreshold);
                    tooltipRows.push(`| ${weeklyEmoji} ${g.label} ${vscode.l10n.t('Weekly')} | ${Math.round(g.weekly.percentage)}% |  | ⏱ ${g.weekly.resetTime} |`);
                    return;
                }
                const emoji = this.getStatusEmoji(g.percentage, warningThreshold, criticalThreshold);
                tooltipRows.push(`| ${emoji} ${g.label} | ${Math.round(g.percentage)}% |  | ⏱ ${g.resetTime} |`);
                if (g.weekly) {
                    const weeklyEmoji = this.getStatusEmoji(g.weekly.percentage, warningThreshold, criticalThreshold);
                    tooltipRows.push(`| ${weeklyEmoji} ${g.label} ${vscode.l10n.t('Weekly')} | ${Math.round(g.weekly.percentage)}% |  | ⏱ ${g.weekly.resetTime} |`);
                }
            });
        }

        if (showCache && cache) {
            parts.push(`💿 ${formatBytes(cache.totalSize)}`);
            tooltipRows.push(`| 💿 ${vscode.l10n.t('Cache')} | ${formatBytes(cache.totalSize)} |  | |`);
        }

        if (showQuota && showCredits) {
            const credits = this.viewModel.getState().tokenUsage?.userCredits || [];
            credits.forEach(credit => {
                parts.push(`$(credit-card) ${credit.creditAmount}`);
                const label = credit.creditType
                    .split('_')
                    .map(w => w.toLowerCase() === 'ai' ? 'AI' : w.charAt(0).toUpperCase() + w.slice(1).toLowerCase())
                    .join(' ');
                tooltipRows.push(`| $(credit-card) ${label} | ${credit.creditAmount} |  | |`);
            });
        }

        if (parts.length === 0) {
            this.item.text = "$(check) TFA";
        } else {
            this.item.text = parts.join(" | ");
        }

        // Use MarkdownString with table for perfect alignment (no header)
        if (tooltipRows.length > 0) {
            const md = new vscode.MarkdownString();
            md.supportThemeIcons = true;
            if (quotaLoading) {
                md.appendMarkdown(`Antigravity Panel: ${vscode.l10n.t('Detecting...')}\n\n`);
            }
            // Hidden header row (required for markdown table) + spacer column
            md.appendMarkdown('|  |  |  |  |\n');
            md.appendMarkdown('|:--|--:|:--:|:--|\n');
            md.appendMarkdown(tooltipRows.join('\n'));
            this.item.tooltip = md;
        } else {
            this.item.tooltip = quotaLoading ? `Antigravity Panel: ${vscode.l10n.t('Detecting...')}` : "Antigravity Panel";
        }
        this.item.show();
    }

    /**
     * Combined display: always shows shortLabel + percentage + reset time
     * Example: "Flash 75% 2h 30m" or "Pro 100% Ready"
     */
    private formatCombinedDisplay(group: StatusBarGroupItem): string {
        return `${group.shortLabel} ${Math.round(group.percentage)}% ${group.resetTime}`;
    }

    /** The tighter of the 5-hour and weekly limits decides the status color */
    private getEffectivePercentage(group: StatusBarGroupItem): number {
        return group.weekly ? Math.min(group.percentage, group.weekly.percentage) : group.percentage;
    }

    private getStatusEmoji(
        percentage: number,
        warningThreshold: number,
        criticalThreshold: number
    ): string {
        if (percentage < criticalThreshold) {
            return '🔴';
        } else if (percentage < warningThreshold) {
            return '🟡';
        }
        return '🟢';
    }

    dispose(): void {
        this.item.dispose();
        this._disposables.forEach(d => d.dispose());
    }
}
