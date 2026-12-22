/**
 * ProcessFinder: Detects Antigravity Language Server process across different platforms
 *
 * Supports automatic HTTPS → HTTP fallback
 */

import { exec } from "child_process";
import { promisify } from "util";
import {
  WindowsStrategy,
  UnixStrategy,
} from "./platform_strategies";
import { retry } from "../utils/retry";
import { debugLog, infoLog, warnLog, errorLog } from "../utils/logger";
import { isWsl, getWslHostIp } from "../utils/wsl";
import { AmbientDiscovery } from "./ambient_discovery";
import { discoverCliServer } from "./cli_discovery";
import {
  verifyServerGateway,
} from "./detection_utils";
import { getExpectedWorkspaceIds } from "../utils/workspace_id";
import {
  LanguageServerInfo,
  DetectOptions,
  CommunicationAttempt,
  ProcessInfo,
  PlatformStrategy,
} from "../utils/types";

const execAsync = promisify(exec);

type ExecOutcome = { stdout: string; stderr: string };

/**
 * Summarize a command run for diagnostic reports: exit code, stdout size and stderr.
 * Pass the result on success, or null and the rejection from exec() on failure.
 */
export function formatExecOutcome(
  label: string,
  result: ExecOutcome | null,
  error?: unknown,
): string {
  if (result) {
    const stderr = result.stderr.trim();
    return (
      `${label}: exit=0, stdout=${result.stdout.trim().length} chars` +
      (stderr ? `, stderr: ${stderr.substring(0, 200)}` : "")
    );
  }
  const e = (error ?? {}) as {
    code?: number | string;
    killed?: boolean;
    signal?: string;
    stderr?: string;
    message?: string;
  };
  const exit = e.killed
    ? `killed${e.signal ? ` (${e.signal})` : ""}`
    : String(e.code ?? "unknown");
  // exec() messages start with "Command failed: <full command>", which only repeats what we ran
  const detail = (
    e.stderr ||
    (e.message ?? String(error)).replace(/^Command failed:.*(\r?\n|$)/, "")
  ).trim();
  return `${label}: exit=${exit}` + (detail ? `, error: ${detail.substring(0, 200)}` : "");
}

/**
 * Why no backend process was found: 'absent' when the process listing shows none,
 * 'updating' when it shows the Antigravity installer instead.
 */
export type BackendAbsence = "absent" | "updating";

/** Classifies a process listing; null when it contains a possible backend process */
export function classifyBackendAbsence(listing: string): BackendAbsence | null {
  if (/agy|language_server/i.test(listing)) return null;
  return /AntigravitySetup/i.test(listing) ? "updating" : "absent";
}

