/**
 * AppViewModel: Unified application state management (MVVM architecture)
 */

import * as vscode from 'vscode';
import type { IQuotaService, ICacheService, IStorageService, IAutomationService, IContextService, ConversationContext } from '../model/services/interfaces';
import type { QuotaSnapshot, BrainTask, CacheInfo, CleanResult, CodeContext, FileItem, ModelQuotaInfo, UsageBucket } from '../model/types/entities';
import type { TfaConfig } from '../shared/utils/types';
import type { QuotaStrategyManager, QuotaPoolDefinition } from '../model/strategy';
import type { ConfigManager } from '../shared/config/config_manager';
import { formatBytes, formatTimeUntilReset } from '../shared/utils/format';
import { errorLog } from '../shared/utils/logger';
import { QUOTA_RESET_HOURS_FALLBACK } from '../shared/utils/constants';
import type {
    AppState,
    QuotaViewState,
    QuotaGroupState,
    QuotaWeeklyState,
    QuotaDisplayItem,
    CacheViewState,
    TreeViewState,
    StatusBarData,
    StatusBarGroupItem,
    SidebarData,
    UsageChartData,
    WeeklyUsageData,
    ContextViewData,
    TokenUsageViewState,
    UserViewState,
    ConnectionStatus,
    BackendKind,
} from './types';

const ACTIVE_GROUP_THRESHOLD = 0.1;

export class AppViewModel implements vscode.Disposable {
    private _state: AppState;
    private _lastSnapshot: QuotaSnapshot | null = null;
    private _disposables: vscode.Disposable[] = [];
    private _notificationCooldowns = new Map<string, number>();
    /** Last observed usage and checkpoint per conversation, for crossing and compression detection */
    private _contextSeen = new Map<string, { percent: number; checkpointIndex: number; compressedAt: number | null }>();
    private readonly NOTIFICATION_COOLDOWN = 30 * 60 * 1000; // 30 minutes
    /** Previous remaining % per group for request detection */
    private _prevGroupRemaining = new Map<string, number>();
    private _quotaRefreshVersion = 0;
    private _lastAutoCleanNotificationTime = 0;
    private _quotaUpdateQueue: Promise<void> = Promise.resolve();
    private _disposed = false;

    private _resetRefreshTimer: ReturnType<typeof setTimeout> | null = null;
    private _resetRefreshTargetMs = 0;

    // Abnormal drain detection state
    private _lastActivityTs = Date.now();
    private _lastPersistedActivityTs = 0;
    private _quotaRefreshHandler: (() => Promise<boolean>) | null = null;
    /** When the window last lost focus (null while focused) */
    private _idleSinceTs: number | null = null;
    /** Timestamp of the previous live quota sample */
    private _prevSampleTs = 0;
    private _idleDrainAccum = new Map<string, number>();
    private _offlineDrainChecked = new Set<string>();

    private readonly _onStateChange = new vscode.EventEmitter<AppState>();
    readonly onStateChange = this._onStateChange.event;

    private readonly _onQuotaChange = new vscode.EventEmitter<QuotaViewState>();
    readonly onQuotaChange = this._onQuotaChange.event;

    private readonly _onCacheChange = new vscode.EventEmitter<CacheViewState>();
    readonly onCacheChange = this._onCacheChange.event;

    private readonly _onTreeChange = new vscode.EventEmitter<TreeViewState>();
    readonly onTreeChange = this._onTreeChange.event;

    private _expandedTasks = new Set<string>();
    private _expandedContexts = new Set<string>();
    private _taskFilesCache = new Map<string, FileItem[]>();
    private _contextFilesCache = new Map<string, FileItem[]>();
    private _prevConfig: TfaConfig | null = null;

    /** Last seen value of tfa.system.autoAccept */
    private _autoAcceptSetting = false;
    private _autoAcceptToggle: Promise<void> = Promise.resolve();

    constructor(
        private readonly quotaService: IQuotaService,
        private readonly cacheService: ICacheService,
        private readonly storageService: IStorageService,
        private readonly configManager: ConfigManager,
        private readonly strategyManager: QuotaStrategyManager,
        private readonly automationService: IAutomationService,
        private readonly contextService: IContextService,
        private readonly backend: BackendKind = 'ide'
    ) {
        this._state = this.createEmptyState();

        // Sync initial state from config
        const initialAutoAccept = this.isAutoAcceptOn();
        const initialInterval = this.configManager.get('system.autoAcceptInterval', 800);

        this.automationService.updateInterval(initialInterval);
        this.automationService.setAcceptTerminalCommands(this.configManager.get('system.autoAcceptTerminal', false));

        if (initialAutoAccept) {
            this.automationService.start();
        }
        this._state.automation.enabled = initialAutoAccept;
        this._autoAcceptSetting = initialAutoAccept;
        this._state.automation.status = this.automationService.getStatus();
        this.automationService.onStatusChange(status => {
            if (this._disposed) return;
            this._state.automation.status = status;
            this._onStateChange.fire(this._state);
        });
        this._prevConfig = this.configManager.getConfig();
        this._idleSinceTs = vscode.window.state.focused ? null : Date.now();

        // Editor activity feeds idle-drain detection: quota dropping while the
        // user is verifiably away is worth a warning, normal usage is not.
        this._disposables.push(
            // Output channel appends (including this extension's own log) are not user activity
            vscode.workspace.onDidChangeTextDocument(e => {
                if (e.document.uri.scheme !== 'output') this.recordUserActivity();
            }),
            vscode.window.onDidChangeWindowState(e => {
                if (e.focused) {
                    this.recordUserActivity();
                    this._idleSinceTs = null;
                } else if (this._idleSinceTs === null) {
                    this._idleSinceTs = Date.now();
                }
            })
        );
    }

    private recordUserActivity(): void {
        const now = Date.now();
        this._lastActivityTs = now;
        // Activity restarts the idle window; it stays open only while unfocused
        this._idleSinceTs = vscode.window.state.focused ? null : now;
        this._idleDrainAccum.clear();
        if (now - this._lastPersistedActivityTs >= 30_000) {
            this._lastPersistedActivityTs = now;
            void this.storageService.setLastEditorActivityTime?.(now)?.catch(() => { /* ignore */ });
        }
    }

    private createEmptyState(): AppState {
        const pools = this.strategyManager.getQuotaPools();
        return {
            quota: {
                groups: pools.map(pool => ({
                    id: pool.id,
                    label: pool.label,
                    remaining: 0,
                    resetTime: 'N/A',
                    themeColor: pool.themeColor,
                    hasData: false
                })),
                activeGroupId: pools[0]?.id || 'gemini',
                chart: { buckets: [] },
                displayItems: pools.filter(pool => !pool.hideWhenEmpty).map(pool => ({
                    label: pool.label,
                    remaining: 0,
                    resetTime: 'N/A',
                    hasData: false,
                    themeColor: pool.themeColor
                }))
            },
            cache: {
                totalSize: 0,
                formattedTotal: '0 B',
                formattedBrain: '0 B',
                formattedConversations: '0 B'
            },
            tree: {
                tasks: { expanded: false, folders: [] },
                contexts: { expanded: false, folders: [] }
            },
            context: null,
            automation: {
                enabled: false,
                status: { running: false, commandCount: null, cdp: 'unknown', lastAction: null }
            },
            connectionStatus: 'detecting'
        };
    }

    setQuotaRefreshHandler(handler: () => Promise<boolean>): void {
        this._quotaRefreshHandler = handler;
    }

    /**
     * Fetch and apply quota.
     * @returns true when the server returned data (even if a newer refresh superseded it)
     */
    async refreshQuota(): Promise<boolean> {
        if (this._disposed) return false;
        const quotaRefreshVersion = ++this._quotaRefreshVersion;
        const quota = await this.quotaService.fetchQuota();
        if (!quota) return false;
        if (!this.isCurrentQuotaRefresh(quotaRefreshVersion)) return true;

        if (await this.enqueueQuotaUpdate(quota, quotaRefreshVersion)) {
            this._state.connectionStatus = 'connected';
            this._state.failureReason = null;
            this._onQuotaChange.fire(this._state.quota);
            this._onStateChange.fire(this._state);
        }
        return true;
    }

    private async enqueueQuotaUpdate(snapshot: QuotaSnapshot, refreshVersion: number): Promise<boolean> {
        const updateTask = this._quotaUpdateQueue.then(async () => {
            if (!this.isCurrentQuotaRefresh(refreshVersion)) return false;
            return this.updateQuotaState(snapshot, refreshVersion);
        });
        this._quotaUpdateQueue = updateTask.then(() => undefined, () => undefined);
        return updateTask;
    }

    private isCurrentQuotaRefresh(version: number): boolean {
        return !this._disposed && version === this._quotaRefreshVersion;
    }


    /**
     * Read the current conversation context. Notifies once when usage crosses
     * tfa.context.warningThreshold and when a compression is observed; the
     * first observation of a conversation only records it.
     */
    async refreshContext(): Promise<void> {
        if (this._disposed) return;
        const context = await this.contextService.fetchContext();
        if (this._disposed) return;
        if (context && context.maxTokens > 0) this.observeContext(context);
        const next = context && context.maxTokens > 0 ? context : null;
        if (JSON.stringify(next) === JSON.stringify(this._state.context)) return;
        this._state.context = next;
        this._onStateChange.fire(this._state);
    }

