/**
 * QuotaService: Handles quota API calls to Antigravity Language Server
 * 
 * Implements IQuotaService interface for dependency injection.
 * Supports automatic HTTPS → HTTP fallback with retry mechanism.
 */

import { retry } from '../../shared/utils/retry';
import { formatTimeUntilReset } from '../../shared/utils/format';
import { httpRequest } from '../../shared/utils/http_client';
import { debugLog, logQuotaParseError, warnLog } from '../../shared/utils/logger';
import type { IQuotaService } from './interfaces';
import type { ConfigManager } from '../../shared/config/config_manager';
import type {
    ModelQuotaInfo,
    PromptCreditsInfo,
    FlowCreditsInfo,
    TokenUsageInfo,
    QuotaSnapshot,
    QuotaBucketInfo,
    QuotaUpdateCallback,
    ErrorCallback,
    LanguageServerInfo,
    UserInfo,
    UserCredit,
} from '../types/entities';

/** HTTP request timeout for Language Server API calls */
const HTTP_TIMEOUT_MS = 12000;

/** Per-group weekly and 5-hour limits, as shown in the IDE's Settings → Models */
const QUOTA_SUMMARY_PATH = '/exa.language_server_pb.LanguageServerService/RetrieveUserQuotaSummary';

/** How long the last quota summary stands in for a failed request */
const SUMMARY_REUSE_MS = 10 * 60_000;

const REQUEST_METADATA = {
    metadata: {
        ideName: 'antigravity',
        extensionName: 'antigravity',
        locale: 'en',
    },
};

/**
 * QuotaService implementation
 */
export class QuotaService implements IQuotaService {
    private serverInfo: LanguageServerInfo | null = null;
    /** Last quota summary of the current server */
    private lastSummary: { buckets: QuotaBucketInfo[]; at: number } | null = null;
    private configManager: ConfigManager;
    private updateCallback?: QuotaUpdateCallback;
    private errorCallback?: ErrorCallback;

    // Tracks parsing or protocol errors
    public parsingError: string | null = null;

    constructor(configManager: ConfigManager) {
        this.configManager = configManager;
    }

    /**
     * Set server info after detection
     */
    setServerInfo(info: LanguageServerInfo): void {
        this.serverInfo = info;
        this.lastSummary = null;
    }

    /**
     * Set quota update callback
     */
    onUpdate(callback: QuotaUpdateCallback): void {
        this.updateCallback = callback;
    }

    /**
     * Set error callback
     */
    onError(callback: ErrorCallback): void {
        this.errorCallback = callback;
    }

    /**
     * Fetch quota data (with automatic retry)
     */
    async fetchQuota(): Promise<QuotaSnapshot | null> {
        this.parsingError = null; // Reset
        if (!this.serverInfo) {
            warnLog("Cannot fetch quota: server info not available. Try restarting the IDE or running diagnostics.");
            return null;
        }

        let snapshot: QuotaSnapshot | null;
        try {
            snapshot = await retry(() => this.doFetchQuota(), {
                attempts: 2,
                baseDelay: 1000,
                backoff: 'fixed',
            });
        } catch (error) {
            const err = error instanceof Error ? error : new Error(String(error));
            this.errorCallback?.(err);
            return null;
        }

        // A failing consumer must not turn a successful fetch into a fetch error
        if (snapshot) {
            try {
                this.updateCallback?.(snapshot);
            } catch (callbackError) {
                warnLog(`Quota update callback failed: ${callbackError instanceof Error ? callbackError.message : String(callbackError)}`);
            }
        }
        return snapshot;
    }

    /**
     * Single quota fetch (no retry)
     */
    private async doFetchQuota(): Promise<QuotaSnapshot | null> {
        this.parsingError = null; // Each attempt reports only its own error
        const config = this.configManager.getConfig();
        const apiPath = config["system.apiPath"];

        const response = await this.request<ServerUserStatusResponse>(apiPath, REQUEST_METADATA);

        if (response.statusCode === 401 || response.statusCode === 403) {
            this.parsingError = `AUTH_FAILED_${response.statusCode}`;
            return null;
        }

        const data = response.data;
        if (!data || !data.userStatus) {
            this.parsingError = response.statusCode !== 200
                ? `HTTP_ERROR_${response.statusCode}`
                : 'Invalid Response Structure';
            logQuotaParseError(this.parsingError, data);
            return null;
        }

        let snapshot: QuotaSnapshot;
        try {
            snapshot = this.parseResponse(data);
        } catch (e) {
            this.parsingError = 'Response Parsing Failed';
            logQuotaParseError(this.parsingError, data);
            throw e;
        }

        const server = this.serverInfo;
        let summaryBuckets = await this.fetchSummaryBuckets();
        if (summaryBuckets === 'failed') {
            // The model rows may carry the weekly value, so keep the recent buckets over one failure
            const last = this.lastSummary;
            summaryBuckets = last && Date.now() - last.at <= SUMMARY_REUSE_MS ? last.buckets : undefined;
            if (!summaryBuckets) snapshot.summaryFailed = true;
        } else if (server === this.serverInfo) {
            this.lastSummary = summaryBuckets ? { buckets: summaryBuckets, at: Date.now() } : null;
        }
        if (summaryBuckets) {
            snapshot.weeklyLimits = summaryBuckets.filter(b => b.window === 'weekly');
            snapshot.fiveHourLimits = summaryBuckets.filter(b => b.window === '5h');
        }
        return snapshot;
    }

