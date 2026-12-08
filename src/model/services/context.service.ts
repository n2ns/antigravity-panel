/**
 * ContextService: reads the context window of the current conversation
 *
 * The Language Server lists conversations (cascades) with GetAllCascadeTrajectories
 * and reports, for every model call of a conversation, its context window in
 * GetCascadeTrajectoryGeneratorMetadata (chatModel.chatStartMetadata). The
 * metadata grows with the conversation, so it is fetched only when the step
 * count of the current conversation changes.
 */

import { httpRequest } from '../../shared/utils/http_client';
import { debugLog } from '../../shared/utils/logger';
import type { AgentContextSummary, ConversationContext, IContextService } from './interfaces';
import type { ConfigManager } from '../../shared/config/config_manager';
import type { LanguageServerInfo } from '../types/entities';

const HTTP_TIMEOUT_MS = 12000;
const SERVICE_PATH = '/exa.language_server_pb.LanguageServerService/';
const CASCADE_TYPE = 'CORTEX_TRAJECTORY_TYPE_CASCADE';
const RUNNING_STATUS = 'CASCADE_RUN_STATUS_RUNNING';
const MAX_EXTRA_AGENTS = 6;

const REQUEST_METADATA = {
    metadata: {
        ideName: 'antigravity',
        extensionName: 'antigravity',
        locale: 'en',
    },
};

interface ServerTrajectoryMetadata {
    parentConversationId?: string;
    rootConversationId?: string;
    nestingDepth?: number;
    subagentSpec?: {
        typeName?: string;
        role?: string;
    };
    agentScript?: {
        name?: string;
    };
}

interface ServerTrajectorySummary {
    summary?: string;
    stepCount?: number;
    status?: string;
    lastModifiedTime?: string;
    trajectoryType?: string;
    killed?: boolean;
    trajectoryMetadata?: ServerTrajectoryMetadata;
}

interface ServerTrajectoriesResponse {
    trajectorySummaries?: Record<string, ServerTrajectorySummary>;
}

interface ServerGeneratorMetadataResponse {
    generatorMetadata?: Array<{
        chatModel?: {
            responseModel?: string;
            usage?: {
                inputTokens?: number | string;
                cacheReadTokens?: number | string;
            };
            chatStartMetadata?: {
                checkpointIndex?: number;
                contextWindowMetadata?: {
                    estimatedTokensUsed?: number | string;
                    maxContextTokens?: number | string;
                    truncationReason?: string;
                };
            };
        };
    }>;
}

type WindowSnapshot = Pick<ConversationContext, 'usedTokens' | 'maxTokens' | 'model' | 'checkpointIndex' | 'truncated'>;

export class ContextService implements IContextService {
    private serverInfo: LanguageServerInfo | null = null;
    private windowCache = new Map<string, { stepCount: number; window: WindowSnapshot }>();

    constructor(private readonly configManager: ConfigManager) { }

    setServerInfo(info: LanguageServerInfo): void {
        this.serverInfo = info;
        this.windowCache.clear();
    }

    async fetchContext(): Promise<ConversationContext | null> {
        if (!this.serverInfo) return null;
        try {
            const list = await this.request<ServerTrajectoriesResponse>('GetAllCascadeTrajectories', REQUEST_METADATA);
            if (list.statusCode !== 200) {
                debugLog(`Conversation list unavailable (HTTP ${list.statusCode})`);
                return null;
            }
            const summaries = list.data?.trajectorySummaries ?? {};
            for (const cachedId of this.windowCache.keys()) {
                if (!(cachedId in summaries)) {
                    this.windowCache.delete(cachedId);
                }
            }

            const current = ContextService.pickCurrent(summaries);
            if (!current) return null;
            const [cascadeId, summary] = current;
            // Missing numbers are zero (protobuf omitempty)
            const stepCount = Number(summary.stepCount ?? 0);
            const running = summary.status === RUNNING_STATUS;
            const title = summary.summary ?? '';

            const primaryWindow = await this.fetchWindow(cascadeId, stepCount, true);
            if (!primaryWindow) return null;

            const extraTrajectories = ContextService.pickAgents(summaries, cascadeId);
            const agentResults = await Promise.all(
                extraTrajectories.map(async ([agentId, agentSummary]): Promise<AgentContextSummary | null> => {
                    const agentSteps = Number(agentSummary.stepCount ?? 0);
                    const agentWindow = await this.fetchWindow(agentId, agentSteps, false);
                    if (!agentWindow || !(agentWindow.maxTokens > 0)) return null;
                    const parentCascadeId = agentSummary.trajectoryMetadata?.parentConversationId;
                    return {
                        cascadeId: agentId,
                        label: ContextService.agentLabel(agentId, agentSummary),
                        isSubagent: ContextService.isSubagent(agentSummary),
                        ...(parentCascadeId ? { parentCascadeId } : {}),
                        running: agentSummary.status === RUNNING_STATUS,
                        ...agentWindow,
                    };
                })
            );
            const agents = agentResults.filter((a): a is AgentContextSummary => a !== null);

            return {
                cascadeId,
                title,
                stepCount,
                running,
                ...primaryWindow,
                ...(agents.length > 0 ? { agents } : {}),
            };
        } catch (e) {
            debugLog(`Conversation context request failed: ${e instanceof Error ? e.message : String(e)}`);
            return null;
        }
    }

