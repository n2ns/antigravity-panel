import {
    verifyServerGateway,
    getPortListCommand,
    parseAntigravityProcess,
    listAllHubDiscoveryEntries,
    type HubDiscoveryDeps,
    defaultHubDiscoveryDeps,
} from "./detection_utils";
import { exec } from "child_process";
import { promisify } from "util";
import {
    ProcessInfo,
    LanguageServerInfo,
} from "../utils/types";
import { debugLog, infoLog, errorLog } from "../utils/logger";
import { isWsl, getWslHostIp } from "../utils/wsl";

const spawnShell = promisify(exec);

/**
 * Parses PID-scoped listening-port output from the platform commands used by
 * AmbientDiscovery.
 */
export function parseAmbientListeningPorts(
    raw: string,
    platform: string,
    pid: number,
): number[] {
    const ports = new Set<number>();

    for (const line of raw.split(/\r?\n/)) {
        let port = 0;

        if (platform === "win32") {
            const match = line.match(
                /^\s*TCP\s+(?:127\.0\.0\.1|0\.0\.0\.0|\[::1?\]|\[::ffff:127\.0\.0\.1\]):(\d+)\s+(?:0\.0\.0\.0:0|\[::\]:0)\s+\S+\s+(\d+)\s*$/i,
            );
            if (match?.[1] && parseInt(match[2], 10) === pid) {
                port = parseInt(match[1], 10);
            }
        } else {
            const hostPattern = "(?:\\*|[\\d.]+(?:%[^\\s:]+)?|\\[[\\da-f:.]+(?:%[^\\s\\]]+)?\\](?:%[^\\s:]+)?|[\\da-f:.]+(?:%[^\\s:]+)?)";
            const ssMatch = line.match(
                new RegExp(`^\\s*LISTEN\\s+\\S+\\s+\\S+\\s+${hostPattern}:(\\d+)\\b`, "i"),
            );
            const ssPids = [...line.matchAll(/\bpid=(\d+),/gi)]
                .map((match) => parseInt(match[1], 10));

            const lsofMatch = line.match(
                new RegExp(`\\b(?:TCP|UDP)\\s+${hostPattern}:(\\d+)\\s+\\(LISTEN\\)`, "i"),
            );
            const lsofPid = parseInt(line.trim().split(/\s+/)[1], 10);

            const netstatMatch = line.match(
                new RegExp(`^\\s*tcp\\S*\\s+\\S+\\s+\\S+\\s+${hostPattern}:(\\d+)\\s+\\S+\\s+LISTEN\\s+(\\d+)\\/\\S+`, "i"),
            );

            if (ssMatch?.[1] && ssPids.includes(pid)) {
                port = parseInt(ssMatch[1], 10);
            } else if (lsofMatch?.[1] && lsofPid === pid) {
                port = parseInt(lsofMatch[1], 10);
            } else if (
                netstatMatch?.[1]
                && parseInt(netstatMatch[2], 10) === pid
            ) {
                port = parseInt(netstatMatch[1], 10);
            }
        }

        if (port > 0 && port <= 65535) {
            ports.add(port);
        }
    }

    return [...ports];
}

function normalizeLooseWorkspaceId(id: string): string {
    return id.replace(/[._-]/g, "").toLowerCase();
}

function matchesExpectedWorkspace(candidateWs: string, expectedIds: string[]): boolean {
    if (expectedIds.includes(candidateWs)) {
        return true;
    }
    const candidateLoose = normalizeLooseWorkspaceId(candidateWs);
    return expectedIds.some((eid) => normalizeLooseWorkspaceId(eid) === candidateLoose);
}

/**
 * AmbientDiscovery: A standalone, signature-based discovery layer.
 * This class is decoupled from the main Strategy pattern to provide
 * a secondary, independent detection mechanism.
 */
export class AmbientDiscovery {
    constructor(private hubDeps: HubDiscoveryDeps = defaultHubDiscoveryDeps) {
        debugLog("AmbientDiscovery: Initialized.");
    }

