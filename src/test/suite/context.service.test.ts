import * as assert from 'assert';
import * as sinon from 'sinon';
import * as httpClient from '../../shared/utils/http_client';
import { ContextService } from '../../model/services/context.service';
import { ConfigManager, IConfigReader } from '../../shared/config/config_manager';

const reader: IConfigReader = { get: <T>(_key: string, defaultValue: T) => defaultValue };

type Responses = Record<string, { statusCode: number; data: unknown } | Error>;

/** ContextService with the HTTP layer replaced by canned responses */
class TestContextService extends ContextService {
    calls: { method: string; body: Record<string, unknown> }[] = [];
    constructor(public responses: Responses) {
        super(new ConfigManager(reader));
    }
    protected async request<T>(method: string, body: object) {
        this.calls.push({ method, body: body as Record<string, unknown> });
        const cascadeId = (body as { cascadeId?: string }).cascadeId;
        const response = (cascadeId && this.responses[`${method}:${cascadeId}`]) || this.responses[method];
        if (response instanceof Error) throw response;
        return { ...response, data: response.data as T, protocol: 'http' as const };
    }
}

const summary = (overrides: Record<string, unknown> = {}) => ({
    summary: 'Fix tests',
    stepCount: 10,
    status: 'CASCADE_RUN_STATUS_RUNNING',
    lastModifiedTime: '2026-10-03T08:41:11.752744111Z',
    trajectoryType: 'CORTEX_TRAJECTORY_TYPE_CASCADE',
    ...overrides
});

const call = (used: number | string | undefined, extra: Record<string, unknown> = {}) => ({
    chatModel: {
        responseModel: 'gemini-3.8-flash',
        chatStartMetadata: {
            checkpointIndex: -1,
            contextWindowMetadata: { estimatedTokensUsed: used, maxContextTokens: 256000 },
            ...extra
        }
    }
});

function createService(responses: Responses) {
    const service = new TestContextService(responses);
    service.setServerInfo({ port: 1234, csrfToken: 'token' });
    return service;
}