    private observeContext(context: ConversationContext): void {
        const percent = context.usedTokens / context.maxTokens * 100;
        const seen = this._contextSeen.get(context.cascadeId);
        const compressed = seen !== undefined && context.checkpointIndex > seen.checkpointIndex;
        const compressedAt = compressed ? Date.now() : (context.checkpointIndex < 0 ? null : seen?.compressedAt ?? null);
        this._contextSeen.set(context.cascadeId, { percent, checkpointIndex: context.checkpointIndex, compressedAt });

        for (const agent of context.agents ?? []) {
            if (!(agent.maxTokens > 0)) continue;
            const agentPercent = agent.usedTokens / agent.maxTokens * 100;
            const agentSeen = this._contextSeen.get(agent.cascadeId);
            const agentCompressed = agentSeen !== undefined && agent.checkpointIndex > agentSeen.checkpointIndex;
            const agentCompressedAt = agentCompressed ? Date.now() : (agent.checkpointIndex < 0 ? null : agentSeen?.compressedAt ?? null);
            this._contextSeen.set(agent.cascadeId, {
                percent: agentPercent,
                checkpointIndex: agent.checkpointIndex,
                compressedAt: agentCompressedAt
            });
        }

        if (!seen) return;

        if (compressed) {
            vscode.window.showInformationMessage(vscode.l10n.t(
                "The IDE compressed the conversation context to {0}% to stay within the limit. Earlier details of the conversation may be lost.",
                Math.round(percent)
            ));
            return;
        }
        const threshold = this.configManager.getConfig()["context.warningThreshold"];
        if (seen.percent < threshold && percent >= threshold) {
            vscode.window.showWarningMessage(vscode.l10n.t(
                "The conversation context is {0}% full. When it is full, the IDE compresses the conversation and earlier details may be lost. Consider starting a new conversation.",
                Math.round(percent)
            ));
        }
    }

    async refreshCache(): Promise<void> {
        const cache = await this.cacheService.getCacheInfo();
        if (cache) {
            await this.updateCacheState(cache);
            this._onCacheChange.fire(this._state.cache);
            this._onTreeChange.fire(this._state.tree);
            this._onStateChange.fire(this._state);
        }
    }

    /**
     * Interactive cache clean (tfa.cleanCache): computes a dry-run plan, asks for modal
     * confirmation, then deletes exactly the confirmed plan and reports the outcome.
     * @returns The clean result, or null if there was nothing to clean or the user cancelled
     */
    async cleanCache(): Promise<CleanResult | null> {
        const plan = await this.cacheService.getCleanPlan(this.getCleanKeepCount());
        if (plan.tasks.length === 0 && plan.orphanConversations.length === 0) {
            vscode.window.showInformationMessage(
                vscode.l10n.t("Nothing to clean. The {0} most recently active tasks are kept.", plan.keepCount)
            );
            return null;
        }

        const deleteLabel = vscode.l10n.t("Delete");
        const confirm = await vscode.window.showWarningMessage(
            vscode.l10n.t(
                "Permanently delete {0} tasks and {1} conversation files ({2})? The {3} most recently active tasks will be kept.",
                plan.tasks.length, plan.conversationFileCount, formatBytes(plan.totalBytes), plan.keepCount
            ),
            { modal: true },
            deleteLabel
        );
        if (confirm !== deleteLabel) return null;

        const result = await this.cacheService.executeCleanPlan(plan);
        this._taskFilesCache.clear();
        this._contextFilesCache.clear();
        await this.refreshCache();
        if (result.failedCount > 0) {
            vscode.window.showWarningMessage(vscode.l10n.t(
                "Cache cleaned: deleted {0} tasks and {1} conversation files, freed {2}. {3} items could not be deleted; see the log for details.",
                result.deletedCount, result.deletedConversationCount, formatBytes(result.freedBytes), result.failedCount
            ));
        } else {
            vscode.window.showInformationMessage(vscode.l10n.t(
                "Cache cleaned: deleted {0} tasks and {1} conversation files, freed {2}.",
                result.deletedCount, result.deletedConversationCount, formatBytes(result.freedBytes)
            ));
        }
        return result;
    }

    /**
     * Perform unattended auto-clean based on configuration (same selection as cleanCache, no prompt)
     */
    async performAutoClean(): Promise<CleanResult | null> {
        const config = this.configManager.getConfig();
        if (!config["cache.autoClean"]) return null;

        const result = await this.cacheService.cleanCache(this.getCleanKeepCount());
        this._taskFilesCache.clear();
        this._contextFilesCache.clear();
        await this.refreshCache();
        return result;
    }

    /**
     * Periodic cache check: rescans disk, enforces auto-clean or emits hourly threshold warning.
     */
    async checkCache(): Promise<void> {
        await this.refreshCache();
        const state = this._state;
        const currentConfig = this.configManager.getConfig();
        const cacheMB = state.cache.totalSize / (1024 * 1024);
        const thresholdMB = currentConfig['cache.warningSize'];

        if (cacheMB <= thresholdMB) {
            return;
        }

        if (currentConfig['cache.autoClean']) {
            const beforeSize = formatBytes(state.cache.totalSize);
            const result = await this.performAutoClean();
            if (result && (result.deletedCount > 0 || result.deletedConversationCount > 0)) {
                const now = Date.now();
                if (now - this._lastAutoCleanNotificationTime > 3600 * 1000) {
                    const afterSize = formatBytes(this._state.cache.totalSize);
                    const message = vscode.l10n.t("Auto-clean completed. Before: {0}, After: {1}.", beforeSize, afterSize);
                    const viewAction = vscode.l10n.t("View");

                    vscode.window.showInformationMessage(message, viewAction).then(selection => {
                        if (selection === viewAction) {
                            const brainDirPath = this.cacheService.getBrainDirPath?.();
                            if (brainDirPath) {
                                vscode.env.openExternal(vscode.Uri.file(brainDirPath)).then(undefined, err => {
                                    errorLog("Failed to open brain directory", err);
                                });
                            }
                        }
                    });
                    this._lastAutoCleanNotificationTime = now;
                }
            }
            return;
        }

        const lastWarned = this.storageService.getLastCacheWarningTime();
        const now = Date.now();
        if (!lastWarned || now - lastWarned > 3600 * 1000) {
            const viewAction = vscode.l10n.t("View");
            const settingsAction = vscode.l10n.t("Settings");
            vscode.window.showWarningMessage(
                vscode.l10n.t("Cache size ({0}) exceeds threshold.", state.cache.formattedTotal),
                viewAction,
                settingsAction
            ).then(selection => {
                if (selection === viewAction) {
                    const brainDirPath = this.cacheService.getBrainDirPath?.();
                    if (brainDirPath) {
                        vscode.env.openExternal(vscode.Uri.file(brainDirPath)).then(undefined, err => {
                            errorLog("Failed to open brain directory", err);
                        });
                    }
                } else if (selection === settingsAction) {
                    vscode.commands.executeCommand("tfa.openSettings");
                }
            });
            await this.storageService.setLastCacheWarningTime(now);
        }
    }

    /** Number of most recently active tasks a clean keeps */
    private getCleanKeepCount(): number {
        return this.configManager.getConfig()["cache.autoCleanKeepCount"] || 5;
    }

    async deleteTask(taskId: string): Promise<void> {
        const deleteLabel = vscode.l10n.t("Delete");
        const confirm = await vscode.window.showWarningMessage(
            vscode.l10n.t("Are you sure you want to delete task {0}?", taskId),
            { modal: true },
            deleteLabel
        );
        if (confirm === deleteLabel) {
            try {
                await this.cacheService.deleteTask(taskId);
            } finally {
                // The task folder may be gone although a conversation file could not be deleted
                this._expandedTasks.delete(taskId);
                this._taskFilesCache.delete(taskId); // Clear file cache
                await this.refreshCache();
            }
        }
    }

    async deleteContext(contextId: string): Promise<void> {
        const deleteLabel = vscode.l10n.t("Delete");
        const confirm = await vscode.window.showWarningMessage(
            vscode.l10n.t("Are you sure you want to delete context {0}?", contextId),
            { modal: true },
            deleteLabel
        );
        if (confirm === deleteLabel) {
            await this.cacheService.deleteContext(contextId);
            this._expandedContexts.delete(contextId);
            this._contextFilesCache.delete(contextId); // Clear file cache
            await this.refreshCache();
        }
    }

    isAllowedFilePath(filePath: string): boolean {
        return this.cacheService.isAllowedFilePath ? this.cacheService.isAllowedFilePath(filePath) : false;
    }

    async deleteFile(filePath: string): Promise<void> {
        const fileName = filePath.split(/[\\/]/).pop() || filePath;
        const deleteLabel = vscode.l10n.t("Delete");
        const confirm = await vscode.window.showWarningMessage(
            vscode.l10n.t("Are you sure you want to permanently delete {0}?", fileName),
            { modal: true },
            deleteLabel
        );
        if (confirm !== deleteLabel) return;

        await this.cacheService.deleteFile(filePath);
        // We don't know exactly which folder this file belongs to, so we clear all file caches
        // and force a refresh to ensure UI consistency.
        this._taskFilesCache.clear();
        this._contextFilesCache.clear();
        await this.refreshCache();
    }

