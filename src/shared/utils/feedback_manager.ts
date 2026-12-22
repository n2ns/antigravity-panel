import * as vscode from 'vscode';

export interface DiagnosticMetadata {
    reason: string;
    candidateCount?: number;
    parsingInfo?: string;
    platform: string;
    arch: string;
    version: string;
    // New fields for enhanced diagnostics
    ideVersion?: string;
    ideName?: string;
    productName?: string;
    applicationName?: string;
    remoteName?: string;
    /** Antigravity product version (product.json "ideVersion", e.g. "2.1.1") */
    productVersion?: string;
    processName?: string;
    attemptDetails?: string;
    osDetailedVersion?: string;
    // Enhanced diagnostics v2
    tokenPreview?: string;  // First 8 chars of CSRF token
    portsFromCmdline?: number;  // Ports from command line
    portsFromNetstat?: number;  // Ports from netstat
    protocolUsed?: string;  // Protocol used (https/http/none)
    retryCount?: number;  // Number of retry attempts
    diagnosticSummary?: string; // Last related-process diagnostic output
}

/**
 * FeedbackManager: Handles construction of feedback reports and 
 * GitHub issue redirection logic.
 */
export class FeedbackManager {
    private static readonly GITHUB_ISSUES_URL = "https://github.com/n2ns/antigravity-panel/issues/new";

    /**
     * VS Code's external-open chain re-parses the URL (percent-decoding the
     * query), then rebuilds it via toString(true) + encodeURI. ASCII "?" and
     * "#" get double-encoded on that path and reach GitHub as literal
     * %3F / %23, while a raw "&" would split the body query parameter and a
     * raw "+" decodes to a space. Full-width lookalikes survive the round
     * trip intact (non-ASCII is single-encoded by encodeURI), so substitute
     * them before building the URL.
     */
    private static sanitizeForExternalUrl(text: string): string {
        return text
            .replace(/\?/g, "？")
            .replace(/#/g, "＃")
            .replace(/&/g, "＆")
            .replace(/\+/g, "＋");
    }

    /**
     * Constructs a GitHub Issue URL with diagnostic information.
     */
    public static getFeedbackUrl(meta: DiagnosticMetadata): vscode.Uri {
        const title = encodeURIComponent(this.sanitizeForExternalUrl(`[REPORT-AUTO] ${meta.reason} - ${meta.version}`));

        let diagInfo = `**${vscode.l10n.t("Diagnostic System Information (Auto-generated)")}**\n`;
        diagInfo += `- **${vscode.l10n.t("Extension Version")}**: ${meta.version}\n`;
        const osString = meta.osDetailedVersion ? `${meta.platform} (${meta.osDetailedVersion})` : `${meta.platform} (${meta.arch})`;
        diagInfo += `- **${vscode.l10n.t("Operating System")}**: ${osString}\n`;
        if (meta.ideVersion) diagInfo += `- **IDE Version**: ${meta.ideVersion}\n`;
        if (meta.ideName) diagInfo += `- **IDE Name**: ${meta.ideName}\n`;
        if (meta.productName) diagInfo += `- **IDE Product Name**: ${meta.productName}\n`;
        if (meta.applicationName) diagInfo += `- **IDE Application Name**: ${meta.applicationName}\n`;
        if (meta.productVersion) diagInfo += `- **IDE Product Version**: ${meta.productVersion}\n`;
        if (meta.remoteName) diagInfo += `- **Remote Environment**: ${meta.remoteName}\n`;
        diagInfo += `- **${vscode.l10n.t("Error Code")}**: ${meta.reason}\n`;
        if (meta.processName) diagInfo += `- **Process Searched**: ${meta.processName}\n`;
        if (meta.candidateCount !== undefined) diagInfo += `- **${vscode.l10n.t("Candidate Process Count")}**: ${meta.candidateCount}\n`;
        if (meta.parsingInfo) diagInfo += `- **${vscode.l10n.t("Parsing Details")}**: ${meta.parsingInfo}\n`;
        if (meta.attemptDetails) diagInfo += `- **Attempt Details**: ${meta.attemptDetails}\n`;
        // Enhanced diagnostics v2 (intentionally omit partial CSRF token previews from public URLs)
        if (meta.portsFromCmdline !== undefined || meta.portsFromNetstat !== undefined) {
            diagInfo += `- **Port Sources**: cmdline=${meta.portsFromCmdline ?? 0}, netstat=${meta.portsFromNetstat ?? 0}\n`;
        }
        if (meta.protocolUsed) diagInfo += `- **Protocol Used**: ${meta.protocolUsed}\n`;
        if (meta.retryCount !== undefined) diagInfo += `- **Retry Count**: ${meta.retryCount}\n`;
        if (meta.diagnosticSummary) {
            diagInfo += `\n**Process Diagnostics**:\n\`\`\`\n${meta.diagnosticSummary.substring(0, 2500)}\n\`\`\`\n`;
        }

        const body = encodeURIComponent(this.sanitizeForExternalUrl(
            `${vscode.l10n.t("**Problem Description**\n(Please briefly describe the situation under which this problem occurred, e.g., did you just upgrade the IDE?)\n\n---")}\n${diagInfo}`
        ));

        const url = `${this.GITHUB_ISSUES_URL}?title=${title}&body=${body}&labels=bug,auto-report`;
        return vscode.Uri.parse(url);
    }

    /**
     * Common helper to show a standard error notification with functional feedback button.
     */
    public static async showFeedbackNotification(message: string, meta: DiagnosticMetadata): Promise<void> {
        const feedbackBtn = vscode.l10n.t("Feedback");
        const diagnosticBtn = vscode.l10n.t("Run Diagnostics");
        const selection = await vscode.window.showWarningMessage(message, feedbackBtn, diagnosticBtn);
        if (selection === feedbackBtn) {
            const url = this.getFeedbackUrl(meta);
            await vscode.env.openExternal(url);
        } else if (selection === diagnosticBtn) {
            await vscode.commands.executeCommand("tfa.runDiagnostics");
        }
    }

    /**
     * Notification for a backend that is not running: says what to do instead of
     * offering an issue report, because there is nothing to fix in the extension.
     */
    public static async showBackendNotRunningNotification(isIde: boolean, updating: boolean): Promise<void> {
        const reloadBtn = vscode.l10n.t("Reload Window");
        const diagnosticBtn = vscode.l10n.t("Run Diagnostics");
        const ideUpdating = isIde && updating;
        let message: string;
        if (ideUpdating) {
            message = vscode.l10n.t("Antigravity IDE is installing an update, so its language server is not running. Restart Antigravity IDE when the update has finished.");
        } else if (isIde) {
            message = vscode.l10n.t("Antigravity IDE language server not running. Ensure Antigravity IDE is active.");
        } else {
            message = vscode.l10n.t("No agy CLI session found. Start agy in a terminal opened in this window.");
        }
        // Reloading does not help while the installer is still running
        const buttons = ideUpdating ? [diagnosticBtn] : [reloadBtn, diagnosticBtn];
        const selection = await vscode.window.showWarningMessage(message, ...buttons);
        if (selection === reloadBtn) {
            await vscode.commands.executeCommand("workbench.action.reloadWindow");
        } else if (selection === diagnosticBtn) {
            await vscode.commands.executeCommand("tfa.runDiagnostics");
        }
    }
}
