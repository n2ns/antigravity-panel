/**
 * SidebarProvider: Webview Provider (Lit + MVVM architecture)
 *
 * Responsibilities:
 * - Manage Webview lifecycle
 * - Receive Webview messages and route to ViewModel
 * - Receive ViewModel updates and push to Webview
 * - "Dumb" View - no business logic
 */

import * as vscode from "vscode";
import * as fs from "fs";
import * as path from "path";
import { AppViewModel } from "../view-model/app.vm";
import { WebviewMessage } from "../view-model/types";
import { resolveConfigTargets, ConfigTargets } from "../shared/utils/config_targets";
import { WebviewHtmlBuilder } from "./html-builder";
import { errorLog } from "../shared/utils/logger";

/**
 * Allows only HTTPS URLs to be opened externally from webview messages.
 */
export function isAllowedExternalUrl(rawUrl: string): boolean {
    try {
        const parsed = new URL(rawUrl);
        return parsed.protocol === "https:";
    } catch {
        return false;
    }
}

export class SidebarProvider implements vscode.WebviewViewProvider, vscode.Disposable {
    public static readonly viewType = "tfa.sidebar";
    private _view?: vscode.WebviewView;
    private _disposables: vscode.Disposable[] = [];
    private _viewDisposables: vscode.Disposable[] = [];

    constructor(
        private readonly _extensionUri: vscode.Uri,
        private readonly _viewModel: AppViewModel
    ) {
        // Subscribe to state changes from ViewModel
        this._disposables.push(
            this._viewModel.onStateChange(() => this._postStateUpdate()),
            this._viewModel.onQuotaChange(() => this._postStateUpdate()),
            this._viewModel.onCacheChange(() => this._postStateUpdate()),
            this._viewModel.onTreeChange(() => this._postStateUpdate())
        );

        // Subscribe to configuration changes (for showUserInfoCard, gaugeStyle, etc.)
        this._disposables.push(
            vscode.workspace.onDidChangeConfiguration((e) => {
                if (e.affectsConfiguration('tfa.dashboard') || e.affectsConfiguration('tfa.context')) {
                    this._postStateUpdate();
                }
            })
        );
    }

    private _disposeViewResources(): void {
        const items = this._viewDisposables;
        this._viewDisposables = [];
        for (const d of items) {
            d.dispose();
        }
    }

    resolveWebviewView(
        webviewView: vscode.WebviewView,
        _context: vscode.WebviewViewResolveContext,
        _token: vscode.CancellationToken
    ): void {
        this._disposeViewResources();
        this._view = webviewView;
        webviewView.webview.options = {
            enableScripts: true,
            localResourceRoots: [this._extensionUri]
        };

        this._viewDisposables.push(
            webviewView.webview.onDidReceiveMessage((msg: WebviewMessage) => {
                void this.handleMessage(msg).catch((err) => {
                    const message = err instanceof Error ? err.message : String(err);
                    errorLog("Failed to handle webview message", err);
                    vscode.window.showErrorMessage(`Antigravity Panel: ${message}`);
                });
            }),
            webviewView.onDidDispose(() => {
                if (this._view === webviewView) {
                    this._view = undefined;
                }
                this._disposeViewResources();
            })
        );

        this._updateHtml();

        // Initial data push
        this._postStateUpdate();
    }