    async toggleTaskExpansion(taskId: string): Promise<void> {
        if (this._expandedTasks.has(taskId)) {
            this._expandedTasks.delete(taskId);
            this._taskFilesCache.delete(taskId);
        } else {
            this._expandedTasks.add(taskId);
            const files = await this.cacheService.getTaskFiles(taskId);
            this._taskFilesCache.set(taskId, files);
        }
        await this.updateTaskFiles(taskId);
        this._onTreeChange.fire(this._state.tree);
    }

    async toggleContextExpansion(contextId: string): Promise<void> {
        if (this._expandedContexts.has(contextId)) {
            this._expandedContexts.delete(contextId);
            this._contextFilesCache.delete(contextId);
        } else {
            this._expandedContexts.add(contextId);
            const files = await this.cacheService.getContextFiles(contextId);
            this._contextFilesCache.set(contextId, files);
        }
        await this.updateContextFiles(contextId);
        this._onTreeChange.fire(this._state.tree);
    }

    private async updateTaskFiles(taskId: string): Promise<void> {
        const folder = this._state.tree.tasks.folders.find(f => f.id === taskId);
        if (folder) {
            folder.expanded = this._expandedTasks.has(taskId);
            if (folder.expanded) {
                const files = this._taskFilesCache.get(taskId) || [];
                folder.files = files.map(f => ({ name: f.name, path: f.path }));
            } else {
                folder.files = [];
            }
        }
    }

    private async updateContextFiles(contextId: string): Promise<void> {
        const folder = this._state.tree.contexts.folders.find(f => f.id === contextId);
        if (folder) {
            folder.expanded = this._expandedContexts.has(contextId);
            if (folder.expanded) {
                const files = this._contextFilesCache.get(contextId) || [];
                folder.files = files.map(f => ({ name: f.name, path: f.path }));
            } else {
                folder.files = [];
            }
        }
    }

    toggleTasksSection(): void {
        this._state.tree.tasks.expanded = !this._state.tree.tasks.expanded;
        this.persistTreeState().catch(e => errorLog("Failed to persist tree state", e));
        this._onTreeChange.fire(this._state.tree);
    }

    toggleContextsSection(): void {
        this._state.tree.contexts.expanded = !this._state.tree.contexts.expanded;
        this.persistTreeState().catch(e => errorLog("Failed to persist tree state", e));
        this._onTreeChange.fire(this._state.tree);
    }

    /** The Auto-Accept setting, which never applies outside Antigravity (agy CLI backend) */
    private isAutoAcceptOn(): boolean {
        return this.backend === 'ide' && this.configManager.get('system.autoAccept', false);
    }

    /**
     * Toggle the auto-accept automation
     */
    /** Toggles run one after another, so a second one sees the result of the first */
    toggleAutoAccept(): Promise<void> {
        const toggle = this._autoAcceptToggle.then(() => this.switchAutoAccept());
        this._autoAcceptToggle = toggle.catch(() => undefined);
        return toggle;
    }

    private async switchAutoAccept(): Promise<void> {
        // Auto-Accept acts on Antigravity commands and its Agent panel only
        if (this.backend === 'cli') return;
        const newValue = !this._state.automation.enabled;

        // Stop before the setting is written, start only once it is: when the write
        // fails, the automation is off either way
        try {
            if (!newValue) this.applyAutoAccept(false);
            await this.configManager.update('system.autoAccept', newValue);
            this._autoAcceptSetting = newValue;
            this.applyAutoAccept(newValue);
        } finally {
            this._onStateChange.fire(this._state);
        }
    }

    /** Start or stop the automation service and record it in the state */
    private applyAutoAccept(enabled: boolean): void {
        if (enabled === this._state.automation.enabled) return;
        if (enabled) this.automationService.start();
        else this.automationService.stop();
        this._state.automation.enabled = enabled;
    }

    private async persistTreeState(): Promise<void> {
        // Persist tree state for cache-first startup
        await this.storageService.setLastTreeState({
            brainTasks: this._state.tree.tasks.folders.map(f => {
                return {
                    id: f.id,
                    title: f.label,
                    size: String(f.sizeBytes ?? 0),
                    lastModified: f.lastModified ?? 0
                };
            }),
            codeContexts: this._state.tree.contexts.folders.map(f => {
                return {
                    id: f.id,
                    name: f.label,
                    size: String(f.sizeBytes ?? 0),
                    lastModified: f.lastModified
                };
            }),
            brainExpanded: this._state.tree.tasks.expanded,
            contextsExpanded: this._state.tree.contexts.expanded
        });
    }

    /**
     * Handle configuration changes immediately without waiting for network.
     * Automation settings (auto-accept, interval, terminal commands) are applied
     * synchronously before any await, so they take effect at once and are not
     * skipped when the quota or cache refresh below rejects.
     */
    async onConfigurationChanged(): Promise<void> {
        // Handle auto-accept config change
        const autoAccept = this.isAutoAcceptOn();
        const interval = this.configManager.get('system.autoAcceptInterval', 800);

        this.automationService.updateInterval(interval);
        this.automationService.setAcceptTerminalCommands(this.configManager.get('system.autoAcceptTerminal', false));

        // Only a change of the setting itself counts: after a failed write the switch differs from it
        const settingChanged = autoAccept !== this._autoAcceptSetting;
        this._autoAcceptSetting = autoAccept;
        if (settingChanged && autoAccept !== this._state.automation.enabled) {
            this.applyAutoAccept(autoAccept);
            this._onStateChange.fire(this._state);
        }

        const config = this.configManager.getConfig();
        const prevConfig = this._prevConfig;
        const cacheConfigChanged = !prevConfig || (Object.keys(config) as (keyof TfaConfig)[])
            .some(key => key.startsWith('cache.') && config[key] !== prevConfig[key]);

        // If we have cached data, re-render UI with new config (e.g. chart time range)
        if (this._lastSnapshot) {
            if (await this.rerenderQuota()) {
                this._onQuotaChange.fire(this._state.quota);
            }
        } else {
            // No data implies we might need to fetch
            await (this._quotaRefreshHandler ? this._quotaRefreshHandler() : this.refreshQuota());
        }

        // Rescan the cache only when a cache setting changed
        if (cacheConfigChanged) {
            await this.refreshCache();
        }
        this._prevConfig = config;
    }

    /**
     * Rebuild the quota view from the last snapshot with the current configuration.
     * Pure re-render: no connection status change, no storage writes, no drain or
     * notification checks. Serialized with live updates but never supersedes them.
     */
    private async rerenderQuota(): Promise<boolean> {
        const renderTask = this._quotaUpdateQueue.then(() => {
            const snapshot = this._lastSnapshot;
            if (this._disposed || !snapshot) return false;
            const groups = this.aggregateGroups(snapshot);
            const activeGroupId = this.detectActiveGroup(this._state.quota, groups);
            const activeGroup = groups.find(g => g.id === activeGroupId);
            this._state.quota = {
                groups,
                activeGroupId,
                chart: this.buildChartData(activeGroupId, activeGroup),
                displayItems: this.buildDisplayItems(groups)
            };
            return true;
        });
        this._quotaUpdateQueue = renderTask.then(() => undefined, () => undefined);
        return renderTask;
    }

