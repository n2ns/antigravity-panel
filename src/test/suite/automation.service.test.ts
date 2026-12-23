import * as assert from 'assert';
import * as sinon from 'sinon';
import * as vscode from 'vscode';
import { AutomationService } from '../../model/services/automation.service';
import type { AutomationStatus } from '../../model/services/interfaces';
import { Scheduler } from '../../shared/utils/scheduler';

suite('AutomationService Test Suite', () => {
    let service: AutomationService;
    let sandbox: sinon.SinonSandbox;
    let schedulerMock: sinon.SinonMock;
    let commandsStub: sinon.SinonStub;

    setup(() => {
        sandbox = sinon.createSandbox();
        commandsStub = sandbox.stub(vscode.commands, 'executeCommand').resolves();
        service = new AutomationService();
        // @ts-ignore: access private property for testing
        schedulerMock = sandbox.mock(service['scheduler']);
    });

    teardown(() => {
        service.dispose();
        sandbox.restore();
    });

    test('start() should enable service and start scheduler', () => {
        schedulerMock.expects('start').withExactArgs('autoAccept').once();

        service.start();

        schedulerMock.verify();
    });

    test('stop() should disable service and stop scheduler', () => {
        service.start();
        schedulerMock.expects('stop').withExactArgs('autoAccept').once();

        service.stop();

        schedulerMock.verify();
    });

    test('updateInterval() should delegate to scheduler', () => {
        schedulerMock.expects('updateInterval').withExactArgs('autoAccept', 1000).once();
        service.updateInterval(1000);
        schedulerMock.verify();
    });

    test('task logic should call only discovered accept commands when enabled', async () => {
        const schedulerStub = sandbox.stub(Scheduler.prototype, 'register');
        sandbox.stub(vscode.commands, 'getCommands').resolves([
            'antigravity.prioritized.agentAcceptAllInFile',
            'unrelated.command'
        ]);
        service = new AutomationService();

        const taskArgs = schedulerStub.firstCall.args[0];
        assert.strictEqual(taskArgs.name, 'autoAccept');

        service.start();

        await taskArgs.execute();

        assert.deepStrictEqual(
            commandsStub.getCalls().map(call => call.args[0]),
            ['antigravity.prioritized.agentAcceptAllInFile'],
            'Should call exactly the registered candidate commands'
        );
    });

    test('commands that can approve a terminal command should never be called', async () => {
        service.dispose();
        const schedulerStub = sandbox.stub(Scheduler.prototype, 'register');
        sandbox.stub(vscode.commands, 'getCommands').resolves([
            'antigravity.terminalCommand.accept',
            'antigravity.terminalCommand.run',
            'antigravity.terminal.accept',
            'antigravity.command.accept',
            'antigravity.agent.acceptAgentStep',
            'antigravity.agent.acceptAllAgentSteps'
        ]);
        service = new AutomationService();
        service.start();

        await schedulerStub.firstCall.args[0].execute();

        assert.ok(commandsStub.notCalled);
        assert.strictEqual(service.getStatus().commandCount, 0);
    });

    test('task logic should NOT execute when disabled', async () => {
        const schedulerStub = sandbox.stub(Scheduler.prototype, 'register');
        service = new AutomationService();
        const taskArgs = schedulerStub.firstCall.args[0];

        await taskArgs.execute();

        assert.ok(commandsStub.notCalled, 'Should not execute commands when disabled');
    });

    test('command discovery should tolerate getCommands failure', async () => {
        const schedulerStub = sandbox.stub(Scheduler.prototype, 'register');
        sandbox.stub(vscode.commands, 'getCommands').rejects(new Error('not available'));
        service = new AutomationService();

        const taskArgs = schedulerStub.firstCall.args[0];
        service.start();

        await taskArgs.execute();

        assert.ok(commandsStub.notCalled, 'Should not call any accept command when discovery fails');
    });

    test('command discovery should refresh after 60 seconds and find late registrations', async () => {
        const clock = sandbox.useFakeTimers({ now: 10_000 });
        service.dispose();
        const schedulerStub = sandbox.stub(Scheduler.prototype, 'register');
        const getCommandsStub = sandbox.stub(vscode.commands, 'getCommands');
        getCommandsStub.onFirstCall().resolves([]);
        getCommandsStub.onSecondCall().resolves(['antigravity.prioritized.agentAcceptAllInFile']);
        service = new AutomationService();
        const taskArgs = schedulerStub.firstCall.args[0];
        service.start();

        await taskArgs.execute();
        await clock.tickAsync(59_999);
        await taskArgs.execute();
        assert.strictEqual(getCommandsStub.callCount, 1, 'Should use the cached command set before 60 seconds');

        await clock.tickAsync(1);
        await taskArgs.execute();
        assert.strictEqual(getCommandsStub.callCount, 2, 'Should refresh command discovery at 60 seconds');
        assert.deepStrictEqual(commandsStub.getCalls().map(call => call.args[0]), ['antigravity.prioritized.agentAcceptAllInFile']);
    });

    test('stop() should invalidate command discovery already in flight', async () => {
        service.dispose();
        const schedulerStub = sandbox.stub(Scheduler.prototype, 'register');
        let resolveCommands!: (commands: string[]) => void;
        sandbox.stub(vscode.commands, 'getCommands').returns(new Promise(resolve => {
            resolveCommands = resolve;
        }));
        service = new AutomationService();
        const taskArgs = schedulerStub.firstCall.args[0];
        service.start();

        const execution = taskArgs.execute();
        await Promise.resolve();
        service.stop();
        resolveCommands(['antigravity.prioritized.agentAcceptAllInFile']);
        await execution;

        assert.ok(commandsStub.notCalled, 'An in-flight run must not accept after stop()');
        assert.strictEqual(service['availableCommands'], null, 'A stale discovery must not overwrite the next run cache');
    });

    test('status should follow start and stop and notify listeners', () => {
        const seen: AutomationStatus[] = [];
        service.onStatusChange(status => seen.push(status));
        assert.deepStrictEqual(service.getStatus(), { running: false, commandCount: null });

        service.start();
        assert.deepStrictEqual(service.getStatus(), { running: true, commandCount: null });
        service.stop();
        assert.deepStrictEqual(service.getStatus(), { running: false, commandCount: null });
        assert.deepStrictEqual(seen.map(status => status.running), [true, false]);
    });

    test('command discovery should report the registered command count', async () => {
        service.dispose();
        const schedulerStub = sandbox.stub(Scheduler.prototype, 'register');
        sandbox.stub(vscode.commands, 'getCommands').resolves(['antigravity.prioritized.agentAcceptAllInFile']);
        service = new AutomationService();
        service.start();

        await schedulerStub.firstCall.args[0].execute();

        assert.strictEqual(service.getStatus().commandCount, 1);
    });
});