    private async handleMessage(msg: WebviewMessage): Promise<void> {
        // Route messages to ViewModel or VS Code commands
            switch (msg.type) {
                // ViewModel operations
                case "deleteTask":
                if (msg.taskId) await this._viewModel.deleteTask(msg.taskId);
                break;
            case "deleteContext":
                if (msg.contextId) await this._viewModel.deleteContext(msg.contextId);
                break;
            case "deleteFile":
                if (msg.path) await this._viewModel.deleteFile(msg.path);
                break;
            case "toggleTask":
                if (msg.taskId) {
                    await this._viewModel.toggleTaskExpansion(msg.taskId);
                }
                break;
            case "toggleContext":
                if (msg.contextId) {
                    await this._viewModel.toggleContextExpansion(msg.contextId);
                }
                break;
            case "toggleTasks":
                this._viewModel.toggleTasksSection();
                break;
            case "toggleProjects":
                this._viewModel.toggleContextsSection();
                break;

            // VS Code Commands / External
            case "openFile":
                if (msg.path) {
                    if (!this._viewModel.isAllowedFilePath(msg.path)) {
                        errorLog(`Blocked openFile outside allowed cache directories: ${msg.path}`);
                        break;
                    }
                    await vscode.commands.executeCommand("vscode.open", vscode.Uri.file(msg.path), {
                        preview: true,
                        preserveFocus: true
                    }).then(undefined, (err) => {
                        vscode.window.showErrorMessage(vscode.l10n.t("Failed to open file: {0}", String(err)));
                    });
                }
                break;
            case "openMcp": {
                const mcpPath = this._resolveConfigTargets().mcp;
                if (await this.ensureFileExists(mcpPath, '{\n  "mcpServers": {}\n}\n')) {
                    await vscode.commands.executeCommand("vscode.open", vscode.Uri.file(mcpPath));
                }
                break;
            }
            case "openBrowserAllowlist": {
                const allowlistPath = this._resolveConfigTargets().allowlist;
                if (await this.ensureFileExists(allowlistPath, '# Browser Allowlist\n# Add one URL pattern per line\n')) {
                    await vscode.commands.executeCommand("vscode.open", vscode.Uri.file(allowlistPath));
                }
                break;
            }
            case "openRules": {
                const rulesPath = this._resolveConfigTargets().rules;
                if (await this.ensureFileExists(rulesPath, '# Gemini Global Rules\n')) {
                    await vscode.commands.executeCommand("vscode.open", vscode.Uri.file(rulesPath));
                }
                break;
            }
            case "openUrl":
                if (msg.path && isAllowedExternalUrl(msg.path)) {
                    await vscode.env.openExternal(vscode.Uri.parse(msg.path));
                } else if (msg.path) {
                    errorLog(`Blocked external URL with unsupported scheme: ${msg.path}`);
                }
                break;
            case "runDiagnostics":
                await vscode.commands.executeCommand("tfa.runDiagnostics");
                break;
            case "restartLanguageServer":
                await vscode.commands.executeCommand("tfa.restartLanguageServer");
                break;
            case "restartUserStatusUpdater":
                await vscode.commands.executeCommand("tfa.restartUserStatusUpdater");
                break;
            case "webviewReady":
                this._postStateUpdate();
                break;
            case "toggleAutoAccept":
                await this._viewModel.toggleAutoAccept();
                break;
            case "reloadWindow":
                await vscode.commands.executeCommand("workbench.action.reloadWindow");
                break;
        }
    }

    private _postStateUpdate(): void {
        if (!this._view) return;

        // Get READ-ONLY view model data -> purely for display
        const data = this._viewModel.getSidebarData();

        this._view.webview.postMessage({ type: 'update', payload: data });
    }