    private async updateQuotaState(snapshot: QuotaSnapshot, refreshVersion: number): Promise<boolean> {
        this._lastSnapshot = snapshot;
        const prevState = this._state.quota;
        const newGroups = this.aggregateGroups(snapshot);
        const pools = this.strategyManager.getQuotaPools();
        const observedRemaining = new Map<string, number>();
        // Without the summary, a pool with a 5-hour bucket has only model rows, which may
        // carry the weekly value: show them, but keep them out of history and drain/reset checks
        const unobserved = new Set<string>();
        for (const group of newGroups) {
            if (group.fiveHourDisabled) continue;
            const pool = pools.find(p => p.id === group.id);
            if (snapshot.summaryFailed && pool?.fiveHourBucketId) {
                unobserved.add(group.id);
                continue;
            }
            const fiveHour = pool ? this.getFiveHourForPool(snapshot, pool) : undefined;
            if (fiveHour && !fiveHour.disabled) {
                observedRemaining.set(group.id, fiveHour.rawRemaining);
            } else {
                const model = this.getMinModelForPool(snapshot, group.id);
                if (model) observedRemaining.set(group.id, model.remainingPercentage);
            }
        }
        const activeGroupId = this.detectActiveGroup(prevState, newGroups);
        const activeGroup = newGroups.find(g => g.id === activeGroupId);

        // === Quota reset detection: compare with previous remaining to reset consumption rate ===
        const RESET_THRESHOLD_PP = 0.1;
        const resetGroups: string[] = [];
        for (const group of newGroups) {
            if (!group.hasData || group.fiveHourDisabled || unobserved.has(group.id)) continue;
            const currentObserved = observedRemaining.get(group.id) ?? group.remaining;
            const prev = this._prevGroupRemaining.get(group.id);
            if (prev !== undefined) {
                if (currentObserved > prev + RESET_THRESHOLD_PP) {
                    // Quota increased -> reset detected. Mark the point instead of
                    // deleting history: rate windows restart at the marker while the
                    // usage timeline keeps its pre-reset consumption bars.
                    resetGroups.push(group.id);
                    this._idleDrainAccum.delete(group.id);
                    this.maybeNotifyQuotaReset(group, prev, currentObserved);
                } else {
                    this.trackIdleDrain(group, prev, currentObserved);
                }
            } else {
                // First live value this session: compare with the last one of the previous session
                const last = this.getLastRecordedPoint(group.id);
                if (last && currentObserved > last.value + RESET_THRESHOLD_PP) resetGroups.push(group.id);
                this.checkOfflineDrain(group, currentObserved, last);
            }
            this._prevGroupRemaining.set(group.id, currentObserved);
        }
        this._prevSampleTs = Date.now();

        this.scheduleResetRefresh(newGroups);

        const quotaRecord: Record<string, number> = {};
        for (const group of newGroups) {
            if (group.hasData && !group.fiveHourDisabled && !unobserved.has(group.id)) {
                quotaRecord[group.id] = observedRemaining.get(group.id) ?? group.remaining;
            }
        }
        await this.storageService.recordQuotaPoint(quotaRecord, resetGroups);
        if (!this.isCurrentQuotaRefresh(refreshVersion)) return false;

        const chart = this.buildChartData(activeGroupId, activeGroup);

        const displayItems = this.buildDisplayItems(newGroups);

        this._state.quota = {
            groups: newGroups,
            activeGroupId,
            chart,
            displayItems
        };

        // Update user info if available; clear stale data when absent
        if (snapshot.userInfo) {
            this._state.user = {
                email: snapshot.userInfo.email,
                tier: snapshot.userInfo.tier
            };
        } else {
            this._state.user = undefined;
        }

        // Update token usage if available; clear stale data when absent
        if (snapshot.tokenUsage) {
            const tu = snapshot.tokenUsage;
            this._state.tokenUsage = {
                promptCredits: tu.promptCredits ? {
                    available: tu.promptCredits.available,
                    monthly: tu.promptCredits.monthly,
                    remainingPercentage: tu.promptCredits.remainingPercentage
                } : undefined,
                flowCredits: tu.flowCredits ? {
                    available: tu.flowCredits.available,
                    monthly: tu.flowCredits.monthly,
                    remainingPercentage: tu.flowCredits.remainingPercentage
                } : undefined,
                userCredits: tu.userCredits?.map(({ creditType, creditAmount }) => ({
                    creditType,
                    creditAmount
                })),
                formatted: {
                    promptAvailable: this.formatCredits(tu.promptCredits?.available),
                    promptMonthly: this.formatCredits(tu.promptCredits?.monthly),
                    flowAvailable: this.formatCredits(tu.flowCredits?.available),
                    flowMonthly: this.formatCredits(tu.flowCredits?.monthly)
                },
            };
        } else {
            this._state.tokenUsage = undefined;
        }

        await this.storageService.setLastViewState(this._state.quota);
        if (!this.isCurrentQuotaRefresh(refreshVersion)) return false;
        await this.storageService.setLastSnapshot(snapshot);
        if (!this.isCurrentQuotaRefresh(refreshVersion)) return false;

        // Cache or clear user info and token usage for instant startup
        await this.storageService.setLastUserInfo(this._state.user ?? null);
        if (!this.isCurrentQuotaRefresh(refreshVersion)) return false;
        await this.storageService.setLastTokenUsage(this._state.tokenUsage ?? null);
        if (!this.isCurrentQuotaRefresh(refreshVersion)) return false;

        // Trigger notifications for all groups (including inactive pools and their weekly limits)
        for (const group of newGroups) {
            // The value of an unobserved pool may be the weekly one, so it triggers no 5-hour warning
            if (!unobserved.has(group.id)) this.checkQuotaNotifications(group);
        }
        return true;
    }

    /**
     * Notify when a group's quota rebounds enough to be a real reset.
     * Uses its own high threshold, separate from the 0.1pp rate-clearing
     * threshold above, so server-side fraction jitter never produces a toast.
     */
    private maybeNotifyQuotaReset(group: QuotaGroupState, prevRemaining: number, currentRemaining: number): void {
        const RESET_NOTIFY_THRESHOLD_PP = 5;
        if (currentRemaining - prevRemaining < RESET_NOTIFY_THRESHOLD_PP) return;

        const config = this.configManager.getConfig();
        if (!config["system.notifyOnQuotaReset"]) return;

        const cooldownKey = `reset:${group.id}`;
        const now = Date.now();
        const lastNotify = this._notificationCooldowns.get(cooldownKey) || 0;
        if (now - lastNotify < this.NOTIFICATION_COOLDOWN) return;

        vscode.window.showInformationMessage(
            vscode.l10n.t("Quota reset: {0} is back to {1}%.", group.label, Math.round(currentRemaining))
        );
        this._notificationCooldowns.set(cooldownKey, now);
    }

    /** Newest history value of a group; before recordQuotaPoint() it belongs to the previous cycle or session */
    private getLastRecordedPoint(groupId: string): { value: number; timestamp: number } | undefined {
        const history = this.storageService.getRecentHistory(7 * 24 * 60);
        for (let i = history.length - 1; i >= 0; i--) {
            const value = history[i].usage[groupId];
            if (value !== undefined) return { value, timestamp: history[i].timestamp };
        }
        return undefined;
    }

    /**
     * Warn when the first live value of a session sits far below the last value
     * persisted by the previous session — quota drained while the IDE was closed.
     * Skipped when a reset fell inside the offline window: the old value is then
     * not a valid baseline for the comparison.
     */
    private checkOfflineDrain(
        group: QuotaGroupState,
        currentRemaining: number,
        last: { value: number; timestamp: number } | undefined
    ): void {
        if (this._offlineDrainChecked.has(group.id)) return;
        this._offlineDrainChecked.add(group.id);

        if (!last) return;
        const lastTimestamp = last.timestamp;

        const drop = last.value - currentRemaining;
        if (drop < AppViewModel.ABNORMAL_DRAIN_THRESHOLD_PP) return;

        const stored = this.storageService.getLastSnapshot<QuotaSnapshot>();
        // The history holds the 5-hour bucket when the pool has one, so its reset decides;
        // the model row may carry the weekly reset instead.
        const pool = this.strategyManager.getQuotaPools().find(p => p.id === group.id);
        const fiveHour = stored && pool ? this.getFiveHourForPool(stored, pool) : undefined;
        if (fiveHour) {
            const resetMs = fiveHour.disabled
                ? this.getWeeklyForPool(stored!, pool!)?.resetDate
                : fiveHour.resetDate;
            if (resetMs !== undefined && resetMs > lastTimestamp && resetMs <= Date.now()) return;
        } else if (stored?.models) {
            const model = this.getMinModelForPool(stored, group.id);
            if (model && !model.resetTimeIsFallback) {
                const resetMs = this.getResetTimestamp(model);
                if (resetMs !== undefined && resetMs > lastTimestamp && resetMs <= Date.now()) return;
            }
        }

        this.notifyAbnormalDrain(group, drop, currentRemaining, 'offline');
    }

    /**
     * Accumulate quota drops that happen while the user is verifiably idle
     * (window unfocused / no edits for a sustained period) and warn once the
     * accumulated drain crosses the threshold. Any activity clears the tally.
     */
    private trackIdleDrain(group: QuotaGroupState, prevRemaining: number, currentRemaining: number): void {
        const IDLE_MS = 10 * 60 * 1000;
        const drop = prevRemaining - currentRemaining;
        if (drop <= 0) return;
        // Count the drop only when the whole interval since the previous sample was idle
        const now = Date.now();
        const idleSince = this._idleSinceTs;
        const effectiveLastActivity = Math.max(
            this._lastActivityTs,
            this.storageService.getLastEditorActivityTime?.() ?? 0
        );
        const idle = !vscode.window.state.focused
            && idleSince !== null
            && now - idleSince >= IDLE_MS
            && now - effectiveLastActivity >= IDLE_MS
            && this._prevSampleTs >= idleSince;
        if (!idle) {
            this._idleDrainAccum.delete(group.id);
            return;
        }

        const accumulated = (this._idleDrainAccum.get(group.id) || 0) + drop;
        if (accumulated >= AppViewModel.ABNORMAL_DRAIN_THRESHOLD_PP) {
            this._idleDrainAccum.delete(group.id);
            this.notifyAbnormalDrain(group, accumulated, currentRemaining, 'idle');
        } else {
            this._idleDrainAccum.set(group.id, accumulated);
        }
    }

    private static readonly ABNORMAL_DRAIN_THRESHOLD_PP = 5;

    private notifyAbnormalDrain(
        group: QuotaGroupState,
        drop: number,
        currentRemaining: number,
        kind: 'offline' | 'idle'
    ): void {
        const config = this.configManager.getConfig();
        if (!config["system.notifyOnAbnormalDrain"]) return;

        const cooldownKey = `drain:${group.id}`;
        const now = Date.now();
        const lastNotify = this._notificationCooldowns.get(cooldownKey) || 0;
        if (now - lastNotify < this.NOTIFICATION_COOLDOWN) return;

        const message = kind === 'offline'
            ? vscode.l10n.t(
                "Abnormal quota drain: {0} dropped {1}pp while the IDE was closed (now {2}%).",
                group.label, Math.round(drop), Math.round(currentRemaining)
            )
            : vscode.l10n.t(
                "Abnormal quota drain: {0} dropped {1}pp with no editor activity (now {2}%).",
                group.label, Math.round(drop), Math.round(currentRemaining)
            );
        vscode.window.showWarningMessage(message);
        this._notificationCooldowns.set(cooldownKey, now);
    }

