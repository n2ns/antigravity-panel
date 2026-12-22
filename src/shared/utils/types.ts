/**
 * Common type definitions
 * Centralized management of all core interfaces to avoid type scattering
 */

// ==================== Quota Related ====================

/**
 * Quota information for a single model
 */
export interface ModelQuotaInfo {
  /** Model display name */
  label: string;
  /** Model ID */
  modelId: string;
  /** Remaining quota percentage (0-100) */
  remainingPercentage: number;
  /** Whether quota is exhausted */
  isExhausted: boolean;
  /** Reset time */
  resetTime: Date;
  /** True when the server sent an invalid resetTime and `resetTime` is a synthetic fallback */
  resetTimeIsFallback?: boolean;
  /** Time until reset description */
  timeUntilReset: string;
}

/**
 * Official bucket limit of one quota pool, from a RetrieveUserQuotaSummary bucket
 */
export interface QuotaBucketInfo {
  /** Server bucket ID, e.g. "gemini-weekly" or "gemini-5h" */
  bucketId: string;
  /** Quota window: "weekly", "5h", etc. */
  window?: 'weekly' | '5h' | string;
  /** Remaining quota percentage (0-100) */
  remainingPercentage: number;
  /** Reset time; absent when the server value was missing or invalid */
  resetTime?: Date;
  /** True when the server marks this bucket as inactive (e.g. 5h bucket after weekly limit is reached) */
  disabled?: boolean;
}

/**
 * Official weekly limit of one quota pool, from a RetrieveUserQuotaSummary bucket
 */
export type WeeklyLimitInfo = QuotaBucketInfo;

/**
 * Prompt Credits information
 */
export interface PromptCreditsInfo {
  /** Available credits */
  available: number;
  /** Monthly total credits */
  monthly: number;
  /** Used percentage (0-100) */
  usedPercentage: number;
  /** Remaining percentage (0-100) */
  remainingPercentage: number;
}

/**
 * Flow Credits information (for complex operations)
 */
export interface FlowCreditsInfo {
  /** Available flow credits */
  available: number;
  /** Monthly total flow credits */
  monthly: number;
  /** Used percentage (0-100) */
  usedPercentage: number;
  /** Remaining percentage (0-100) */
  remainingPercentage: number;
}

export interface UserCredit {
  creditType: string;
  creditAmount: string;
}

/**
 * Combined Token Usage information for display
 */
export interface TokenUsageInfo {
  /** Prompt credits usage */
  promptCredits?: PromptCreditsInfo;
  /** Flow credits usage */
  flowCredits?: FlowCreditsInfo;
  /** Total available credits */
  totalAvailable: number;
  /** Total monthly credits */
  totalMonthly: number;
  /** Overall remaining percentage */
  overallRemainingPercentage: number;
  /** User tier credits (like GOOGLE_ONE_AI) */
  userCredits?: UserCredit[];
}

/**
 * Quota snapshot (quota state at a specific moment)
 */
export interface QuotaSnapshot {
  /** Snapshot timestamp */
  timestamp: Date;
  /** Prompt Credits information */
  promptCredits?: PromptCreditsInfo;
  /** Flow Credits information */
  flowCredits?: FlowCreditsInfo;
  /** Combined token usage info */
  tokenUsage?: TokenUsageInfo;
  /** User subscription information */
  userInfo?: UserInfo;
  /** Quota information for each model */
  models: ModelQuotaInfo[];
  /** Official weekly limits; absent when the server does not provide the quota summary */
  weeklyLimits?: WeeklyLimitInfo[];
  /** Official 5-hour limits; absent when the server does not provide the quota summary */
  fiveHourLimits?: QuotaBucketInfo[];
  /** True when the summary request failed (not merely unsupported) and no recent buckets were available */
  summaryFailed?: boolean;
}

/**
 * User subscription information
 */
export interface UserInfo {
  /** User display name */
  name?: string;
  /** User email */
  email?: string;
  /** Subscription tier name (e.g., "Pro", "Individual", "Enterprise") */
  tier?: string;
  /** Plan name */
  planName?: string;
}

// ==================== Process Detection Related ====================

/**
 * Language Server connection information
 */
export interface LanguageServerInfo {
  /** API port (HTTPS) */
  port: number;
  /** CSRF authentication token */
  csrfToken: string;
  /** Host that answered during discovery when it is not localhost (WSL NAT host IP) */
  host?: string;
}

/**
 * Detailed information about a single communication attempt (for diagnostics)
 */
export interface CommunicationAttempt {
  pid: number;
  port: number;
  hostname: string;
  statusCode: number;
  error?: string;
  /** Protocol used: 'https' or 'http' */
  protocol?: 'https' | 'http';
  /** Where the port was discovered from */
  portSource?: 'cmdline' | 'netstat';
}

/**
 * Process detection options
 */
export interface DetectOptions {
  /** Maximum number of attempts (default 5) */
  attempts?: number;
  /** Base delay time in ms (default 1500) */
  baseDelay?: number;
  /** Whether to enable verbose logging */
  verbose?: boolean;
  /** Whether to skip ambient (signature-based) rescue discovery */
  skipAmbientDiscovery?: boolean;
}

/**
 * Process information parsed from command line
 */
export interface ProcessInfo {
  /** Process ID */
  pid: number;
  /** Parent Process ID (Optional, for ancestry matching) */
  ppid?: number;
  /** HTTP extension port */
  extensionPort: number;
  /** HTTPS port advertised in the hub discovery file (when available) */
  httpsPort?: number;
  /** CSRF authentication token */
  csrfToken: string;
  /** Workspace ID from command line */
  workspaceId?: string;
}

/**
 * Platform strategy interface
 */