    private _updateHtml(): void {
        if (!this._view) return;

        const codiconsUri = this._view.webview.asWebviewUri(
            vscode.Uri.joinPath(this._extensionUri, "node_modules", "@vscode/codicons", "dist", "codicon.css")
        );
        const stylesUri = this._view.webview.asWebviewUri(
            vscode.Uri.joinPath(this._extensionUri, "dist", "webview.css")
        );
        const webviewUri = this._view.webview.asWebviewUri(
            vscode.Uri.joinPath(this._extensionUri, "dist", "webview.js")
        );
        const cspSource = this._view.webview.cspSource;

        this._view.webview.html = new WebviewHtmlBuilder()
            .setHead(cspSource, codiconsUri.toString(), stylesUri.toString(), webviewUri.toString())
            .setTranslations({
                reportIssue: vscode.l10n.t('Feedback'),
                giveStar: vscode.l10n.t('Star'),
                restartService: vscode.l10n.t('Restart Service'),
                promptCredits: vscode.l10n.t('Prompt'),
                flowCredits: vscode.l10n.t('Flow'),
                // Tooltips
                restartServiceTooltip: vscode.l10n.t('Restart the background Agent language server (use when code analysis is stuck)'),
                resetStatusTooltip: vscode.l10n.t('Reset user subscription and quota refresh status (use when quota display is not updating)'),
                usageRateTooltip: vscode.l10n.t('Usage Rate: Average percentage of quota consumed per hour'),
                runwayTooltip: vscode.l10n.t('Runway: Estimated remaining time before quota is exhausted'),
                usageStable: vscode.l10n.t('Usage stable'),
                stableStatusTooltip: vscode.l10n.t('Quota usage status: Stable'),
                promptTooltip: vscode.l10n.t('Reasoning Credits: Consumed by conversation input and result generation (thinking).'),
                flowTooltip: vscode.l10n.t('Execution Credits: Consumed by steps during search, modification, and command execution (operation).'),
                autoAcceptTooltip: vscode.l10n.t('Hands-free Mode: Automatically accept agent suggested edits (terminal commands only with tfa.system.autoAcceptTerminal)'),
                autoAcceptLabel: vscode.l10n.t('Auto-Accept'),
                cdpConnected: vscode.l10n.t('CDP: connected'),
                cdpNoTarget: vscode.l10n.t('CDP: port open, no Agent panel target'),
                cdpNoPanel: vscode.l10n.t('CDP: connected, but the Agent panel was not found'),
                cdpUnavailable: vscode.l10n.t('CDP: not available (required for terminal commands)'),
                cdpSetup: vscode.l10n.t('Setup'),
                cdpSetupTooltip: vscode.l10n.t('Open instructions for starting the IDE with --remote-debugging-port=9222'),
                acceptCommandsNone: vscode.l10n.t('IDE accept commands: none registered'),
                acceptCommandsAvailable: vscode.l10n.t('IDE accept commands: {0} available'),
                lastAccepted: vscode.l10n.t('Last accepted: "{0}" at {1}'),
                lastSkipped: vscode.l10n.t('Left for manual review: "{0}" at {1} ({2})'),
                skipReasonDangerous: vscode.l10n.t('destructive command'),
                skipReasonNoCommandText: vscode.l10n.t('no command text visible'),
                skipReasonTerminalDisabled: vscode.l10n.t('terminal approval is off'),
                reloadWindow: vscode.l10n.t('Reload Window'),
                reloadWindowTooltip: vscode.l10n.t('Reload the entire window (use when Agent panel is blank or unresponsive)'),
                // Added for completeness
                docs: vscode.l10n.t('Docs'),
                rules: vscode.l10n.t('Rules'),
                mcp: vscode.l10n.t('MCP'),
                allowlist: vscode.l10n.t('Allowlist'),
                lastNMin: vscode.l10n.t('Last {0} min'),
                totalConsumed: vscode.l10n.t('consumed'),
                noReportedQuotaChange: vscode.l10n.t('No reported quota change'),
                chartLegendTooltip: vscode.l10n.t('Each bar shows quota percentage points consumed per interval. Height = consumption intensity.'),
                weekly: vscode.l10n.t('Weekly'),
                context: vscode.l10n.t('Context'),
                contextTooltip: vscode.l10n.t('Context window of the current conversation: tokens of the latest model call, as estimated by the Language Server. When it is full, the IDE compresses the conversation and earlier details may be lost.'),
                contextCompressedAt: vscode.l10n.t('Compressed at {0}'),
                weeklyLimitTooltip: vscode.l10n.t('Official weekly limit reported by Antigravity, shared by all models in this pool.'),
                fiveHourLimitTooltip: vscode.l10n.t('Official 5-hour limit reported by Antigravity, shared by all models in this pool.'),
                weeklyUsageTooltip: vscode.l10n.t('Local 7-day estimate: percentage points consumed across all short-term quota pools. Not an official weekly limit.'),
                noSamplingData: vscode.l10n.t('No sampling data (IDE was closed)'),
                last7Days: vscode.l10n.t('Last 7 days'),
                previous7Days: vscode.l10n.t('Previous 7 days'),
                noPreviousWeekData: vscode.l10n.t('No previous-week data'),
                brain: vscode.l10n.t('Brain'),
                codeTracker: vscode.l10n.t('Code Tracker'),
                noTasksFound: vscode.l10n.t('No tasks found'),
                noCacheFound: vscode.l10n.t('No code context cache'),
                runDiagnostics: vscode.l10n.t('Run Diagnostics'),
                loading: vscode.l10n.t('Loading...'),
                sortNewest: vscode.l10n.t('Newest first'),
                sortNewestLabel: vscode.l10n.t('Sort by date, newest first'),
                sortLargest: vscode.l10n.t('Largest first'),
                sortLargestLabel: vscode.l10n.t('Sort by size, largest first'),
                deleteFile: vscode.l10n.t('Delete File'),
                connectingCli: vscode.l10n.t('Connecting to agy CLI...'),
                connectingService: vscode.l10n.t('Connecting to Antigravity service...'),
                cliSessionNotFound: vscode.l10n.t('No agy CLI session found. Start agy in a terminal opened in this window.'),
                cliAuthFailed: vscode.l10n.t("Authentication failed. Ensure you're signed in to the agy CLI."),
                ideServerNotRunning: vscode.l10n.t('Antigravity IDE language server not running. Ensure Antigravity IDE is active.'),
                workspaceMismatchHint: vscode.l10n.t('Wrong workspace detected. Reopen folder matching the Antigravity instance.'),
                ideAuthFailed: vscode.l10n.t("Authentication failed. Ensure you're logged into Antigravity IDE."),
                portInaccessibleHint: vscode.l10n.t('Language server found but port inaccessible.'),
                localServiceNotDetected: vscode.l10n.t('Local service not detected.'),
                tryPrefix: vscode.l10n.t('Try'),
                orConnector: vscode.l10n.t('or'),
                creditsAvailable: vscode.l10n.t('Available: {0}'),
                creditsLimit: vscode.l10n.t('Limit: {0}'),
                userCreditsTooltip: vscode.l10n.t('{0} Credits\nAvailable: {1}')
            })
            .setVersion(vscode.extensions.getExtension('n2ns.antigravity-panel')?.packageJSON?.version || '')
            .build();
    }