    /**
     * Fetch official quota summary buckets (both weekly and 5-hour limits). Optional data:
     * older servers lack this RPC (undefined), and a failed request ('failed') never fails the quota fetch.
     */
    private async fetchSummaryBuckets(): Promise<QuotaBucketInfo[] | 'failed' | undefined> {
        try {
            const response = await this.request<ServerQuotaSummaryResponse>(QUOTA_SUMMARY_PATH, REQUEST_METADATA);
            const groups = response.data?.response?.groups;
            if (response.statusCode !== 200 || !Array.isArray(groups)) {
                debugLog(`Quota summary unavailable (HTTP ${response.statusCode})`);
                const temporary = response.statusCode === 429
                    || (response.statusCode >= 500 && response.statusCode !== 501);
                return temporary ? 'failed' : undefined;
            }

            const limits: QuotaBucketInfo[] = [];
            for (const bucket of groups.flatMap(group => group.buckets ?? [])) {
                if (typeof bucket.bucketId !== 'string') continue;
                if (bucket.window !== 'weekly' && bucket.window !== '5h') continue;
                // remainingFraction and remainingAmount are alternatives; an amount alone has no percentage
                if (bucket.remainingFraction === undefined && bucket.remainingAmount !== undefined) continue;
                const resetTime = new Date(bucket.resetTime ?? '');
                limits.push({
                    bucketId: bucket.bucketId,
                    window: bucket.window,
                    // The server omits a zero fraction (protobuf omitempty)
                    remainingPercentage: this.clampUnitFraction(bucket.remainingFraction ?? 0) * 100,
                    resetTime: Number.isNaN(resetTime.getTime()) ? undefined : resetTime,
                    ...(bucket.disabled ? { disabled: true } : {}),
                });
            }
            return limits;
        } catch (e) {
            debugLog(`Quota summary request failed: ${e instanceof Error ? e.message : String(e)}`);
            return 'failed';
        }
    }

    /**
     * Send request (supports HTTPS → HTTP automatic fallback)
     */
    protected async request<T>(path: string, body: object): Promise<import('../../shared/utils/http_client').HttpResponse<T>> {
        if (!this.serverInfo) {
            throw new Error("Server info not set");
        }

        const config = this.configManager.getConfig();
        const host = this.serverInfo.host || config["system.serverHost"];

        const response = await httpRequest<T>({
            hostname: host,
            port: this.serverInfo.port,
            path,
            method: 'POST',
            headers: {
                'Connect-Protocol-Version': '1',
                'X-Codeium-Csrf-Token': this.serverInfo.csrfToken,
            },
            body: JSON.stringify(body),
            timeout: HTTP_TIMEOUT_MS,
            allowFallback: true,
        });

        return response;
    }