    /**
     * Schedule one refresh right after the earliest upcoming quota reset, so the
     * panel reflects a reset within seconds instead of waiting a polling cycle.
     * The next updateQuotaState reschedules against fresh server data, so a
     * server-side late reset simply pushes the timer forward — no retry loop.
     */
    private scheduleResetRefresh(groups: QuotaGroupState[]): void {
        const RESET_REFRESH_BUFFER_MS = 45_000;
        const now = Date.now();

        let earliest: number | null = null;
        for (const group of groups) {
            if (!group.hasData || group.resetDate === undefined) continue;
            if (group.resetDate <= now) continue;
            if (earliest === null || group.resetDate < earliest) earliest = group.resetDate;
        }
        if (earliest === null) {
            if (this._resetRefreshTimer) {
                clearTimeout(this._resetRefreshTimer);
                this._resetRefreshTimer = null;
                this._resetRefreshTargetMs = 0;
            }
            return;
        }

        const target = earliest + RESET_REFRESH_BUFFER_MS;
        // Keep an already-armed timer aimed at the same reset
        if (this._resetRefreshTimer && Math.abs(target - this._resetRefreshTargetMs) < 1000) return;

        if (this._resetRefreshTimer) clearTimeout(this._resetRefreshTimer);
        this._resetRefreshTargetMs = target;
        this.armResetRefreshTimer();
    }

    /**
     * Arm the reset refresh timer for _resetRefreshTargetMs. setTimeout fires after
     * 1ms for delays above 2^31-1 ms (~24.8 days), so longer waits are split up.
     */
    private armResetRefreshTimer(): void {
        const MAX_TIMEOUT_MS = 2_147_483_647;
        const delay = Math.min(Math.max(this._resetRefreshTargetMs - Date.now(), 0), MAX_TIMEOUT_MS);
        this._resetRefreshTimer = setTimeout(() => {
            this._resetRefreshTimer = null;
            if (this._disposed) return;
            if (this._resetRefreshTargetMs - Date.now() > 1000) {
                this.armResetRefreshTimer();
                return;
            }
            (this._quotaRefreshHandler ? this._quotaRefreshHandler() : this.refreshQuota())
                .catch(e => errorLog("Quota refresh after reset failed", e));
        }, delay);
        // Never keep the process alive just for this convenience refresh
        this._resetRefreshTimer.unref?.();
    }

    /**
     * Check if notifications should be shown for a quota group
     */
    private checkQuotaNotifications(group?: QuotaGroupState): void {
        if (!group) return;
        if (group.hasData && !group.fiveHourDisabled) this.notifyLowQuota(group, group.id, group.remaining, false);
        if (group.weekly) this.notifyLowQuota(group, `${group.id}:weekly`, group.weekly.remaining, true);
    }

    /** Warn once per cooldown when a pool's 5-hour or weekly remaining falls below a threshold */
    private notifyLowQuota(group: QuotaGroupState, cooldownKey: string, remaining: number, weekly: boolean): void {
        const config = this.configManager.getConfig();
        const warningThreshold = config["status.warningThreshold"] ?? 40;
        const criticalThreshold = config["status.criticalThreshold"] ?? 20;

        const now = Date.now();
        const lastNotify = this._notificationCooldowns.get(cooldownKey) || 0;

        if (now - lastNotify < this.NOTIFICATION_COOLDOWN) {
            return;
        }

        let message: string | undefined;
        let severity: 'warning' | 'critical' | undefined;

        if (remaining < criticalThreshold) {
            message = weekly
                ? vscode.l10n.t(
                    "CRITICAL Weekly Quota: {0} weekly limit is below {1}% ({2}% remaining). Use with caution!",
                    group.label, criticalThreshold, Math.round(remaining)
                )
                : vscode.l10n.t(
                    "CRITICAL Quota: {0} quota is below {1}% ({2}% remaining). Use with caution!",
                    group.label, criticalThreshold, Math.round(remaining)
                );
            severity = 'critical';
        } else if (remaining < warningThreshold) {
            message = weekly
                ? vscode.l10n.t(
                    "Low Weekly Quota Warning: {0} weekly limit is below {1}% ({2}% remaining).",
                    group.label, warningThreshold, Math.round(remaining)
                )
                : vscode.l10n.t(
                    "Low Quota Warning: {0} quota is below {1}% ({2}% remaining).",
                    group.label, warningThreshold, Math.round(remaining)
                );
            severity = 'warning';
        }

        if (message) {
            if (severity === 'critical') {
                vscode.window.showWarningMessage(message);
            } else {
                vscode.window.showInformationMessage(message);
            }
            this._notificationCooldowns.set(cooldownKey, now);
        }
    }

    /**
     * Format credits number for display
     */
    private formatCredits(value?: number): string {
        if (value === undefined || value === null) return 'N/A';
        if (value >= 1000000) return `${(value / 1000000).toFixed(1)}M`;
        if (value >= 1000) return `${(value / 1000).toFixed(1)}K`;
        return value.toString();
    }

    /** Resolve all model rows that consume from one configured backend quota pool. */
    private getModelsForPoolFromSnapshot(snapshot: QuotaSnapshot, poolId: string): ModelQuotaInfo[] {
        const models = snapshot.models || [];
        return models.filter(model => {
            const group = this.strategyManager.getGroupForModel(model.modelId, model.label);
            return group.quotaPoolId === poolId;
        });
    }

    /**
     * Lowest-remaining model row of a pool — the row that defines the pool's
     * displayed quota and reset time everywhere (groups, status bar, prediction).
     */
    private getMinModelForPool(snapshot: QuotaSnapshot, poolId: string): ModelQuotaInfo | null {
        const poolModels = this.getModelsForPoolFromSnapshot(snapshot, poolId);
        if (poolModels.length === 0) return null;
        return poolModels.reduce((min, m) =>
            m.remainingPercentage < min.remainingPercentage ? m : min
        );
    }

    private getResetTimestamp(model: ModelQuotaInfo): number | undefined {
        if (model.resetTimeIsFallback) return undefined;
        const timestamp = model.resetTime instanceof Date
            ? model.resetTime.getTime()
            : new Date(model.resetTime as unknown as string).getTime();
        return Number.isFinite(timestamp) ? timestamp : undefined;
    }

    /** Official 5-hour limit of a pool; reset times are recomputed so a cached snapshot is not stale */
    private getFiveHourForPool(snapshot: QuotaSnapshot, pool: QuotaPoolDefinition): { remaining: number; rawRemaining: number; resetTime: string; resetDate?: number; disabled?: boolean } | undefined {
        if (!pool.fiveHourBucketId) return undefined;
        const limit = snapshot.fiveHourLimits?.find(l => l.bucketId === pool.fiveHourBucketId);
        if (!limit) return undefined;

        const disabledFlag = limit.disabled ? { disabled: true } : {};
        const timestamp = limit.resetTime === undefined ? NaN : new Date(limit.resetTime).getTime();
        if (!Number.isFinite(timestamp)) {
            return {
                remaining: limit.remainingPercentage,
                rawRemaining: limit.remainingPercentage,
                resetTime: 'N/A',
                ...disabledFlag
            };
        }
        const resetTime = formatTimeUntilReset(timestamp - Date.now());
        return {
            remaining: resetTime === 'Ready' ? 100 : limit.remainingPercentage,
            rawRemaining: limit.remainingPercentage,
            resetTime,
            resetDate: timestamp,
            ...disabledFlag
        };
    }

    /** Official weekly limit of a pool; reset times are recomputed so a cached snapshot is not stale */
    private getWeeklyForPool(snapshot: QuotaSnapshot, pool: QuotaPoolDefinition): QuotaWeeklyState | undefined {
        if (!pool.weeklyBucketId) return undefined;
        const limit = snapshot.weeklyLimits?.find(l => l.bucketId === pool.weeklyBucketId);
        if (!limit) return undefined;

        // A cached snapshot comes back from JSON with the date as a string
        const timestamp = limit.resetTime === undefined ? NaN : new Date(limit.resetTime).getTime();
        if (!Number.isFinite(timestamp)) {
            return { remaining: limit.remainingPercentage, resetTime: 'N/A' };
        }
        const resetTime = formatTimeUntilReset(timestamp - Date.now());
        return {
            // Same "Ready" rule as the 5-hour quota: the server may lag behind a passed reset
            remaining: resetTime === 'Ready' ? 100 : limit.remainingPercentage,
            resetTime,
            resetDate: timestamp
        };
    }