    private _configTargetsCache?: { targets: ConfigTargets; expiresAt: number };

    /**
     * Resolves the config files to open based on where the extension host runs
     * (Windows UI host vs. WSL) so WSL sessions open the side the agent reads.
     * Cached briefly: the probing does synchronous IO that can stall for
     * seconds on UNC shares when the WSL distro is stopped.
     */
    private _resolveConfigTargets(): ConfigTargets {
        const now = Date.now();
        if (this._configTargetsCache && now < this._configTargetsCache.expiresAt) {
            return this._configTargetsCache.targets;
        }
        const targets = resolveConfigTargets({
            remoteName: vscode.env.remoteName,
            remoteAuthority: vscode.workspace.workspaceFolders?.[0]?.uri.authority,
        });
        this._configTargetsCache = { targets, expiresAt: now + 30_000 };
        return targets;
    }

    /**
     * Creates a file with default content if it doesn't exist.
     * Also creates parent directories as needed.
     */
    private async ensureFileExists(filePath: string, defaultContent: string): Promise<boolean> {
        try {
            await fs.promises.access(filePath);
            return true;
        } catch {
            try {
                await fs.promises.mkdir(path.dirname(filePath), { recursive: true });
                await fs.promises.writeFile(filePath, defaultContent, 'utf-8');
                return true;
            } catch (err) {
                errorLog("Failed to create configuration file", err);
                vscode.window.showErrorMessage(vscode.l10n.t("Failed to create configuration file: {0}", String(err)));
                return false;
            }
        }
    }

    dispose(): void {
        this._disposeViewResources();
        this._view = undefined;
        this._disposables.forEach(d => d.dispose());
    }
}