    private parseResponse(data: ServerUserStatusResponse): QuotaSnapshot {
        const userStatus = data.userStatus;
        const planInfo = userStatus.planStatus?.planInfo;
        const planStatus = userStatus.planStatus;
        // The server omits zero numbers (protobuf omitempty): a present plan with
        // no available credits field means zero credits left.
        const availableCredits = planStatus ? (planStatus.availablePromptCredits ?? 0) : undefined;
        const availableFlowCredits = planStatus && planInfo?.monthlyFlowCredits !== undefined
            ? (planStatus.availableFlowCredits ?? 0)
            : undefined;
        const userTier = userStatus.userTier;

        // Parse Prompt Credits
        let promptCredits: PromptCreditsInfo | undefined;
        if (planInfo && availableCredits !== undefined) {
            const monthly = this.toFiniteNumber(planInfo.monthlyPromptCredits);
            const rawAvailable = this.toFiniteNumber(availableCredits);
            if (monthly !== undefined && rawAvailable !== undefined && monthly > 0) {
                const available = Math.max(0, rawAvailable);
                promptCredits = {
                    available,
                    monthly,
                    usedPercentage: this.clampPercentage(((monthly - available) / monthly) * 100),
                    remainingPercentage: this.clampPercentage((available / monthly) * 100),
                };
            }
        }

        // Parse Flow Credits
        let flowCredits: FlowCreditsInfo | undefined;
        if (planInfo?.monthlyFlowCredits && availableFlowCredits !== undefined) {
            const monthly = this.toFiniteNumber(planInfo.monthlyFlowCredits);
            const rawAvailable = this.toFiniteNumber(availableFlowCredits);
            if (monthly !== undefined && rawAvailable !== undefined && monthly > 0) {
                const available = Math.max(0, rawAvailable);
                flowCredits = {
                    available,
                    monthly,
                    usedPercentage: this.clampPercentage(((monthly - available) / monthly) * 100),
                    remainingPercentage: this.clampPercentage((available / monthly) * 100),
                };
            }
        }

        // Build combined token usage info
        let tokenUsage: TokenUsageInfo | undefined;
        const credits: UserCredit[] = (userTier?.availableCredits || []).map((c) => {
            let amount = '0';
            if (typeof c.creditAmount === 'number' && Number.isFinite(c.creditAmount)) {
                amount = String(c.creditAmount);
            } else if (typeof c.creditAmount === 'string') {
                const trimmedAmount = c.creditAmount.trim();
                if (trimmedAmount !== '' && Number.isFinite(Number(trimmedAmount))) {
                    amount = trimmedAmount;
                }
            }

            const creditType = typeof c.creditType === 'string' && c.creditType.trim() !== ''
                ? c.creditType
                : 'UNKNOWN';

            return {
                ...c,
                creditType,
                creditAmount: amount,
            };
        });
        if (promptCredits || flowCredits || credits.length > 0) {
            const totalAvailable = (promptCredits?.available || 0) + (flowCredits?.available || 0);
            const totalMonthly = (promptCredits?.monthly || 0) + (flowCredits?.monthly || 0);
            tokenUsage = {
                promptCredits,
                flowCredits,
                totalAvailable,
                totalMonthly,
                overallRemainingPercentage: totalMonthly > 0 ? this.clampPercentage((totalAvailable / totalMonthly) * 100) : 0,
                userCredits: credits,
            };
        }

        // Extract user subscription info
        const tier = userTier?.name || planInfo?.teamsTier;
        const userInfo: UserInfo | undefined =
            userStatus.name || userStatus.email || tier || planInfo?.planName
                ? {
                    name: userStatus.name,
                    email: userStatus.email,
                    tier,
                    planName: planInfo?.planName,
                }
                : undefined;

        const rawModels = userStatus.cascadeModelConfigData?.clientModelConfigs || [];
        const models: ModelQuotaInfo[] = rawModels
            .filter((m: RawModelConfig) => m.quotaInfo && !m.disabled)
            .map((m: RawModelConfig) => {
                const now = new Date();
                // null would parse as the 1970 epoch; treat it like a missing value
                let resetTime = new Date(m.quotaInfo!.resetTime ?? '');

                // Handle invalid resetTime - use 24h from now as fallback, but flag it
                // so the UI shows N/A instead of a fake countdown and no refresh timer
                // is scheduled against it.
                let resetTimeIsFallback = false;
                if (Number.isNaN(resetTime.getTime())) {
                    warnLog(`Invalid resetTime for model ${m.label}: ${m.quotaInfo!.resetTime}`);
                    resetTime = new Date(now.getTime() + 24 * 60 * 60 * 1000);
                    resetTimeIsFallback = true;
                }

                const diff = resetTime.getTime() - now.getTime();
                const remainingFraction = this.clampUnitFraction(m.quotaInfo!.remainingFraction ?? 0);

                return {
                    label: m.label,
                    modelId: m.modelOrAlias?.model || 'unknown',
                    remainingPercentage: remainingFraction * 100,
                    isExhausted: remainingFraction === 0,
                    resetTime,
                    resetTimeIsFallback,
                    timeUntilReset: resetTimeIsFallback ? 'N/A' : formatTimeUntilReset(diff),
                };
            });

        return { timestamp: new Date(), promptCredits, flowCredits, tokenUsage, userInfo, models };
    }

    private toFiniteNumber(value: unknown): number | undefined {
        const parsed = Number(value);
        return Number.isFinite(parsed) ? parsed : undefined;
    }

    private clampPercentage(value: number): number {
        if (!Number.isFinite(value)) return 0;
        return Math.min(100, Math.max(0, value));
    }

    private clampUnitFraction(value: unknown): number {
        const parsed = this.toFiniteNumber(value);
        if (parsed === undefined) return 0;
        return Math.min(1, Math.max(0, parsed));
    }

}

// Server Response Types (internal)
interface RawModelConfig {
    label: string;
    modelOrAlias?: { model: string };
    /** Set for models the plan cannot use; their quotaInfo is empty */
    disabled?: boolean;
    quotaInfo?: {
        remainingFraction?: number;
        resetTime?: string | null;
    };
}

interface ServerQuotaSummaryResponse {
    response?: {
        groups?: {
            buckets?: {
                bucketId?: string;
                window?: string;
                remainingFraction?: number;
                remainingAmount?: unknown;
                resetTime?: string;
                disabled?: boolean;
            }[];
        }[];
    };
}

interface RawUserCredit {
    creditType?: unknown;
    creditAmount?: unknown;
    [key: string]: unknown;
}

interface ServerUserStatusResponse {
    userStatus: {
        name?: string;
        email?: string;
        userTier?: {
            name?: string;
            availableCredits?: RawUserCredit[];
        };
        planStatus?: {
            planInfo: {
                monthlyPromptCredits: number;
                monthlyFlowCredits?: number;
                planName?: string;
                teamsTier?: string;
            };
            availablePromptCredits?: number;
            availableFlowCredits?: number;
        };
        cascadeModelConfigData?: {
            clientModelConfigs: RawModelConfig[];
        };
    };
}