    private async fetchWindow(cascadeId: string, stepCount: number, propagateFailure: boolean): Promise<WindowSnapshot | null> {
        const cached = this.windowCache.get(cascadeId);
        if (cached && cached.stepCount === stepCount) {
            return cached.window;
        }
        try {
            const metadata = await this.request<ServerGeneratorMetadataResponse>(
                'GetCascadeTrajectoryGeneratorMetadata', { ...REQUEST_METADATA, cascadeId });
            if (metadata.statusCode !== 200) {
                debugLog(`Conversation metadata unavailable (HTTP ${metadata.statusCode})`);
                return null;
            }
            const latest = ContextService.latestWindow(metadata.data);
            if (!latest) return null;
            this.windowCache.set(cascadeId, { stepCount, window: latest });
            return latest;
        } catch (e) {
            if (propagateFailure) throw e;
            debugLog(`Agent context metadata failed for ${cascadeId}: ${e instanceof Error ? e.message : String(e)}`);
            return null;
        }
    }

    private static isSubagent(summary: ServerTrajectorySummary): boolean {
        return Boolean(summary.trajectoryMetadata?.parentConversationId)
            || (summary.trajectoryMetadata?.nestingDepth ?? 0) > 0;
    }

    private static agentLabel(cascadeId: string, summary: ServerTrajectorySummary): string {
        return summary.trajectoryMetadata?.subagentSpec?.role
            || summary.summary
            || summary.trajectoryMetadata?.agentScript?.name
            || summary.trajectoryMetadata?.subagentSpec?.typeName
            || cascadeId.slice(0, 8);
    }

    /** The most recently modified top-level conversation (falls back to any cascade only if none exist) */
    private static pickCurrent(summaries: Record<string, ServerTrajectorySummary>): [string, ServerTrajectorySummary] | null {
        const cascades = Object.entries(summaries).filter(([, summary]) => {
            const type = summary.trajectoryType;
            return type === undefined || type === CASCADE_TYPE;
        });
        if (cascades.length === 0) return null;

        const topLevel = cascades.filter(([, summary]) => !ContextService.isSubagent(summary));
        const pool = topLevel.length > 0 ? topLevel : cascades;
        let best: [string, ServerTrajectorySummary] = pool[0];
        let bestModified = Date.parse(best[1].lastModifiedTime ?? '') || 0;
        for (let i = 1; i < pool.length; i++) {
            const modified = Date.parse(pool[i][1].lastModifiedTime ?? '') || 0;
            if (modified > bestModified) {
                best = pool[i];
                bestModified = modified;
            }
        }
        return best;
    }

    /** Subagents of the active conversation plus other parallel running conversations */
    private static pickAgents(
        summaries: Record<string, ServerTrajectorySummary>,
        primaryId: string
    ): [string, ServerTrajectorySummary][] {
        const candidates = Object.entries(summaries).filter(([id, summary]) => {
            if (id === primaryId || summary.killed) return false;
            const type = summary.trajectoryType;
            if (type !== undefined && type !== CASCADE_TYPE) return false;
            const meta = summary.trajectoryMetadata;
            const belongsToPrimary = meta?.rootConversationId === primaryId || meta?.parentConversationId === primaryId;
            const isParallelRunning = !ContextService.isSubagent(summary) && summary.status === RUNNING_STATUS;
            return belongsToPrimary || isParallelRunning;
        });

        candidates.sort(([, a], [, b]) => {
            const aRun = a.status === RUNNING_STATUS ? 1 : 0;
            const bRun = b.status === RUNNING_STATUS ? 1 : 0;
            if (bRun !== aRun) return bRun - aRun;
            return (Date.parse(b.lastModifiedTime ?? '') || 0) - (Date.parse(a.lastModifiedTime ?? '') || 0);
        });

        return candidates.slice(0, MAX_EXTRA_AGENTS);
    }

    /** Context window of the last model call that reports one */
    private static latestWindow(data: ServerGeneratorMetadataResponse | undefined):
        Pick<ConversationContext, 'usedTokens' | 'maxTokens' | 'model' | 'checkpointIndex' | 'truncated'> | null {
        const calls = data?.generatorMetadata ?? [];
        for (let i = calls.length - 1; i >= 0; i--) {
            const start = calls[i].chatModel?.chatStartMetadata;
            const window = start?.contextWindowMetadata;
            const maxTokens = Number(window?.maxContextTokens ?? 0);
            if (!window || !(maxTokens > 0)) continue;
            // The server estimate is what triggers compression, but for the first
            // call of a conversation it misses the system prompt (e.g. 147 against
            // 21199 tokens sent), so never report less than the prompt actually sent.
            const usage = calls[i].chatModel?.usage;
            const estimated = ContextService.toCount(window.estimatedTokensUsed);
            const sent = ContextService.toCount(usage?.inputTokens) + ContextService.toCount(usage?.cacheReadTokens);
            return {
                usedTokens: Math.max(estimated, sent),
                maxTokens,
                model: calls[i].chatModel?.responseModel ?? '',
                checkpointIndex: Number(start?.checkpointIndex ?? 0),
                truncated: Boolean(window.truncationReason),
            };
        }
        return null;
    }

    /** Missing (protobuf omitempty), string or invalid counts as a non-negative number */
    private static toCount(value: number | string | undefined): number {
        const count = Number(value ?? 0);
        return Number.isFinite(count) ? Math.max(0, count) : 0;
    }

    protected async request<T>(method: string, body: object) {
        const info = this.serverInfo!;
        return httpRequest<T>({
            hostname: info.host || this.configManager.getConfig()["system.serverHost"],
            port: info.port,
            path: SERVICE_PATH + method,
            method: 'POST',
            headers: {
                'Connect-Protocol-Version': '1',
                'X-Codeium-Csrf-Token': info.csrfToken,
            },
            body: JSON.stringify(body),
            timeout: HTTP_TIMEOUT_MS,
            allowFallback: true,
        });
    }
}