    private aggregateGroups(snapshot: QuotaSnapshot): QuotaGroupState[] {
        const pools = this.strategyManager.getQuotaPools();

        return pools.map(pool => {
            const fiveHour = this.getFiveHourForPool(snapshot, pool);
            const minModel = this.getMinModelForPool(snapshot, pool.id);
            const weekly = this.getWeeklyForPool(snapshot, pool);

            if (fiveHour?.disabled && weekly) {
                return {
                    id: pool.id,
                    label: pool.label,
                    remaining: weekly.remaining,
                    resetTime: weekly.resetTime,
                    resetDate: weekly.resetDate,
                    themeColor: pool.themeColor,
                    hasData: true,
                    fiveHourDisabled: true,
                    weekly
                };
            }

            if (fiveHour && !fiveHour.disabled) {
                return {
                    id: pool.id,
                    label: pool.label,
                    remaining: fiveHour.remaining,
                    resetTime: fiveHour.resetTime,
                    resetDate: fiveHour.resetDate,
                    themeColor: pool.themeColor,
                    hasData: true,
                    weekly
                };
            }

            if (!minModel) {
                return {
                    id: pool.id,
                    label: pool.label,
                    remaining: 0,
                    resetTime: 'N/A',
                    themeColor: pool.themeColor,
                    hasData: false,
                    weekly
                };
            }

            const resetDate = this.getResetTimestamp(minModel);
            const resetTime = resetDate !== undefined
                ? formatTimeUntilReset(resetDate - Date.now())
                : minModel.timeUntilReset;

            // UI Sync: If it's "Ready", force show 100% even if server hasn't updated the fraction yet
            const isReady = resetTime === 'Ready';
            const remaining = isReady ? 100 : minModel.remainingPercentage;

            return {
                id: pool.id,
                label: pool.label,
                remaining,
                resetTime,
                resetDate,
                themeColor: pool.themeColor,
                hasData: true,
                weekly
            };
        });
    }

    /**
     * Hours until the next quota reset for the active group, from API `resetTime` on the
     * lowest-remaining model (same rule as aggregateGroups for every configured pool).
     * Used for prediction instead of a fixed window.
     */
    private getHoursUntilResetForGroup(groupId: string): number | null {
        if (!this._lastSnapshot) return null;
        const pool = this.strategyManager.getQuotaPools().find(p => p.id === groupId);
        if (pool) {
            const fiveHour = this.getFiveHourForPool(this._lastSnapshot, pool);
            if (fiveHour?.disabled) {
                const weekly = this.getWeeklyForPool(this._lastSnapshot, pool);
                if (weekly?.resetDate !== undefined) {
                    const ms = weekly.resetDate - Date.now();
                    if (!isNaN(ms) && ms > 0) return ms / 3_600_000;
                }
                return null;
            }
            if (fiveHour) {
                if (fiveHour.resetDate !== undefined) {
                    const ms = fiveHour.resetDate - Date.now();
                    if (!isNaN(ms) && ms > 0) return ms / 3_600_000;
                }
                return null;
            }
        }
        if (!this._lastSnapshot.models?.length) return null;
        const minModel = this.getMinModelForPool(this._lastSnapshot, groupId);
        if (!minModel) return null;
        const resetTimestamp = this.getResetTimestamp(minModel);
        if (resetTimestamp === undefined) return null;
        const ms = resetTimestamp - Date.now();
        if (isNaN(ms) || ms <= 0) return null;
        return ms / 3_600_000;
    }

    private detectActiveGroup(prevState: QuotaViewState, newGroups: QuotaGroupState[]): string {
        let maxDrop = 0;
        let activeId = prevState.activeGroupId;
        for (const group of newGroups) {
            if (!group.hasData) continue;
            const prev = prevState.groups.find(g => g.id === group.id);
            if (prev && prev.hasData) {
                const drop = prev.remaining - group.remaining;
                if (drop > maxDrop && drop > ACTIVE_GROUP_THRESHOLD) {
                    maxDrop = drop;
                    activeId = group.id;
                }
            }
        }
        return activeId;
    }

    private buildChartData(activeGroupId: string, activeGroup: QuotaGroupState | undefined): UsageChartData {
        const config = this.configManager.getConfig();
        const displayMinutes = config["dashboard.historyRange"];
        const pollingMinutes = config["dashboard.refreshRate"] / 60;
        // The language server may report quota changes less frequently than we poll it.
        // Keep the sidebar chart readable and avoid implying per-poll precision.
        const maxChartBuckets = 24;
        const bucketMinutes = Math.max(pollingMinutes, Math.ceil(displayMinutes / maxChartBuckets));

        const maxSampleGapMs = Math.max(10 * 60_000, config["dashboard.refreshRate"] * 3_000);
        const rawBuckets = this.storageService.calculateUsageBuckets(
            displayMinutes,
            bucketMinutes,
            maxSampleGapMs
        );

        const groupColors: Record<string, string> = {};
        const groupLabels: Record<string, string> = {};
        this.strategyManager.getQuotaPools().forEach(pool => {
            groupColors[pool.id] = pool.themeColor;
            groupLabels[pool.id] = pool.label;
        });
        const currentPoolIds = new Set(Object.keys(groupColors));

        // Older releases recorded model groups independently. Collapse aliases into their
        // configured pool and keep the largest mirrored delta so one shared drop is counted once.
        const filteredBuckets = rawBuckets.map(bucket => {
            const usageByPool = new Map<string, number>();
            for (const item of bucket.items) {
                const poolId = this.strategyManager.getPoolIdForHistoryKey(item.groupId);
                if (!currentPoolIds.has(poolId)) continue;
                usageByPool.set(poolId, Math.max(usageByPool.get(poolId) || 0, item.usage));
            }
            return {
                ...bucket,
                items: Array.from(usageByPool, ([groupId, usage]) => ({
                    groupId,
                    usage,
                    color: groupColors[groupId] || '#888'
                }))
            };
        });

        const prediction = this.calculatePrediction(filteredBuckets, activeGroupId, activeGroup?.hasData ? activeGroup.remaining : undefined, config, bucketMinutes, maxSampleGapMs);

        return {
            buckets: filteredBuckets.map(({ endTime, items }) => ({ endTime, items })),
            groupLabels,
            displayMinutes,
            interval: Math.round(bucketMinutes * 60),
            prediction
        };
    }

    /** Human-readable runway for the usage chart when burn rate would exhaust quota before reset. */
    private formatRunwayDuration(hours: number): string {
        if (hours < 1) {
            const mins = Math.max(1, Math.round(hours * 60));
            return mins < 60 ? `~${mins}m` : '~1h';
        }
        const roundedHours = Math.round(hours);
        if (roundedHours < 24) {
            return `~${roundedHours}h`;
        }
        const roundedDays = Math.round(hours / 24);
        if (roundedDays < 7) {
            return `~${roundedDays}d`;
        }
        const weeks = Math.floor(roundedDays / 7);
        const remDays = roundedDays % 7;
        if (remDays === 0) {
            return `~${weeks}w`;
        }
        return `~${weeks}w ${remDays}d`;
    }

    private calculatePrediction(
        buckets: UsageBucket[],
        activeGroupId: string,
        currentRemaining: number | undefined,
        config: TfaConfig,
        bucketMinutes: number,
        maxSampleGapMs: number
    ): UsageChartData['prediction'] {
        // Rate restarts at the latest reset: skip buckets that ended before it,
        // and count only post-reset deltas inside a bucket straddling latestReset.
        const latestReset = this.storageService.getLatestResetTime(activeGroupId);
        const historyDisplayMinutes = config["dashboard.historyRange"];
        let totalUsage = 0;
        for (let i = 0; i < buckets.length; i++) {
            const bucket = buckets[i];
            const isLastBucket = i === buckets.length - 1;
            if (latestReset !== null && bucket.endTime <= latestReset) continue;
            if (latestReset !== null && bucket.startTime < latestReset && bucket.endTime > latestReset) {
                const baselineMinutes = Math.max(bucketMinutes, Math.ceil(maxSampleGapMs / 60_000));
                const postResetPoints = this.storageService
                    .getRecentHistory(historyDisplayMinutes + baselineMinutes)
                    .filter(p => p.timestamp >= latestReset
                        && (isLastBucket ? p.timestamp <= bucket.endTime : p.timestamp < bucket.endTime));
                for (let j = 1; j < postResetPoints.length; j++) {
                    const prev = postResetPoints[j - 1];
                    const curr = postResetPoints[j];
                    if (curr.timestamp - prev.timestamp > maxSampleGapMs) continue;
                    let stepUsed = 0;
                    let resetTriggered = false;
                    for (const key of Object.keys(curr.usage)) {
                        if (this.strategyManager.getPoolIdForHistoryKey(key) !== activeGroupId) continue;
                        if (curr.resets?.includes(key)) {
                            resetTriggered = true;
                            break;
                        }
                        const startVal = prev.usage[key];
                        const endVal = curr.usage[key];
                        if (startVal !== undefined && endVal !== undefined) {
                            stepUsed = Math.max(stepUsed, startVal - endVal);
                        }
                    }
                    if (!resetTriggered) totalUsage += stepUsed;
                }
                continue;
            }
            for (const item of bucket.items) {
                if (item.groupId === activeGroupId) totalUsage += item.usage;
            }
        }
        // Divide by the time the counted buckets cover: the history window, cut at the latest reset
        const now = Date.now();
        const windowStart = now - historyDisplayMinutes * 60_000;
        const rateStart = latestReset !== null ? Math.max(windowStart, latestReset) : windowStart;
        const elapsedHours = Math.max(now - rateStart, bucketMinutes * 60_000) / 3_600_000;
        const usageRate = elapsedHours > 0 ? totalUsage / elapsedHours : 0;
        let runway = 'Stable';
        if (currentRemaining !== undefined && currentRemaining <= 0) {
            runway = '~0m';
        } else if (usageRate > 0 && currentRemaining !== undefined) {
            const hoursUntilReset =
                this.getHoursUntilResetForGroup(activeGroupId) ?? QUOTA_RESET_HOURS_FALLBACK;
            const estimatedUsageBeforeReset = usageRate * hoursUntilReset;
            if (estimatedUsageBeforeReset >= currentRemaining) {
                const hoursUntilEmpty = currentRemaining / usageRate;
                runway = this.formatRunwayDuration(hoursUntilEmpty);
            }
        }
        return {
            usageRate,
            runway
        };
    }