// Hide sensitive tokens, workspace paths, and OS usernames so diagnostic output is safe for a public issue
export function sanitizeDiagnostics(text: string): string {
  return text
    .replace(/(--(?:extension_server_)?csrf_token(?:=|\s+))(?:"[^"]*"|'[^']*'|[^\s]+)/gi, "$1***REDACTED***")
    // Unquoted paths may contain spaces: redact up to the next flag, like extractCliArgument()
    .replace(/(--(?:workspace_id|add-dir)(?:=|\s+))(?:"[^"]*"|'[^']*'|[^\r\n]*?(?=\s+["']?--?[a-z]|[\r\n]|$))/gi, "$1***REDACTED***")
    .replace(/([A-Za-z]:\\Users\\)(?:[^\\\r\n"']+(?=\\)|[^\\\s"']+)/gi, "$1***")
    .replace(/(\/(?:Users|home)\/)([^/\s"']+)/gi, "$1***");
}

export class ProcessFinder {
  private strategy: PlatformStrategy;
  // Antigravity IDE 2.6.0+ runs the agy hub; older builds run language_server_*
  private processNames: string[];

  // Stores the reason for the last detection failure
  public failureReason:
    | "no_process"
    | "no_port"
    | "auth_failed"
    | "workspace_mismatch"
    | null = null;
  // Number of candidate processes found
  public candidateCount: number = 0;
  // Number of candidates skipped due to workspace ID mismatch
  public skippedForWorkspace: number = 0;
  // Detailed info about attempts (for diagnostics)
  public attemptDetails: CommunicationAttempt[] = [];
  // Enhanced diagnostics
  public tokenPreview: string = ""; // First 8 chars of CSRF token
  public portsFromCmdline: number = 0; // Count of ports from command line
  public portsFromNetstat: number = 0; // Count of ports from netstat
  public retryCount: number = 0; // Number of retry attempts
  public protocolUsed: "https" | "http" | "none" = "none"; // Final protocol used
  public diagnosticSummary: string = "";
  // Set by the failure diagnostics; null when a backend may be running or the listing failed
  public backendAbsence: BackendAbsence | null = null;
  // Outcome of each process scan command in the last detection attempt
  private scanSteps: string[] = [];
  private powershellTimeoutRetried: boolean = false;

  constructor(private readonly options: { cliCsrfToken?: string } = {}) {
    const platform = process.platform;
    const arch = process.arch;

    if (platform === "win32") {
      this.strategy = new WindowsStrategy();
      this.processNames = ["language_server_windows_x64.exe", "agy.exe"];
    } else if (platform === "darwin") {
      this.strategy = new UnixStrategy("darwin");
      this.processNames = [`language_server_macos${arch === "arm64" ? "_arm" : ""}`, "agy"];
    } else {
      this.strategy = new UnixStrategy("linux");
      this.processNames = [`language_server_linux${arch === "arm64" ? "_arm" : "_x64"}`, "agy"];
    }
  }

  /**
   * Get the process name being searched for (for diagnostics)
   */
  getProcessName(): string {
    return this.processNames.join(" / ");
  }

  /**
   * Detect Antigravity Language Server process with automatic retry
   *
   * Uses exponential backoff: waits 1.5s after first failure, 3s after second, 6s after third...
   */
  async detect(
    options: DetectOptions = {},
  ): Promise<LanguageServerInfo | null> {
    const { attempts = 5, baseDelay = 1500, verbose = false } = options;

    // Reset PowerShell warm-up state for this detection cycle
    this.powershellTimeoutRetried = false;

    return retry(() => this.tryDetect(), {
      attempts,
      baseDelay,
      backoff: "exponential",
      maxDelay: 10000,
      onRetry: (attempt, delay) => {
        // Log to output channel so users can see progress in case of slow startup
        warnLog(
          `ProcessFinder: Attempt ${attempt} failed, retrying in ${delay}ms...`,
        );
        this.retryCount++;
        if (verbose) {
          debugLog(
            `ProcessFinder: Attempt ${attempt} failed, retrying in ${delay}ms...`,
          );
        }
      },
    }).then(async (result) => {
      if (!result) {
        if (!options.skipAmbientDiscovery) {
          // Final effort: Try AmbientDiscovery (standalone fallback) after all retries exhausted (Issue #55)
          warnLog("ProcessFinder: Retries exhausted. Attempting final deep rescue discovery...");
          const rescue = new AmbientDiscovery();
          const fallbackResult = await rescue.executeDiscovery(getExpectedWorkspaceIds());
          if (fallbackResult) {
            infoLog("ProcessFinder: AmbientDiscovery successfully identified a background connection.");
            return fallbackResult;
          }
        }

        errorLog(
          `ProcessFinder: Detection failed after ${attempts} attempts. Reason: ${this.failureReason || "unknown"}`,
        );
        // Run diagnostics to help troubleshoot
        await this.runDiagnostics();
      } else {
        infoLog(
          `ProcessFinder: Language Server detected successfully on port ${result.port}`,
        );
      }
      return result;
    });
  }

  /**
   * Run diagnostics when detection fails
   * Lists related processes and provides troubleshooting tips
   */
  private async runDiagnostics(): Promise<void> {
    warnLog("⚠️ Running diagnostics to help troubleshoot...");
    infoLog(`Target process: ${this.getProcessName()}`);
    infoLog(`Platform: ${process.platform}, Arch: ${process.arch}`);
    this.diagnosticSummary = "";
    this.backendAbsence = null;

    // Output troubleshooting tips
    const tips = this.strategy.getTroubleshootingTips();
    if (tips.length > 0) {
      infoLog("📋 Troubleshooting Tips:");
      tips.forEach((tip, i) => infoLog(`  ${i + 1}. ${tip}`));
    }

    const parts: string[] = [];
    if (this.scanSteps.length > 0) {
      parts.push("Scan steps:", ...this.scanSteps);
    }

    // Try to list related processes
    let relatedOutputEmpty = true;
    try {
      const diagCmd = this.strategy.getDiagnosticCommand();
      debugLog(`Diagnostic command: ${diagCmd}`);

      const result = await this.execute(diagCmd);
      const { stdout, stderr } = result;
      parts.push(formatExecOutcome("Diagnostic command", result));

      if (stdout && stdout.trim()) {
        relatedOutputEmpty = false;
        this.backendAbsence = classifyBackendAbsence(stdout);
        parts.push("Related process output:", sanitizeDiagnostics(stdout).trim().substring(0, 800));
        infoLog(
          `📋 Related processes found:\n${sanitizeDiagnostics(stdout).substring(0, 2000)}`,
        );
      } else {
        parts.push("Related process output: none");
        warnLog("❌ No related processes found (agy/language_server/antigravity)");
        infoLog(
          "💡 This usually means Antigravity IDE is not running or the process name has changed.",
        );
      }

      if (stderr && stderr.trim()) {
        warnLog(`Diagnostic stderr: ${sanitizeDiagnostics(stderr).substring(0, 500)}`);
      }
    } catch (e) {
      const error = e instanceof Error ? e : new Error(String(e));
      parts.push(formatExecOutcome("Diagnostic command", null, e));
      const failure = e as { code?: number | string; stdout?: string; stderr?: string };
      // grep exits 1 when nothing matches; with stderr output, ps itself may have failed
      if (
        this.strategy instanceof UnixStrategy &&
        failure.code === 1 &&
        !failure.stdout?.trim() &&
        !failure.stderr?.trim()
      ) {
        this.backendAbsence = "absent";
      }
      debugLog(`Diagnostic command failed: ${error.message}`);

      // Provide manual commands for the user to try
      if (process.platform === "win32") {
        infoLog("💡 Try running this command manually in PowerShell:");
        infoLog(
          '   Get-Process | Where-Object { $_.ProcessName -match "language|antigravity|agy" }',
        );
      } else {
        infoLog("💡 Try running this command manually in Terminal:");
        infoLog('   ps aux | grep -E "language|antigravity|agy"');
      }
    }

    // The IDE itself is always running here, so an empty PowerShell listing points at
    // PowerShell/WMI rather than a missing process; confirm with a different tool
    if (relatedOutputEmpty && this.strategy.getProcessCrossCheckCommand) {
      parts.push(await this.runProcessCrossCheck(this.strategy.getProcessCrossCheckCommand()));
    }
    if (this.strategy.getProcessQueryProbeCommand) {
      parts.push(await this.runProcessQueryProbe(this.strategy.getProcessQueryProbeCommand()));
    }

    this.diagnosticSummary = sanitizeDiagnostics(parts.join("\n"));
    infoLog(`📋 Diagnostic summary:\n${this.diagnosticSummary}`);
  }

  private async runProcessCrossCheck(cmd: string): Promise<string> {
    const label = "Cross-check (tasklist)";
    try {
      const { stdout } = await this.execute(cmd);
      const lines = stdout.split(/\r?\n/).filter((l) => l.trim());
      const related = lines.filter((l) => /language|antigravity|agy\.exe/i.test(l));
      if (lines.length > 0) {
        this.backendAbsence = classifyBackendAbsence(related.join("\n"));
      }
      return [
        `${label}: ${related.length} related of ${lines.length} processes`,
        ...related.slice(0, 10).map((l) => l.substring(0, 150)),
      ].join("\n");
    } catch (e) {
      return formatExecOutcome(label, null, e);
    }
  }

  private async runProcessQueryProbe(cmd: string): Promise<string> {
    const label = "Process query probe";
    try {
      const { stdout, stderr } = await this.execute(cmd);
      const out = stdout.trim().substring(0, 300) || "no output";
      const err = stderr.trim();
      return `${label}: ${out}` + (err ? `, stderr: ${err.substring(0, 200)}` : "");
    } catch (e) {
      return formatExecOutcome(label, null, e);
    }
  }

  /**
   * Single detection attempt without retry
   */
  protected async tryDetect(): Promise<LanguageServerInfo | null> {
    const ideBackend = await this.detectIdeBackend();
    if (ideBackend || !this.options.cliCsrfToken) {
      return ideBackend;
    }

    // Standalone agy CLI started in a terminal that carries the injected token
    const cliServer = await discoverCliServer(this.options.cliCsrfToken);
    this.scanSteps.push(`agy CLI scan: ${cliServer ? `connected on port ${cliServer.port}` : "none"}`);
    if (!cliServer) {
      return null;
    }
    this.failureReason = null;
    this.protocolUsed = cliServer.protocol;
    infoLog(`ProcessFinder: Connected to agy CLI server on port ${cliServer.port}`);
    return { port: cliServer.port, csrfToken: cliServer.csrfToken };
  }

  private async detectIdeBackend(): Promise<LanguageServerInfo | null> {
    this.failureReason = null; // Reset failure reason
    this.candidateCount = 0; // Reset candidate count
    this.skippedForWorkspace = 0; // Reset workspace mismatch counter
    this.attemptDetails = []; // Reset attempts
    this.scanSteps = []; // Reset scan step outcomes
    this.tokenPreview = ""; // Reset token preview
    this.portsFromCmdline = 0; // Reset port counts
    this.portsFromNetstat = 0;
    this.protocolUsed = "none";
    // Note: powershellTimeoutRetried is NOT reset here - it persists across retries within one detect() call

    // Track verified PIDs to avoid redundant verifyAndConnect calls for the same PID
    // This is reset per tryDetect() call, so retries will re-verify PIDs (allowing for server startup delay)
    const verifiedPids = new Set<number>();

    try {
      const expectedIds = getExpectedWorkspaceIds();
      debugLog(
        `ProcessFinder: Expected Workspace IDs: ${expectedIds.join(", ") || "none"}`,
      );

      const cmd = this.strategy.getProcessListCommand(this.processNames);
      const { stdout } = await this.runScanStep("Process name scan", () =>
        this.executeWithPowershellWarmup(cmd),
      ).catch(() => ({ stdout: "", stderr: "" }));

      let infos: ProcessInfo[] | null = this.strategy.parseProcessInfo(stdout);

      if (!infos) {
        // 1. Try Keyword Search (existing fallback — app_data_dir matches both legacy and agy hub)
        if (this.strategy.getProcessListByKeywordCommand) {
          debugLog(
            "ProcessFinder: Process name scan failed, trying keyword scan (app_data_dir)...",
          );
          const keywordCmd =
            this.strategy.getProcessListByKeywordCommand("app_data_dir");
          // Use standard execute for keyword search to avoid double warm-up delay if first failed
          const { stdout: keywordStdout } = await this.runScanStep(
            "Keyword scan",
            () => this.execute(keywordCmd),
          ).catch(() => ({ stdout: "", stderr: "" }));
          infos = this.strategy.parseProcessInfo(keywordStdout);
        }

        // 2. Try Platform Fallback (e.g., wmic for Windows) - NEW
        if (!infos && this.strategy.getFallbackProcessListCommand) {
          debugLog(
            "ProcessFinder: Keyword scan failed, trying platform fallback (wmic)...",
          );
          const fallbackCmd = this.strategy.getFallbackProcessListCommand();
          const { stdout: fallbackStdout } = await this.runScanStep(
            "Fallback scan",
            () => this.execute(fallbackCmd),
          ).catch(() => ({ stdout: "", stderr: "" }));
          infos = this.strategy.parseProcessInfo(fallbackStdout);
        }

        if (!infos) {
          this.failureReason = "no_process";
          return null;
        }
      }

      this.candidateCount = infos.length;

      const myPid = process.pid;
      const myPpid = process.ppid;

      // Log detected candidates for debugging
      infos.forEach((info) => {
        debugLog(
          `ProcessFinder: Candidate detected - PID: ${info.pid}, PPID: ${info.ppid}, WorkspaceID: ${info.workspaceId || "N/A"}`,
        );
      });

      // Priority 1: Exact Workspace ID match (Strongest guarantee)
      if (expectedIds.length > 0) {
        const wsMatch = infos.find(
          (i) => i.workspaceId && expectedIds.includes(i.workspaceId),
        );
        if (wsMatch && !verifiedPids.has(wsMatch.pid)) {
          verifiedPids.add(wsMatch.pid);
          debugLog(
            `ProcessFinder: Strong Match! Workspace ID matches: ${wsMatch.workspaceId} (PID: ${wsMatch.pid})`,
          );
          const result = await this.verifyAndConnect(wsMatch);
          if (result) return result;
        }
      }

      // Priority 2: Direct Child process of current Extension Host
      // Trust PPID relationship - child of our Extension Host MUST be our LS
      // This handles multi-root workspaces that use untitled_* IDs
      const child = infos.find((i) => i.ppid === myPid);
      if (child && !verifiedPids.has(child.pid)) {
        verifiedPids.add(child.pid);
        debugLog(
          `ProcessFinder: Inheritance Match! Found child process of EH (PID: ${child.pid}, workspace: ${child.workspaceId || "N/A"}).`,
        );
        const result = await this.verifyAndConnect(child);
        if (result) return result;
      }

      // Priority 3: Sibling process (Same parent as EH)
      // Trust sibling relationship - shares parent with our Extension Host
      const sibling = infos.find((i) => i.ppid === myPpid);
      if (sibling && !verifiedPids.has(sibling.pid)) {
        verifiedPids.add(sibling.pid);
        debugLog(
          `ProcessFinder: Sibling Match! Found sibling process of EH (PID: ${sibling.pid}, workspace: ${sibling.workspaceId || "N/A"}).`,
        );
        const result = await this.verifyAndConnect(sibling);
        if (result) return result;
      }

      // Priority 4: Ancestry Trace (Recursive search for grandparent/great-grandparent)
      debugLog(
        "ProcessFinder: Direct relationships failed, tracing ancestry...",
      );
      for (const info of infos) {
        if (!info.ppid) continue;

        // STRICT ISOLATION: Check workspace ID even in ancestry trace
        if (
          expectedIds.length > 0 &&
          info.workspaceId &&
          !expectedIds.includes(info.workspaceId)
        ) {
          continue;
        }

        // Trace up to 3 levels: LS -> SH -> EH
        let parent = info.ppid;
        for (let level = 0; level < 3; level++) {
          if (parent === myPid) {
            if (!verifiedPids.has(info.pid)) {
              verifiedPids.add(info.pid);
              debugLog(
                `ProcessFinder: Ancestry Match at level ${level + 1}! PID ${info.pid} belongs to EH subtree.`,
              );
              const result = await this.verifyAndConnect(info);
              if (result) return result;
            }
            break;
          }
          const nextParent = await this.getParentPid(parent);
          if (!nextParent || nextParent === parent || nextParent <= 1) break;
          parent = nextParent;
        }
      }

      // Priority 5: Loop-and-Verify (Last Resort with Strict Filtering)
      debugLog(
        `ProcessFinder: Selective heuristics failed. Verifying all remaining ${infos.length} candidates...`,
      );
      for (const info of infos) {
        // STRICT ISOLATION: If we have expected IDs, don't connect to a process that has a DIFFERENT ID
        if (
          expectedIds.length > 0 &&
          info.workspaceId &&
          !expectedIds.includes(info.workspaceId)
        ) {
          // 1. Log the mismatch detail
          debugLog(
            `ProcessFinder: Strict ID mismatch. PID:${info.pid} has '${info.workspaceId}', expected: [${expectedIds.join(", ")}]`,
          );

          // 2. Loose Matching (Fallback): Ignore separators (._-) and case
          // This handles cases where our normalization logic still differs slightly from the server
          const normalizeLoose = (id: string) =>
            id.replace(/[._-]/g, "").toLowerCase();
          const looseMatch = expectedIds.some(
            (eid) => normalizeLoose(eid) === normalizeLoose(info.workspaceId!),
          );

          if (looseMatch) {
            warnLog(
              `ProcessFinder: Loosely matched PID ${info.pid} (Actual: ${info.workspaceId}) despite strict mismatch.`,
            );
            // Proceed to verify/connect despite the strict mismatch
          } else {
            debugLog(
              `ProcessFinder: Skipping PID ${info.pid} - belongs to a different workspace (${info.workspaceId})`,
            );
            this.skippedForWorkspace++;
            continue;
          }
        }

        // Skip if already verified in earlier priority levels
        if (verifiedPids.has(info.pid)) {
          continue;
        }
        verifiedPids.add(info.pid);

        const result = await this.verifyAndConnect(info);
        if (result) {
          debugLog(
            `ProcessFinder: Connection successful for generic PID ${info.pid} after verification.`,
          );
          return result;
        }
      }

      // Set appropriate failureReason based on what happened (only if not already set by verifyAndConnect)
      if (!this.failureReason) {
        if (
          this.skippedForWorkspace > 0 &&
          this.skippedForWorkspace === infos.length
        ) {
          // All candidates were skipped due to workspace mismatch
          this.failureReason = "workspace_mismatch";
          debugLog(
            `ProcessFinder: All ${this.skippedForWorkspace} candidates rejected due to workspace ID mismatch. Expected: [${expectedIds.join(", ")}]`,
          );
        }
        // Note: If verifyAndConnect was called and failed, it already set failureReason to 'no_port' or 'auth_failed'
      }

      return null;
    } catch (e: unknown) {
      errorLog(
        "ProcessFinder: tryDetect unexpected error",
        e instanceof Error ? e : String(e),
      );
      return null;
    }
  }

  /**
   * Run one process scan command and record its outcome for the diagnostic report
   */
  private async runScanStep(
    label: string,
    run: () => Promise<ExecOutcome>,
  ): Promise<ExecOutcome> {
    try {
      const result = await run();
      this.scanSteps.push(formatExecOutcome(label, result));
      return result;
    } catch (e) {
      // Unix scans pipe through grep, which exits 1 when nothing matches: an empty result, not a failure.
      // stderr is not checked because ps may print warnings there (e.g. "screen size is bogus").
      const failure = e as { code?: number | string; stdout?: string };
      if (this.strategy instanceof UnixStrategy && failure.code === 1 && !failure.stdout?.trim()) {
        this.scanSteps.push(`${label}: no matching process`);
        return { stdout: "", stderr: "" };
      }
      this.scanSteps.push(formatExecOutcome(label, null, e));
      throw e;
    }
  }

  /**
   * Helper: Verify connectivity and return server info
   */
  private async verifyAndConnect(
    info: ProcessInfo,
  ): Promise<LanguageServerInfo | null> {
    // Get all candidate ports
    let ports = await this.getListeningPorts(info.pid);
    this.portsFromNetstat = ports.length;

    // Store token preview for diagnostics (first 8 chars)
    this.tokenPreview = info.csrfToken.substring(0, 8);

    // If we have a fixed port from cmdline, ensure it's tried even if not found by OS tools
    if (info.extensionPort > 0 && !ports.includes(info.extensionPort)) {
      ports = [info.extensionPort, ...ports];
      this.portsFromCmdline = 1;
    }

    // Prefer the hub discovery file's HTTPS port when present so we connect directly over TLS
    if (info.httpsPort && info.httpsPort > 0) {
      ports = [info.httpsPort, ...ports.filter((p) => p !== info.httpsPort)];
    }

    const working = await this.findWorkingPort(
      info.pid,
      ports,
      info.csrfToken,
      info.extensionPort,
    );
    if (!working) {
      const hasAuthFailure = this.attemptDetails.some(
        (a) =>
          a.pid === info.pid && (a.statusCode === 401 || a.statusCode === 403),
      );
      this.failureReason = hasAuthFailure ? "auth_failed" : "no_port";
      return null;
    }

    return {
      port: working.port,
      csrfToken: info.csrfToken,
      ...(working.host ? { host: working.host } : {}),
    };
  }

  private async getParentPid(pid: number): Promise<number | null> {
    try {
      if (process.platform === "win32") {
        const cmd = `powershell -NoProfile -Command "(Get-CimInstance Win32_Process -Filter \\"ProcessId=${pid}\\").ParentProcessId"`;
        const { stdout } = await this.execute(cmd);
        const ppid = parseInt(stdout.trim(), 10);
        return isNaN(ppid) ? null : ppid;
      } else {
        // Unix (macOS / Linux)
        // -o ppid=: Output PPID column only, no header
        const cmd = `ps -o ppid= -p ${pid}`;
        const { stdout } = await this.execute(cmd);
        const ppid = parseInt(stdout.trim(), 10);
        return isNaN(ppid) ? null : ppid;
      }
    } catch {
      return null;
    }
  }

  private async getListeningPorts(pid: number): Promise<number[]> {
    try {
      // Ensure port command is detected on Linux (dynamic command selection)
      if (this.strategy instanceof UnixStrategy) {
        await this.strategy.detectAvailablePortCommand();
      }

      const cmd = this.strategy.getPortListCommand(pid);
      const { stdout } = await this.execute(cmd);
      return this.strategy.parseListeningPorts(stdout, pid);
    } catch {
      return [];
    }
  }

  private async findWorkingPort(
    pid: number,
    ports: number[],
    csrfToken: string,
    cmdlinePort?: number,
  ): Promise<{ port: number; host?: string } | null> {
    for (const port of ports) {
      // 1. Try localhost first (standard for Windows, macOS, and WSL Mirrored)
      let result = await this.testPort("127.0.0.1", port, csrfToken);
      const portSource =
        cmdlinePort && port === cmdlinePort ? "cmdline" : "netstat";

      // Record first attempt
      this.attemptDetails.push({
        pid,
        port,
        hostname: "127.0.0.1",
        statusCode: result.statusCode,
        error: result.error,
        protocol: result.protocol,
        portSource,
      });

      if (result.success) {
        this.protocolUsed = result.protocol;
        return { port };
      }

      // 2. If localhost failed and we are in WSL, try the Host IP (for NAT mode)
      if (isWsl()) {
        const hostIp = getWslHostIp();
        if (hostIp && hostIp !== "127.0.0.1") {
          debugLog(
            `ProcessFinder: WSL detected, trying Host IP: ${hostIp}:${port}`,
          );
          result = await this.testPort(hostIp, port, csrfToken);

          // Record WSL specific attempt
          this.attemptDetails.push({
            pid,
            port,
            hostname: hostIp,
            statusCode: result.statusCode,
            error: result.error ? `${result.error} (WSL Host IP)` : undefined,
            protocol: result.protocol,
            portSource,
          });

          if (result.success) {
            this.protocolUsed = result.protocol;
            return { port, host: hostIp };
          }
        }
      }
    }
    return null;
  }

  /**
   * Execute system command (Protected for testing)
   */
  protected async execute(
    command: string,
    timeoutMs = 8000,
  ): Promise<{ stdout: string; stderr: string }> {
    // Increased timeout from 3000ms to 8000ms to handle:
    // 1. PowerShell cold start (~2s on some systems)
    // 2. WMI query time (~0.5s)
    // 3. VS Code extension host overhead
    // Reference: Issue #46 - Windows with non-English locale hit timeout
    return execAsync(command, { timeout: timeoutMs });
  }

  /** Wait between retries (Protected for testing) */
  protected sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  /**
   * Execute command with PowerShell warm-up handling (Windows only)
   * First timeout gets a free retry after 3s warm-up period
   */
  private async executeWithPowershellWarmup(
    command: string,
  ): Promise<{ stdout: string; stderr: string }> {
    try {
      return await this.execute(command);
    } catch (e) {
      const error = e instanceof Error ? e : new Error(String(e));
      const errorMsg = error.message.toLowerCase();
      const execErr = e as { killed?: boolean; signal?: string; code?: string | number };

      // PowerShell warm-up: First timeout on Windows gets a free retry
      if (process.platform === "win32" && !this.powershellTimeoutRetried) {
        const isTimeout =
          errorMsg.includes("timeout") ||
          errorMsg.includes("timed out") ||
          errorMsg.includes("etimedout") ||
          execErr.code === "ETIMEDOUT" ||
          (execErr.killed === true && execErr.signal === "SIGTERM");

        if (isTimeout) {
          warnLog(
            "ProcessFinder: PowerShell command timed out (likely cold start), warming up...",
          );
          this.powershellTimeoutRetried = true;

          // Wait 3 seconds for PowerShell to warm up
          await this.sleep(3000);

          // Retry with longer timeout
          debugLog("ProcessFinder: Retrying after PowerShell warm-up...");
          return this.execute(command, 10000);
        }
      }

      // Re-throw for other errors or if warm-up already attempted
      throw e;
    }
  }

  /**
   * Test if port is accessible (supports HTTPS → HTTP automatic fallback)
   */
  protected async testPort(
    hostname: string,
    port: number,
    csrfToken: string,
  ): Promise<{
    success: boolean;
    statusCode: number;
    protocol: "https" | "http";
    error?: string;
  }> {
    return verifyServerGateway(hostname, port, csrfToken);
  }
}