suite('ContextService Test Suite', () => {
    test('should return null before the server is known', async () => {
        const service = new TestContextService({});
        assert.strictEqual(await service.fetchContext(), null);
        assert.strictEqual(service.calls.length, 0);
    });

    test('should read the latest call of the most recently modified conversation', async () => {
        const service = createService({
            GetAllCascadeTrajectories: { statusCode: 200, data: { trajectorySummaries: {
                old: summary({ status: 'CASCADE_RUN_STATUS_IDLE', lastModifiedTime: '2026-10-03T07:00:00Z' }),
                current: summary(),
                subagent: summary({ lastModifiedTime: '2026-10-03T09:00:00Z', trajectoryType: 'CORTEX_TRAJECTORY_TYPE_BROWSER' })
            } } },
            GetCascadeTrajectoryGeneratorMetadata: { statusCode: 200, data: { generatorMetadata: [
                call(1000),
                call(37190),
                { chatModel: { responseModel: 'intent-model' } }
            ] } }
        });

        assert.deepStrictEqual(await service.fetchContext(), {
            cascadeId: 'current', title: 'Fix tests', stepCount: 10, running: true,
            usedTokens: 37190, maxTokens: 256000, model: 'gemini-3.8-flash', checkpointIndex: -1, truncated: false
        });
        assert.strictEqual(service.calls[1].body.cascadeId, 'current');
    });

    test('should map omitted protobuf fields and string numbers', async () => {
        const service = createService({
            GetAllCascadeTrajectories: { statusCode: 200, data: { trajectorySummaries: {
                c: { lastModifiedTime: '2026-10-03T08:00:00Z' }
            } } },
            GetCascadeTrajectoryGeneratorMetadata: { statusCode: 200, data: { generatorMetadata: [{
                chatModel: { chatStartMetadata: { contextWindowMetadata: {
                    estimatedTokensUsed: '255780', maxContextTokens: '256000', truncationReason: 'TRUNCATION_REASON_MAX_TOKEN_LIMIT'
                } } }
            }] } }
        });

        assert.deepStrictEqual(await service.fetchContext(), {
            cascadeId: 'c', title: '', stepCount: 0, running: false,
            usedTokens: 255780, maxTokens: 256000, model: '', checkpointIndex: 0, truncated: true
        });
    });

    test('should not report less than the prompt actually sent', async () => {
        const firstCall = createService({
            GetAllCascadeTrajectories: { statusCode: 200, data: { trajectorySummaries: { c: summary() } } },
            GetCascadeTrajectoryGeneratorMetadata: { statusCode: 200, data: { generatorMetadata: [{
                chatModel: { ...call(147).chatModel, usage: { inputTokens: '21199' } }
            }] } }
        });
        assert.strictEqual((await firstCall.fetchContext())?.usedTokens, 21199, 'The first-call estimate misses the system prompt');

        const later = createService({
            GetAllCascadeTrajectories: { statusCode: 200, data: { trajectorySummaries: { c: summary() } } },
            GetCascadeTrajectoryGeneratorMetadata: { statusCode: 200, data: { generatorMetadata: [{
                chatModel: { ...call(51114).chatModel, usage: { inputTokens: '16201', cacheReadTokens: '28557' } }
            }] } }
        });
        assert.strictEqual((await later.fetchContext())?.usedTokens, 51114, 'Later calls keep the server estimate that drives compression');
    });

    test('should fetch the metadata again only when the step count changes', async () => {
        const responses: Responses = {
            GetAllCascadeTrajectories: { statusCode: 200, data: { trajectorySummaries: { c: summary() } } },
            GetCascadeTrajectoryGeneratorMetadata: { statusCode: 200, data: { generatorMetadata: [call(1000)] } }
        };
        const service = createService(responses);
        await service.fetchContext();

        responses.GetAllCascadeTrajectories = { statusCode: 200, data: { trajectorySummaries: {
            c: summary({ status: 'CASCADE_RUN_STATUS_IDLE' })
        } } };
        const idle = await service.fetchContext();
        assert.strictEqual(idle?.running, false);
        assert.strictEqual(service.calls.filter(c => c.method === 'GetCascadeTrajectoryGeneratorMetadata').length, 1);

        responses.GetAllCascadeTrajectories = { statusCode: 200, data: { trajectorySummaries: { c: summary({ stepCount: 12 }) } } };
        responses.GetCascadeTrajectoryGeneratorMetadata = { statusCode: 200, data: { generatorMetadata: [call(31115, { checkpointIndex: 1 })] } };
        const compressed = await service.fetchContext();
        assert.strictEqual(compressed?.usedTokens, 31115);
        assert.strictEqual(compressed?.checkpointIndex, 1);
        assert.strictEqual(service.calls.filter(c => c.method === 'GetCascadeTrajectoryGeneratorMetadata').length, 2);

        // A new server forgets the cached conversation
        service.setServerInfo({ port: 5678, csrfToken: 'other' });
        await service.fetchContext();
        assert.strictEqual(service.calls.filter(c => c.method === 'GetCascadeTrajectoryGeneratorMetadata').length, 3);
    });

    test('should return null without a conversation, a context window, or a successful request', async () => {
        const empty = createService({ GetAllCascadeTrajectories: { statusCode: 200, data: {} } });
        assert.strictEqual(await empty.fetchContext(), null);

        const noWindow = createService({
            GetAllCascadeTrajectories: { statusCode: 200, data: { trajectorySummaries: { c: summary() } } },
            GetCascadeTrajectoryGeneratorMetadata: { statusCode: 200, data: { generatorMetadata: [call(5, { contextWindowMetadata: { maxContextTokens: 0 } })] } }
        });
        assert.strictEqual(await noWindow.fetchContext(), null);

        const httpError = createService({ GetAllCascadeTrajectories: { statusCode: 500, data: {} } });
        assert.strictEqual(await httpError.fetchContext(), null);

        const metadataError = createService({
            GetAllCascadeTrajectories: { statusCode: 200, data: { trajectorySummaries: { c: summary() } } },
            GetCascadeTrajectoryGeneratorMetadata: { statusCode: 404, data: {} }
        });
        assert.strictEqual(await metadataError.fetchContext(), null);

        const thrown = createService({ GetAllCascadeTrajectories: new Error('ECONNREFUSED') });
        assert.strictEqual(await thrown.fetchContext(), null);
    });

    test('should prefer top-level conversation as primary and list subagents and parallel running agents', async () => {
        const responses: Responses = {
            GetAllCascadeTrajectories: {
                statusCode: 200,
                data: {
                    trajectorySummaries: {
                        'primary-conv': summary({ summary: 'Main task', stepCount: 20, lastModifiedTime: '2026-10-03T08:40:00Z' }),
                        'sub-active': summary({
                            summary: '',
                            stepCount: 5,
                            status: 'CASCADE_RUN_STATUS_RUNNING',
                            lastModifiedTime: '2026-10-03T08:45:00Z',
                            trajectoryMetadata: {
                                parentConversationId: 'primary-conv',
                                rootConversationId: 'primary-conv',
                                nestingDepth: 1,
                                subagentSpec: { typeName: 'research', role: 'Code Reviewer' }
                            }
                        }),
                        'sub-killed': summary({
                            summary: '',
                            stepCount: 3,
                            killed: true,
                            status: 'CASCADE_RUN_STATUS_IDLE',
                            lastModifiedTime: '2026-10-03T08:44:00Z',
                            trajectoryMetadata: {
                                parentConversationId: 'primary-conv',
                                rootConversationId: 'primary-conv',
                                nestingDepth: 1,
                                subagentSpec: { typeName: 'research', role: 'Killed Reviewer' }
                            }
                        }),
                        'parallel-running': summary({
                            summary: 'Parallel Bugfix',
                            stepCount: 8,
                            status: 'CASCADE_RUN_STATUS_RUNNING',
                            lastModifiedTime: '2026-10-03T08:30:00Z'
                        }),
                        'other-idle': summary({
                            summary: 'Old Idle Task',
                            stepCount: 15,
                            status: 'CASCADE_RUN_STATUS_IDLE',
                            lastModifiedTime: '2026-10-03T08:20:00Z'
                        })
                    }
                }
            },
            'GetCascadeTrajectoryGeneratorMetadata:primary-conv': {
                statusCode: 200,
                data: { generatorMetadata: [call(120000)] }
            },
            'GetCascadeTrajectoryGeneratorMetadata:sub-active': {
                statusCode: 200,
                data: { generatorMetadata: [call(45000)] }
            },
            'GetCascadeTrajectoryGeneratorMetadata:parallel-running': {
                statusCode: 200,
                data: { generatorMetadata: [call(80000)] }
            }
        };

        const service = createService(responses);
        const result = await service.fetchContext();

        assert.strictEqual(result?.cascadeId, 'primary-conv');
        assert.strictEqual(result?.usedTokens, 120000);
        assert.strictEqual(result?.agents?.length, 2);
        assert.deepStrictEqual(result?.agents?.map(a => [a.cascadeId, a.label, a.isSubagent, a.usedTokens]), [
            ['sub-active', 'Code Reviewer', true, 45000],
            ['parallel-running', 'Parallel Bugfix', false, 80000]
        ]);

        // Unchanged stepCounts hit per-cascade cache without re-fetching metadata
        await service.fetchContext();
        assert.strictEqual(service.calls.filter(c => c.method === 'GetCascadeTrajectoryGeneratorMetadata').length, 3);

        // Increasing only subagent stepCount re-fetches only the subagent
        (responses.GetAllCascadeTrajectories as { statusCode: number; data: any }).data.trajectorySummaries['sub-active'].stepCount = 6;
        responses['GetCascadeTrajectoryGeneratorMetadata:sub-active'] = {
            statusCode: 200,
            data: { generatorMetadata: [call(64000)] }
        };
        const updated = await service.fetchContext();
        assert.strictEqual(updated?.agents?.[0].usedTokens, 64000);
        assert.strictEqual(service.calls.filter(c => c.method === 'GetCascadeTrajectoryGeneratorMetadata').length, 4);
    });

    test('should isolate metadata failures on subagents without dropping primary context', async () => {
        const service = createService({
            GetAllCascadeTrajectories: {
                statusCode: 200,
                data: {
                    trajectorySummaries: {
                        'primary-conv': summary({ summary: 'Main task', stepCount: 10 }),
                        'sub-broken': summary({
                            summary: '',
                            stepCount: 2,
                            trajectoryMetadata: {
                                parentConversationId: 'primary-conv',
                                rootConversationId: 'primary-conv',
                                nestingDepth: 1,
                                subagentSpec: { role: 'Broken Subagent' }
                            }
                        })
                    }
                }
            },
            'GetCascadeTrajectoryGeneratorMetadata:primary-conv': {
                statusCode: 200,
                data: { generatorMetadata: [call(25000)] }
            },
            'GetCascadeTrajectoryGeneratorMetadata:sub-broken': new Error('ECONNRESET')
        });

        const result = await service.fetchContext();
        assert.strictEqual(result?.cascadeId, 'primary-conv');
        assert.strictEqual(result?.usedTokens, 25000);
        assert.strictEqual(result?.agents, undefined);
    });

    test('should cap agents at 6, order running before idle, resolve label fallbacks, and prune vanished cache entries', async () => {
        const summaries: Record<string, unknown> = {
            primary: summary({ summary: 'Main', stepCount: 1, lastModifiedTime: '2026-10-03T10:00:00Z' }),
            'sub-idle-old': summary({
                summary: '',
                stepCount: 1,
                status: 'CASCADE_RUN_STATUS_IDLE',
                lastModifiedTime: '2026-10-03T09:01:00Z',
                trajectoryMetadata: {
                    parentConversationId: 'primary',
                    rootConversationId: 'primary',
                    nestingDepth: 1,
                    agentScript: { name: 'planner-script' }
                }
            }),
            'sub-idle-new': summary({
                summary: '',
                stepCount: 1,
                status: 'CASCADE_RUN_STATUS_IDLE',
                lastModifiedTime: '2026-10-03T09:05:00Z',
                trajectoryMetadata: {
                    parentConversationId: 'primary',
                    rootConversationId: 'primary',
                    nestingDepth: 1,
                    subagentSpec: { typeName: 'research' }
                }
            }),
            'sub-run-1': summary({
                summary: '',
                stepCount: 1,
                status: 'CASCADE_RUN_STATUS_RUNNING',
                lastModifiedTime: '2026-10-03T09:02:00Z',
                trajectoryMetadata: {
                    parentConversationId: 'primary',
                    rootConversationId: 'primary',
                    nestingDepth: 1,
                    subagentSpec: { role: 'Reviewer' }
                }
            }),
            'sub-run-2': summary({
                summary: 'Custom Title',
                stepCount: 1,
                status: 'CASCADE_RUN_STATUS_RUNNING',
                lastModifiedTime: '2026-10-03T09:04:00Z',
                trajectoryMetadata: {
                    parentConversationId: 'primary',
                    rootConversationId: 'primary',
                    nestingDepth: 1
                }
            }),
            '12345678-fallback': summary({
                summary: '',
                stepCount: 1,
                status: 'CASCADE_RUN_STATUS_RUNNING',
                lastModifiedTime: '2026-10-03T09:03:00Z',
                trajectoryMetadata: {
                    parentConversationId: 'primary',
                    rootConversationId: 'primary',
                    nestingDepth: 1
                }
            }),
            'par-run-1': summary({
                summary: 'Parallel 1',
                stepCount: 1,
                status: 'CASCADE_RUN_STATUS_RUNNING',
                lastModifiedTime: '2026-10-03T09:06:00Z'
            }),
            'sub-idle-drop': summary({
                summary: 'Dropped Oldest Idle',
                stepCount: 1,
                status: 'CASCADE_RUN_STATUS_IDLE',
                lastModifiedTime: '2026-10-03T09:00:00Z',
                trajectoryMetadata: {
                    parentConversationId: 'primary',
                    rootConversationId: 'primary',
                    nestingDepth: 1
                }
            })
        };

        const responses: Responses = {
            GetAllCascadeTrajectories: { statusCode: 200, data: { trajectorySummaries: summaries } },
            GetCascadeTrajectoryGeneratorMetadata: { statusCode: 200, data: { generatorMetadata: [call(10000)] } }
        };
        const service = createService(responses);
        const first = await service.fetchContext();

        assert.strictEqual(first?.agents?.length, 6);
        assert.deepStrictEqual(first?.agents?.map(a => [a.cascadeId, a.label]), [
            ['par-run-1', 'Parallel 1'],
            ['sub-run-2', 'Custom Title'],
            ['12345678-fallback', '12345678'],
            ['sub-run-1', 'Reviewer'],
            ['sub-idle-new', 'research'],
            ['sub-idle-old', 'planner-script']
        ]);

        // Remove sub-run-1 so its cache entry is pruned, then re-add with the same stepCount -> must re-fetch
        const savedSub = summaries['sub-run-1'];
        delete summaries['sub-run-1'];
        await service.fetchContext();

        const callsBeforeReadd = service.calls.filter(c => c.method === 'GetCascadeTrajectoryGeneratorMetadata').length;
        summaries['sub-run-1'] = savedSub;
        await service.fetchContext();
        const callsAfterReadd = service.calls.filter(c => c.method === 'GetCascadeTrajectoryGeneratorMetadata').length;
        assert.strictEqual(callsAfterReadd, callsBeforeReadd + 1, 'pruned trajectory must be re-fetched when it reappears');
    });
});

suite('ContextService request host', () => {
    teardown(() => sinon.restore());

    test('should use the host found during discovery, else the configured host', async () => {
        const hosts: string[] = [];
        sinon.stub(httpClient, 'httpRequest').callsFake(async (options) => {
            hosts.push(options.hostname);
            return { statusCode: 200, data: {} as never, protocol: 'http' };
        });
        const service = new ContextService(new ConfigManager(reader));
        const request = (s: ContextService) =>
            (s as unknown as { request(method: string, body: object): Promise<unknown> }).request('M', {});

        service.setServerInfo({ port: 1234, csrfToken: 'token', host: '172.28.16.1' });
        await request(service);
        service.setServerInfo({ port: 1234, csrfToken: 'token' });
        await request(service);

        assert.deepStrictEqual(hosts, ['172.28.16.1', '127.0.0.1']);
    });
});