    private buildDisplayItems(groups: QuotaGroupState[]): QuotaDisplayItem[] {
        const config = this.configManager.getConfig();

        // Cache group order for sorting
        const strategyGroups = this.strategyManager.getGroups();
        const groupOrder = new Map(strategyGroups.map((g, i) => [g.id, i]));

        if (config["dashboard.viewMode"] === 'models' && this._lastSnapshot) {
            const models = this._lastSnapshot.models || [];
            const hiddenGroupId = config["dashboard.includeSecondaryModels"] ? null : 'gpt';
            const filteredModels = hiddenGroupId ? models.filter(m => this.strategyManager.getGroupForModel(m.modelId, m.label).id !== hiddenGroupId) : models;

            // Sort models based on group order defined in strategy
            const sortedModels = [...filteredModels].sort((a, b) => {
                const groupA = this.strategyManager.getGroupForModel(a.modelId, a.label);
                const groupB = this.strategyManager.getGroupForModel(b.modelId, b.label);
                const orderA = groupOrder.get(groupA.id) ?? 999;
                const orderB = groupOrder.get(groupB.id) ?? 999;
                return orderA - orderB;
            });

            const exhaustedWeeklyByPool = new Map<string, QuotaWeeklyState>();
            for (const pool of this.strategyManager.getQuotaPools()) {
                const fiveHour = this.getFiveHourForPool(this._lastSnapshot, pool);
                if (fiveHour?.disabled) {
                    const weekly = this.getWeeklyForPool(this._lastSnapshot, pool);
                    if (weekly && weekly.remaining <= 0) {
                        exhaustedWeeklyByPool.set(pool.id, weekly);
                    }
                }
            }

            return sortedModels.map(m => {
                const group = this.strategyManager.getGroupForModel(m.modelId, m.label);
                const exhaustedWeekly = exhaustedWeeklyByPool.get(group.quotaPoolId);

                if (exhaustedWeekly) {
                    return {
                        label: this.strategyManager.getModelDisplayName(m.modelId, m.label) || m.label || m.modelId,
                        remaining: 0,
                        resetTime: exhaustedWeekly.resetTime,
                        resetDate: exhaustedWeekly.resetDate,
                        hasData: true,
                        themeColor: group.themeColor
                    };
                }

                // UI Sync: Force 100% if "Ready"
                const remaining = m.timeUntilReset === 'Ready' ? 100 : m.remainingPercentage;

                return {
                    label: this.strategyManager.getModelDisplayName(m.modelId, m.label) || m.label || m.modelId,
                    remaining,
                    resetTime: m.timeUntilReset,
                    resetDate: this.getResetTimestamp(m),
                    hasData: true,
                    themeColor: group.themeColor
                };
            });
        }
        const hiddenWhenEmpty = new Set(
            this.strategyManager.getQuotaPools().filter(pool => pool.hideWhenEmpty).map(pool => pool.id)
        );
        const swapToWeekly = config["dashboard.primaryQuotaWindow"] === 'weekly';
        return groups.filter(g => g.hasData || g.weekly || !hiddenWhenEmpty.has(g.id)).map(g => {
            if (swapToWeekly && g.weekly) {
                const secondaryFiveHour: QuotaWeeklyState | undefined = !g.hasData || g.fiveHourDisabled
                    ? undefined
                    : {
                        remaining: g.remaining,
                        resetTime: g.resetTime,
                        resetDate: g.resetDate,
                        kind: '5h'
                    };
                return {
                    label: g.label,
                    remaining: g.weekly.remaining,
                    resetTime: g.weekly.resetTime,
                    resetDate: g.weekly.resetDate,
                    hasData: true,
                    themeColor: g.themeColor,
                    weekly: secondaryFiveHour
                };
            }
            return {
                label: g.label,
                remaining: g.remaining,
                resetTime: g.resetTime,
                resetDate: g.resetDate,
                hasData: g.hasData,
                themeColor: g.themeColor,
                weekly: g.weekly
            };
        });
    }

    private async updateCacheState(cache: CacheInfo): Promise<void> {
        this._state.cache = {
            totalSize: cache.totalSize,
            formattedTotal: formatBytes(cache.totalSize),
            formattedBrain: formatBytes(cache.brainSize),
            formattedConversations: formatBytes(cache.conversationsSize)
        };
        await this.updateTreeState(cache.brainTasks);
        await this.updateContextTreeState(cache.codeContexts);
        await this.storageService.setLastCacheSize(cache.totalSize);
        await this.storageService.setLastCacheDetails(
            cache.brainSize,
            cache.conversationsSize
        );

        await this.persistTreeState();
    }

    private async updateContextTreeState(contexts: CodeContext[]): Promise<void> {
        const hideEmpty = this.configManager.getConfig()["cache.hideEmptyFolders"];
        const safeContexts = contexts || [];
        const validIds = new Set(safeContexts.map(c => c.id));
        for (const id of this._expandedContexts) {
            if (!validIds.has(id)) {
                this._expandedContexts.delete(id);
                this._contextFilesCache.delete(id);
            }
        }
        for (const id of this._contextFilesCache.keys()) {
            if (!validIds.has(id)) {
                this._contextFilesCache.delete(id);
            }
        }
        const visibleContexts = safeContexts.filter(ctx => !hideEmpty || ctx.size > 0);
        this._state.tree.contexts.folders = await Promise.all(visibleContexts.map(async ctx => {
            const expanded = this._expandedContexts.has(ctx.id);
            return {
                id: ctx.id,
                label: ctx.name || ctx.id,
                size: formatBytes(ctx.size),
                sizeBytes: ctx.size,
                lastModified: ctx.lastModified,
                expanded,
                files: expanded ? await this.getFolderFiles(ctx.id, this._contextFilesCache, id => this.cacheService.getContextFiles(id)) : []
            };
        }));
    }

    private async updateTreeState(tasks: BrainTask[]): Promise<void> {
        const hideEmpty = this.configManager.getConfig()["cache.hideEmptyFolders"];
        const validIds = new Set(tasks.map(t => t.id));
        for (const id of this._expandedTasks) {
            if (!validIds.has(id)) {
                this._expandedTasks.delete(id);
                this._taskFilesCache.delete(id);
            }
        }
        for (const id of this._taskFilesCache.keys()) {
            if (!validIds.has(id)) {
                this._taskFilesCache.delete(id);
            }
        }
        const visibleTasks = tasks.filter(task => !hideEmpty || task.size > 0);
        this._state.tree.tasks.folders = await Promise.all(visibleTasks.map(async task => {
            const expanded = this._expandedTasks.has(task.id);
            return {
                id: task.id,
                label: task.label || `Task ${task.id.split('-')[0]}`,
                size: formatBytes(task.size),
                sizeBytes: task.size,
                lastModified: task.createdAt,
                expanded,
                files: expanded ? await this.getFolderFiles(task.id, this._taskFilesCache, id => this.cacheService.getTaskFiles(id)) : []
            };
        }));
    }

    /** Files of an expanded folder, from the file cache or loaded when it was cleared */
    private async getFolderFiles(
        id: string,
        cache: Map<string, FileItem[]>,
        load: (id: string) => Promise<FileItem[]>
    ): Promise<{ name: string; path: string }[]> {
        let files = cache.get(id);
        if (!files) {
            files = await load(id);
            cache.set(id, files);
        }
        return files.map(f => ({ name: f.name, path: f.path }));
    }

    getState(): AppState { return this._state; }

    getStatusBarData(): StatusBarData {
        const poolsConfig = this.strategyManager.getQuotaPools();
        const allGroups: StatusBarGroupItem[] = this._state.quota.groups
            .filter(g => g.hasData)
            .map(g => {
                const config = poolsConfig.find(cfg => cfg.id === g.id);
                return {
                    id: g.id,
                    label: g.label,
                    shortLabel: config?.shortLabel || g.label.substring(0, 3),
                    percentage: g.remaining,
                    resetTime: g.resetTime,
                    ...(g.fiveHourDisabled ? { fiveHourDisabled: true } : {}),
                    weekly: g.weekly
                        ? { percentage: g.weekly.remaining, resetTime: g.weekly.resetTime }
                        : undefined
                };
            });
        const primary = allGroups.find(g => g.id === this._state.quota.activeGroupId) || allGroups[0] || {
            id: 'unknown', label: 'Unknown', shortLabel: 'N/A', percentage: 0, resetTime: 'N/A'
        };
        return { primary, allGroups };
    }

