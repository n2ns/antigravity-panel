import * as vscode from 'vscode';
import { IAutomationService, AutomationStatus } from './interfaces';
import { Scheduler } from '../../shared/utils/scheduler';
import { infoLog, errorLog } from '../../shared/utils/logger';

/**
 * AutomationService: Auto-Accept through the IDE's own accept commands
 *
 * Accept commands are discovered at runtime (IDs changed between IDE 1.x and
 * 2.x), so only registered commands are called.
 *
 * Terminal commands are never approved: the IDE has its own permission
 * settings and sandbox for them, and a command call cannot see their text.
 */
export class AutomationService implements IAutomationService, vscode.Disposable {
    private scheduler: Scheduler;
    private readonly taskName = 'autoAccept';
    private _enabled = false;
    private runGeneration = 0;

    // Command discovery state
    private availableCommands: string[] | null = null;
    private commandsCheckedAt = 0;
    private static readonly COMMAND_REFRESH_MS = 60_000;

    // Agent-scoped command candidates that cannot approve a terminal command.
    // Generic IDE approval commands stay out of scope because they are not limited
    // to Agent actions. Every command that can approve a terminal command is
    // excluded: terminalCommand.accept, terminalCommand.run, terminal.accept,
    // command.accept (may also approve a pending terminal command) and the 1.x
    // agent.acceptAgentStep / acceptAllAgentSteps (a generic step accept can
    // approve a pending terminal step).
    private static readonly ACCEPT_COMMAND_CANDIDATES = [
        'antigravity.prioritized.agentAcceptAllInFile',
    ];

    // Runtime status, observed only
    private status: AutomationStatus = AutomationService.initialStatus(false);
    private statusListeners: ((status: AutomationStatus) => void)[] = [];

    constructor() {
        this.scheduler = new Scheduler({
            onError: (_name, err) => {
                errorLog(`Automation error: ${err}`);
            }
        });

        this.scheduler.register({
            name: this.taskName,
            interval: 800,
            execute: async () => {
                if (!this._enabled) return;
                await this.performCommandAccept(this.runGeneration);
            },
            immediate: false
        });
    }

    private isRunActive(generation: number): boolean {
        return this._enabled && generation === this.runGeneration;
    }

    /**
     * Resolve which accept commands are actually registered in this IDE build.
     * Re-checked periodically because commands may register after activation.
     */
    private async resolveAcceptCommands(generation: number): Promise<string[]> {
        const now = Date.now();
        if (this.availableCommands !== null && now - this.commandsCheckedAt < AutomationService.COMMAND_REFRESH_MS) {
            return this.availableCommands;
        }
        try {
            const all = new Set(await vscode.commands.getCommands(true));
            const found = AutomationService.ACCEPT_COMMAND_CANDIDATES.filter(id => all.has(id));
            if (!this.isRunActive(generation)) return [];
            if (found.join(',') !== (this.availableCommands ?? []).join(',')) {
                infoLog(`Automation: accept commands available: [${found.join(', ') || 'none'}]`);
            }
            this.availableCommands = found;
        } catch {
            if (!this.isRunActive(generation)) return [];
            this.availableCommands = this.availableCommands ?? [];
        }
        this.updateStatus({ commandCount: this.availableCommands.length });
        this.commandsCheckedAt = now; // also on failure, so a broken getCommands isn't re-polled every tick
        return this.availableCommands;
    }

    /**
     * Call the IDE's registered accept commands
     */
    private async performCommandAccept(generation: number) {
        const commandIds = await this.resolveAcceptCommands(generation);
        for (const id of commandIds) {
            if (!this.isRunActive(generation)) return;
            try {
                await vscode.commands.executeCommand(id);
            } catch { /* no pending item for this command */ }
        }
    }

    private static initialStatus(running: boolean): AutomationStatus {
        return { running, commandCount: null };
    }

    private updateStatus(patch: Partial<AutomationStatus>): void {
        const next = { ...this.status, ...patch };
        if (JSON.stringify(next) === JSON.stringify(this.status)) return;
        this.status = next;
        for (const listener of this.statusListeners) {
            try { listener(next); } catch (err) { errorLog('Automation status listener failed', err); }
        }
    }

    getStatus(): AutomationStatus {
        return this.status;
    }

    onStatusChange(callback: (status: AutomationStatus) => void): void {
        this.statusListeners.push(callback);
    }

    start(): void {
        if (this._enabled) return;
        this._enabled = true;
        this.runGeneration++;
        this.availableCommands = null; // rediscover commands on each start
        this.updateStatus(AutomationService.initialStatus(true));
        this.scheduler.start(this.taskName);
        infoLog("Automation: Auto-accept enabled");
    }

    stop(): void {
        if (!this._enabled) return;
        this._enabled = false;
        this.runGeneration++;
        this.scheduler.stop(this.taskName);
        this.updateStatus(AutomationService.initialStatus(false));
        infoLog("Automation: Auto-accept disabled");
    }

    updateInterval(ms: number): void {
        this.scheduler.updateInterval(this.taskName, ms);
    }

    dispose(): void {
        this._enabled = false;
        this.runGeneration++;
        this.scheduler.dispose();
    }
}