    /**
     * Initiates a wide-spectrum search for processes containing the Antigravity signature,
     * falling back to hub discovery files if process listing yields nothing.
     * When `expectedWorkspaceIds` is provided, candidates belonging to other workspaces are skipped.
     */
    public async executeDiscovery(expectedWorkspaceIds: string[] = []): Promise<LanguageServerInfo | null> {
        infoLog("AmbientDiscovery: Starting signature-based detection...");

        try {
            const candidates = await this.locateBySignature();
            const rejectedPids = new Set<number>();
            const eligible: ProcessInfo[] = [];

            if (expectedWorkspaceIds.length > 0) {
                for (const candidate of candidates) {
                    if (!candidate.workspaceId || matchesExpectedWorkspace(candidate.workspaceId, expectedWorkspaceIds)) {
                        eligible.push(candidate);
                    } else {
                        rejectedPids.add(candidate.pid);
                    }
                }
                eligible.sort((a, b) => Number(Boolean(b.workspaceId)) - Number(Boolean(a.workspaceId)));
            } else {
                eligible.push(...candidates);
            }

            for (const candidate of eligible) {
                const connection = await this.probeAndEstablish(candidate);
                if (connection) {
                    return connection;
                }
            }

            if (expectedWorkspaceIds.length > 0 && candidates.length > 0 && eligible.length === 0) {
                debugLog("AmbientDiscovery: Skipping hub discovery file fallback because all live processes belong to other workspaces.");
                return null;
            }

            const hubCandidates = this.locateFromHubFiles();
            for (const candidate of hubCandidates) {
                if (candidate.pid !== undefined && rejectedPids.has(candidate.pid)) {
                    continue;
                }
                const connection = await this.probeCandidatePorts(
                    [candidate.httpsPort, candidate.httpPort].filter(
                        (p): p is number => typeof p === "number" && p > 0,
                    ),
                    candidate.csrfToken,
                );
                if (connection) {
                    return connection;
                }
            }
        } catch (e) {
            errorLog("AmbientDiscovery: Fatal error in discovery", e instanceof Error ? e : String(e));
        }

        return null;
    }

    private locateFromHubFiles() {
        return listAllHubDiscoveryEntries(this.hubDeps);
    }

    private async locateBySignature(): Promise<ProcessInfo[]> {
        const signature = "app_data_dir";
        let shellCmd: string;

        if (process.platform === "win32") {
            const psScript = `
        [Console]::OutputEncoding = [System.Text.Encoding]::UTF8;
        $sign = '${signature}';
        $pList = Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -match $sign } -ErrorAction SilentlyContinue;
        if ($pList) { @($pList) | Select-Object ProcessId,ParentProcessId,CommandLine | ConvertTo-Json -Compress } else { '[]' }
      `.replace(/\n\s+/g, " ").trim();
            shellCmd = `chcp 65001 >nul && powershell -ExecutionPolicy Bypass -NoProfile -Command "${psScript}"`;
        } else {
            shellCmd = `ps -A -ww -o pid,ppid,args | grep "${signature}" | grep -v grep`;
        }

        try {
            const { stdout } = await spawnShell(shellCmd, { timeout: 15000 });
            return this.parseOutput(stdout);
        } catch {
            return [];
        }
    }

    private parseOutput(raw: string): ProcessInfo[] {
        const findings: ProcessInfo[] = [];

        if (process.platform === "win32") {
            try {
                const data = JSON.parse(raw.trim());
                const entries = Array.isArray(data) ? data : [data];
                for (const entry of entries) {
                    const info = this.extractDetails(entry.CommandLine || "", entry.ProcessId, entry.ParentProcessId);
                    if (info) findings.push(info);
                }
            } catch {
                debugLog("AmbientDiscovery: Windows JSON payload parsing failed");
            }
        } else {
            const rows = raw.trim().split("\n");
            for (const row of rows) {
                const match = row.trim().match(/^(\d+)\s+(\d+)\s+(.+)$/);
                if (match) {
                    const info = this.extractDetails(match[3], parseInt(match[1], 10), parseInt(match[2], 10));
                    if (info) findings.push(info);
                }
            }
        }
        return findings;
    }

    private extractDetails(cmd: string, pid: number, ppid: number): ProcessInfo | null {
        return parseAntigravityProcess(cmd, pid, ppid || 0, this.hubDeps);
    }

    private async probeAndEstablish(meta: ProcessInfo): Promise<LanguageServerInfo | null> {
        const osPorts = await this.lookupPorts(meta.pid);
        const ports: number[] = [];
        for (const p of [meta.httpsPort, meta.extensionPort, ...osPorts]) {
            if (p && p > 0 && !ports.includes(p)) {
                ports.push(p);
            }
        }
        if (ports.length === 0) return null;

        return this.probeCandidatePorts(ports, meta.csrfToken);
    }

    private async probeCandidatePorts(
        ports: number[],
        csrfToken: string,
    ): Promise<LanguageServerInfo | null> {
        for (const port of ports) {
            const auth = await verifyServerGateway("127.0.0.1", port, csrfToken);
            if (auth.success) return { port, csrfToken };

            if (isWsl()) {
                const ip = getWslHostIp();
                if (ip && ip !== "127.0.0.1") {
                    const authWsl = await verifyServerGateway(ip, port, csrfToken);
                    if (authWsl.success) return { port, csrfToken, host: ip };
                }
            }
        }
        return null;
    }

    private async lookupPorts(pid: number): Promise<number[]> {
        const cmd = getPortListCommand(pid, process.platform);

        try {
            const { stdout } = await spawnShell(cmd, { timeout: 5000 });
            return parseAmbientListeningPorts(stdout, process.platform, pid);
        } catch {
            return [];
        }
    }
}