    setConnectionStatus(status: ConnectionStatus, reason?: 'no_process' | 'no_port' | 'auth_failed' | 'workspace_mismatch' | null): void {
        this._state.connectionStatus = status;
        this._state.failureReason = status === 'failed' ? reason : null;
        this._onStateChange.fire(this._state);
    }

    /** Local 7-day usage estimate across all quota pools (null when disabled or empty) */
    private buildWeeklyUsage(): WeeklyUsageData | null {
        const config = this.configManager.getConfig();
        if (!config["dashboard.showWeeklyCard"]) return null;

        const maxSampleGapMs = Math.max(10 * 60_000, config["dashboard.refreshRate"] * 3_000);
        const perPool = this.strategyManager.getQuotaPools().map(pool => ({
            pool,
            byDay: new Map(
                this.storageService.getDailyConsumption(pool.id, 14, maxSampleGapMs)
                    .map(day => [day.dayStart, day] as const)
            )
        }));
        if (perPool.length === 0) return null;

        // Anchor every pool to one local-calendar frame so a refresh crossing
        // midnight cannot merge different dates into the same bar.
        const todayStart = new Date(Date.now());
        todayStart.setHours(0, 0, 0, 0);
        const dayStarts = Array.from({ length: 14 }, (_, index) => {
            const date = new Date(todayStart);
            date.setDate(date.getDate() - (13 - index));
            return date.getTime();
        });
        const mergedDays: WeeklyUsageData['days'] = dayStarts.map(dayStart => {
            const items: WeeklyUsageData['days'][number]['items'] = [];
            let hasData = false;
            for (const { pool, byDay } of perPool) {
                const day = byDay.get(dayStart);
                if (!day) continue;
                hasData = hasData || day.hasData;
                if (day.usage > 0) {
                    items.push({ usage: day.usage, color: pool.themeColor, label: pool.label });
                }
            }
            const date = new Date(dayStart);
            const labelDate = Date.UTC(date.getFullYear(), date.getMonth(), date.getDate());
            return { dayStart, labelDate, hasData, items };
        });
        const previousDays = mergedDays.slice(0, 7);
        const days = mergedDays.slice(7);
        if (!days.some(d => d.hasData)) return null;

        return {
            days,
            total: days.reduce((sum, d) => sum + d.items.reduce((s, item) => s + item.usage, 0), 0),
            previousTotal: previousDays.some(day => day.hasData)
                ? previousDays.reduce(
                    (sum, day) => sum + day.items.reduce((daySum, item) => daySum + item.usage, 0),
                    0
                )
                : null
        };
    }

    private buildContextView(config: TfaConfig): ContextViewData | null {
        const context = this._state.context;
        if (!context) return null;
        const agents = (context.agents ?? [])
            .filter(agent => agent.maxTokens > 0)
            .map(agent => ({
                label: agent.label,
                isSubagent: agent.isSubagent,
                running: agent.running,
                model: agent.model,
                usedTokens: agent.usedTokens,
                maxTokens: agent.maxTokens,
                percent: Math.min(100, agent.usedTokens / agent.maxTokens * 100),
                compressedAt: this._contextSeen.get(agent.cascadeId)?.compressedAt ?? null
            }));
        return {
            title: context.title,
            model: context.model,
            usedTokens: context.usedTokens,
            maxTokens: context.maxTokens,
            percent: Math.min(100, context.usedTokens / context.maxTokens * 100),
            warningThreshold: config["context.warningThreshold"],
            compressedAt: this._contextSeen.get(context.cascadeId)?.compressedAt ?? null,
            ...(agents.length > 0 ? { agents } : {})
        };
    }

    getSidebarData(): SidebarData {
        const config = this.configManager.getConfig();
        return {
            quotas: this._state.quota.displayItems,
            chart: this._state.quota.chart,
            weekly: this.buildWeeklyUsage(),
            context: this.buildContextView(config),
            cache: {
                formattedBrain: this._state.cache.formattedBrain,
                formattedConversations: this._state.cache.formattedConversations
            },
            user: this._state.user ?? null,
            tokenUsage: this._state.tokenUsage ?? null,
            tasks: this._state.tree.tasks,
            contexts: this._state.tree.contexts,
            connectionStatus: this._state.connectionStatus,
            failureReason: this._state.failureReason,
            backend: this.backend,
            autoAcceptEnabled: this._state.automation.enabled,
            autoAcceptStatus: this._state.automation.status,
            gaugeStyle: config["dashboard.gaugeStyle"],
            showUserInfoCard: config["dashboard.showUserInfoCard"] ?? this.configManager.get('dashboard.showUserInfoCard', true),
            showCreditsCard: config["dashboard.showCreditsCard"],
            uiScale: config["dashboard.uiScale"]
        };
    }

    // ==================== Cache Restoration ====================

    /**
     * Restore state from cache (for startup)
     */
    restoreFromCache(): boolean {
        const cachedQuota = this.storageService.getLastViewState<QuotaViewState>();
        const cachedSnapshot = this.storageService.getLastSnapshot<QuotaSnapshot>();
        const cachedTree = this.storageService.getLastTreeState();

        if (cachedQuota && cachedQuota.groups) {
            this._lastSnapshot = cachedSnapshot || null;
            const currentPoolIds = new Set(this.strategyManager.getQuotaPools().map(pool => pool.id));
            const cacheAlreadyUsesPools = cachedQuota.groups.every(group => currentPoolIds.has(group.id));
            const restoredGroups = cachedSnapshot?.models
                ? this.aggregateGroups(cachedSnapshot)
                : cacheAlreadyUsesPools ? cachedQuota.groups : [];

            if (restoredGroups.length > 0) {
                const restoredActiveId = this.strategyManager.getPoolIdForHistoryKey(cachedQuota.activeGroupId);
                const activeGroupId = restoredGroups.some(group => group.id === restoredActiveId)
                    ? restoredActiveId
                    : restoredGroups.find(group => group.hasData)?.id ?? restoredGroups[0]?.id ?? 'gemini';

                const activeGroup = restoredGroups.find(group => group.id === activeGroupId);

                // Rebuild chart from history
                const chart = this.buildChartData(activeGroupId, activeGroup);

                this._state.quota = {
                    ...cachedQuota,
                    groups: restoredGroups,
                    activeGroupId,
                    chart,
                    displayItems: this.buildDisplayItems(restoredGroups)
                };
            }
        }

        if (cachedTree) {
            const hideEmpty = this.configManager.getConfig()["cache.hideEmptyFolders"];
            this._state.tree.tasks.expanded = cachedTree.brainExpanded ?? false;
            this._state.tree.contexts.expanded = cachedTree.contextsExpanded ?? false;

            this._state.tree.tasks.folders = (cachedTree.brainTasks || [])
                .map(t => {
                    const sizeBytes = typeof t.size === 'string' ? parseInt(t.size) : t.size;
                    return {
                        id: t.id,
                        label: t.title,
                        size: formatBytes(sizeBytes),
                        sizeBytes,
                        lastModified: t.lastModified,
                        expanded: false,
                        files: []
                    };
                })
                .filter(f => !hideEmpty || f.sizeBytes > 0);

            this._state.tree.contexts.folders = (cachedTree.codeContexts || [])
                .map(c => {
                    const sizeBytes = typeof c.size === 'string' ? parseInt(c.size) : c.size;
                    return {
                        id: c.id,
                        label: c.name,
                        size: formatBytes(sizeBytes),
                        sizeBytes,
                        lastModified: c.lastModified,
                        expanded: false,
                        files: []
                    };
                })
                .filter(f => !hideEmpty || f.sizeBytes > 0);
        }

        // Restore cache metadata
        const cacheDetails = this.storageService.getLastCacheDetails();
        const totalSize = this.storageService.getLastCacheSize();
        this._state.cache = {
            totalSize,
            formattedTotal: formatBytes(totalSize),
            formattedBrain: formatBytes(cacheDetails.brain),
            formattedConversations: formatBytes(cacheDetails.workspace)
        };

        // Restore user info and token usage for instant startup
        const cachedUserInfo = this.storageService.getLastUserInfo<UserViewState>();
        if (cachedUserInfo) {
            this._state.user = cachedUserInfo;
        }

        const cachedTokenUsage = this.storageService.getLastTokenUsage<TokenUsageViewState>();
        if (cachedTokenUsage) {
            this._state.tokenUsage = cachedTokenUsage;
        }

        const restored = cachedQuota !== null || cachedTree !== null;
        if (restored) {
            // Views render from these events; extension.ts skips the loading state on restore
            this._onQuotaChange.fire(this._state.quota);
            this._onCacheChange.fire(this._state.cache);
            this._onTreeChange.fire(this._state.tree);
            this._onStateChange.fire(this._state);
        }
        return restored;
    }

    dispose(): void {
        if (this._disposed) return;
        this._disposed = true;
        this._quotaRefreshVersion++;
        if (this._resetRefreshTimer) {
            clearTimeout(this._resetRefreshTimer);
            this._resetRefreshTimer = null;
        }
        this._onStateChange.dispose();
        this._onQuotaChange.dispose();
        this._onCacheChange.dispose();
        this._onTreeChange.dispose();
        this._disposables.forEach(d => d.dispose());
    }
}