export interface PlatformStrategy {
  /** Get process list command for every accepted backend process name */
  getProcessListCommand(processNames: string[]): string;
  /** Parse process information */
  parseProcessInfo(stdout: string): ProcessInfo[] | null;
  /** Get port list command */
  getPortListCommand(pid: number): string;
  /** Parse listening ports for a specific process */
  /** Parse listening ports for a specific process */
  parseListeningPorts(stdout: string, pid: number): number[];
  /** Get process list by keyword (fallback detection strategy) */
  getProcessListByKeywordCommand?(keyword: string): string;
  /** Get fallback process list command (e.g. wmic/tasklist for Windows) + parser type hint */
  getFallbackProcessListCommand?(): string;
  /** Get diagnostic command to list related processes */
  getDiagnosticCommand(): string;
  /** Get a non-PowerShell process list to cross-check an empty diagnostic result (e.g. tasklist) */
  getProcessCrossCheckCommand?(): string;
  /** Get a command that reports whether the process query API itself fails (e.g. CIM errors) */
  getProcessQueryProbeCommand?(): string;
  /** Get troubleshooting tips for the platform */
  getTroubleshootingTips(): string[];
}

// ==================== Cache Related ====================

/**
 * Brain task information
 */
export interface BrainTask {
  /** Task ID */
  id: string;
  /** Task label/title */
  label: string;
  /** Task directory path */
  path: string;
  /** Task size (bytes) */
  size: number;
  /** Creation timestamp (ms) */
  createdAt: number;
}

/**
 * Code context information
 */
export interface CodeContext {
  id: string;
  name: string;
  size: number;
  /** Most recent mtime across all files in the context group (epoch ms) */
  lastModified?: number;
}

/**
 * Cache information summary
 */
export interface CacheInfo {
  /** brain directory size */
  brainSize: number;
  /** conversations directory size */
  conversationsSize: number;
  /** Total size */
  totalSize: number;
  /** brain task list */
  brainTasks: BrainTask[];
  /** code context list */
  codeContexts: CodeContext[];
}

// ==================== Configuration Related ====================

/**
 * Extension configuration
 */
export interface TfaConfig {
  // ===== 1. Dashboard Settings =====
  /** Quota visualization style in sidebar */
  "dashboard.gaugeStyle": "semi-arc" | "classic-donut";
  /** Quota visualization mode */
  "dashboard.viewMode": "groups" | "models";
  /** Primary quota window shown on pool gauges */
  "dashboard.primaryQuotaWindow": "5h" | "weekly";
  /** History chart display time range (minutes), default 90 */
  "dashboard.historyRange": number;
  /** Polling interval (seconds), minimum value 30 */
  "dashboard.refreshRate": number;
  /** Whether to show GPT quota (GPT shares quota with Claude) */
  "dashboard.includeSecondaryModels": boolean;
  /** Whether to show the user info card in sidebar */
  "dashboard.showUserInfoCard": boolean;
  /** Whether to show the optional Prompt/Flow credit rows */
  "dashboard.showCreditsCard": boolean;
  /** UI Scale factor (0.8 - 2.0), default 1.0 */
  "dashboard.uiScale": number;
  /** Whether to show the 7-day local usage estimate card */
  "dashboard.showWeeklyCard": boolean;

  // ===== 2. Status Bar Settings =====
  /** Whether to show quota in status bar */
  "status.showQuota": boolean;
  /** Whether to show cache size in status bar */
  "status.showCache": boolean;
  /** Whether to show user credits (e.g. Google One AI) in status bar */
  "status.showCredits": boolean;
  /** Quota window shown in status bar text */
  "status.quotaWindow": "5h" | "weekly" | "both";
  /** Status bar warning threshold (%) */
  "status.warningThreshold": number;
  /** Status bar critical threshold (%) */
  "status.criticalThreshold": number;
  /** Status bar scope */
  "status.scope": "primary" | "all";
  /** Quota pool IDs to hide from the status bar and tooltip */
  "status.hiddenPools": string[];

  // ===== Context Settings =====
  /** Context window usage percentage that triggers the once-per-conversation warning */
  "context.warningThreshold": number;

  // ===== 3. Cache Settings =====
  /** Whether to auto-clean cache */
  "cache.autoClean": boolean;
  /** Number of newest tasks to keep during auto-clean */
  "cache.autoCleanKeepCount": number;
  /** Cache check interval (seconds), minimum 30 */
  "cache.scanInterval": number;
  /** Cache warning threshold (MB) */
  "cache.warningSize": number;
  /** Hide empty folders in tree views */
  "cache.hideEmptyFolders": boolean;

  // ===== 4. System & Maintenance Settings =====
  /** Custom server hostname for quota metrics (advanced users only) */
  "system.serverHost": string;
  /** Custom API path for quota metrics (advanced users only) */
  "system.apiPath": string;
  /** Whether to enable debug mode */
  "system.debugMode": boolean;
  /** Whether to auto-accept AI steps */
  "system.autoAccept": boolean;
  /** Auto-accept check interval (milliseconds) */
  "system.autoAcceptInterval": number;
  /** Whether auto-accept may also accept terminal commands */
  "system.autoAcceptTerminal": boolean;
  /** Whether to show a notification when a quota reset is detected */
  "system.notifyOnQuotaReset": boolean;
  /** Whether to warn about abnormal quota drain (offline or idle consumption) */
  "system.notifyOnAbnormalDrain": boolean;
}

// ==================== Callback Types ====================

/**
 * Quota update callback
 */
export type QuotaUpdateCallback = (snapshot: QuotaSnapshot) => void;

/**
 * Error callback
 */
export type ErrorCallback = (error: Error) => void;
