import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { WindowsStrategy, UnixStrategy } from '../../shared/platform/platform_strategies';
import {
    defaultHubDiscoveryDeps,
    extractCliArgument,
    listAllHubDiscoveryEntries,
    parseAntigravityProcess,
    parseHubDiscoveryJson,
    readHubDiscoveryForProcess,
} from '../../shared/platform/detection_utils';
import type { HubDiscoveryDeps } from '../../shared/platform/detection_utils';

function makeHubDeps(files: Record<string, string>): HubDiscoveryDeps {
    const normalized = new Map(
        Object.entries(files).map(([k, v]) => [k.replace(/\\/g, '/'), v]),
    );
    return {
        exists: (p) => normalized.has(p.replace(/\\/g, '/')),
        readFile: (p) => {
            const val = normalized.get(p.replace(/\\/g, '/'));
            if (val === undefined) throw new Error(`ENOENT: ${p}`);
            return val;
        },
        readdir: (dir) => {
            const prefix = dir.replace(/\\/g, '/').replace(/\/$/, '') + '/';
            return [...normalized.keys()]
                .filter((k) => k.startsWith(prefix))
                .map((k) => k.slice(prefix.length))
                .filter((name) => !name.includes('/'));
        },
        statMtimeMs: () => 1000,
        getGeminiRoots: () => [{ root: '/home/dev/.gemini', local: true }],
        isPidAlive: () => true,
    };
}

suite('Platform Strategies Test Suite', () => {
    suite('WindowsStrategy', () => {
        const strategy = new WindowsStrategy();

        test('should cross-check processes with tasklist, which does not use PowerShell', () => {
            const cmd = strategy.getProcessCrossCheckCommand();
            assert.ok(cmd.startsWith('tasklist'));
            assert.ok(!cmd.includes('powershell'));
        });

        test('should probe CIM with errors surfaced instead of silenced', () => {
            const cmd = strategy.getProcessQueryProbeCommand();
            assert.ok(cmd.includes('Get-CimInstance Win32_Process -ErrorAction Stop'));
            assert.ok(cmd.includes("'CIM error: ' + $_.Exception.Message"));
            assert.ok(!cmd.includes('\n'), 'Script must be collapsed onto one line');
        });

        test('should parse single process JSON output with workspace ID', () => {
            const jsonOutput = JSON.stringify({
                ProcessId: 12345,
                CommandLine: 'C:\\Program Files\\Antigravity\\language_server_windows_x64.exe --extension_server_port=42100 --csrf_token=abc123xyz --workspace_id=file_home_deploy_projects_antigravity --app_data_dir antigravity'
            });

            const result = strategy.parseProcessInfo(jsonOutput);

            assert.ok(result, 'Should parse process info');
            assert.strictEqual(result![0].pid, 12345);
            assert.strictEqual(result![0].extensionPort, 42100);
            assert.strictEqual(result![0].csrfToken, 'abc123xyz');
            assert.strictEqual(result![0].workspaceId, 'file_home_deploy_projects_antigravity');
        });

        test('should handle quoted paths and tokens', () => {
            const jsonOutput = JSON.stringify({
                ProcessId: 12345,
                CommandLine: 'language_server.exe --app_data_dir antigravity --csrf_token "quoted-token" --workspace_id \'quoted-workspace\''
            });

            const result = strategy.parseProcessInfo(jsonOutput);
            assert.ok(result);
            assert.strictEqual(result![0].csrfToken, 'quoted-token');
            assert.strictEqual(result![0].workspaceId, 'quoted-workspace');
        });

        test('should generate correct keyword search command', () => {
            const command = strategy.getProcessListByKeywordCommand!('csrf_token');
            assert.ok(command.includes('Get-CimInstance Win32_Process'));
            assert.ok(command.includes("Where-Object { $_.CommandLine -match $k }"));
            assert.ok(command.includes('Select-Object ProcessId,ParentProcessId,CommandLine'));
            assert.ok(command.includes('ConvertTo-Json -Compress'));
        });

        test('should parse array of processes and filter Antigravity', () => {
            const jsonOutput = JSON.stringify([
                {
                    ProcessId: 11111,
                    CommandLine: 'C:\\Program Files\\VSCode\\code.exe --some-args'
                },
                {
                    ProcessId: 12345,
                    CommandLine: 'C:\\Users\\User\\AppData\\Local\\Antigravity\\language_server_windows_x64.exe --app_data_dir antigravity --extension_server_port=42100 --csrf_token=abc123xyz'
                },
                {
                    ProcessId: 22222,
                    CommandLine: 'C:\\Program Files\\Chrome\\chrome.exe'
                }
            ]);

            const result = strategy.parseProcessInfo(jsonOutput);

            assert.ok(result, 'Should find Antigravity process');
            assert.strictEqual(result![0].pid, 12345);
            assert.strictEqual(result![0].csrfToken, 'abc123xyz');
        });

        test('should handle process with --app_data_dir antigravity flag', () => {
            const jsonOutput = JSON.stringify({
                ProcessId: 12345,
                CommandLine: 'language_server.exe --app_data_dir antigravity --extension_server_port 42100 --csrf_token abc123'
            });

            const result = strategy.parseProcessInfo(jsonOutput);

            assert.ok(result, 'Should recognize --app_data_dir antigravity');
            assert.strictEqual(result![0].pid, 12345);
        });

        test('should return null when no CSRF token in any process', () => {
            const jsonOutput = JSON.stringify({
                ProcessId: 12345,
                CommandLine: 'C:\\Program Files\\SomeApp\\app.exe --some-args'
            });

            const result = strategy.parseProcessInfo(jsonOutput);
            assert.strictEqual(result, null, 'Should return null when no csrf_token');
        });

        test('should return null when CSRF token is missing', () => {
            const jsonOutput = JSON.stringify({
                ProcessId: 12345,
                CommandLine: 'C:\\Antigravity\\language_server.exe --app_data_dir antigravity --extension_server_port=42100'
            });

            const result = strategy.parseProcessInfo(jsonOutput);
            assert.strictEqual(result, null, 'Should require CSRF token');
        });

        test('should handle port specified with equals sign', () => {
            const jsonOutput = JSON.stringify({
                ProcessId: 12345,
                CommandLine: 'language_server.exe --app_data_dir antigravity --extension_server_port=42100 --csrf_token=abc123'
            });

            const result = strategy.parseProcessInfo(jsonOutput);
            assert.strictEqual(result![0].extensionPort, 42100);
        });

        test('should handle port specified with space', () => {
            const jsonOutput = JSON.stringify({
                ProcessId: 12345,
                CommandLine: 'language_server.exe --app_data_dir antigravity --extension_server_port 42100 --csrf_token abc123'
            });

            const result = strategy.parseProcessInfo(jsonOutput);
            assert.strictEqual(result![0].extensionPort, 42100);
        });

        test('should parse listening ports from Get-NetTCPConnection output', () => {
            const output = `42100
42101
8080`;
            const ports = strategy.parseListeningPorts(output, 12345);

            assert.strictEqual(ports.length, 3);
            assert.ok(ports.includes(42100));
            assert.ok(ports.includes(42101));
            assert.ok(ports.includes(8080));
        });

        test('should return sorted ports', () => {
            const output = `8080
42100
3000`;
            const ports = strategy.parseListeningPorts(output, 12345);

            assert.deepStrictEqual(ports, [3000, 8080, 42100]);
        });

        test('should handle empty netstat output', () => {
            const ports = strategy.parseListeningPorts('', 12345);
            assert.deepStrictEqual(ports, []);
        });

        test('should list the agy backend alongside the legacy language server', () => {
            const cmd = strategy.getProcessListCommand(['language_server_windows_x64.exe', 'agy.exe']);
            assert.ok(cmd.includes("name=''language_server_windows_x64.exe'' or name=''agy.exe''"), cmd);
            assert.ok(strategy.getFallbackProcessListCommand().includes("name = 'agy.exe'"));
            assert.ok(strategy.getDiagnosticCommand().includes('agy'));
        });

        test('should read the agy hub port from --hub-port', () => {
            const jsonOutput = JSON.stringify({
                ProcessId: 13532,
                ParentProcessId: 25312,
                CommandLine: 'C:\\Users\\dev\\.gemini\\bin\\agy.exe --hub --hub-port=64233 --app_data_dir=antigravity --csrf_token=hub-token --add-dir=C:\\work\\project'
            });

            const result = strategy.parseProcessInfo(jsonOutput);

            assert.ok(result);
            assert.strictEqual(result![0].pid, 13532);
            assert.strictEqual(result![0].extensionPort, 64233);
            assert.strictEqual(result![0].csrfToken, 'hub-token');
        });

        test('should parse an agy hub row from wmic CSV output', () => {
            const csv = 'Node,CommandLine,ParentProcessId,ProcessId\r\nPC,C:\\bin\\agy.exe --hub --hub-port=64233 --app_data_dir=antigravity --csrf_token=hub-token,25312,13532';

            const result = strategy.parseProcessInfo(csv);

            assert.ok(result, 'agy rows carry --hub-port instead of --extension_server_port');
            assert.strictEqual(result![0].pid, 13532);
            assert.strictEqual(result![0].extensionPort, 64233);
        });

        test('should return 0 for missing extension port', () => {
            const jsonOutput = JSON.stringify({
                ProcessId: 12345,
                CommandLine: 'language_server.exe --app_data_dir antigravity --csrf_token abc123'
            });

            const result = strategy.parseProcessInfo(jsonOutput);
            assert.strictEqual(result![0].extensionPort, 0);
        });

        test('should resolve csrfToken and httpsPort from hub discovery file when --csrf_token is omitted', () => {
            const hubStrategy = new WindowsStrategy(makeHubDeps({
                '/home/dev/.gemini/antigravity/daemon/hub_38107.json': JSON.stringify({
                    pid: 13532,
                    httpsPort: 37051,
                    httpPort: 38107,
                    lsVersion: '2.31.2',
                    csrfToken: 'hub-file-token',
                }),
            }));
            const jsonOutput = JSON.stringify({
                ProcessId: 13532,
                ParentProcessId: 25312,
                CommandLine: 'C:\\Users\\dev\\.gemini\\bin\\agy.exe --hub --hub-port=38107 --app_data_dir=antigravity --add-dir=C:\\work\\my-project',
            });

            const result = hubStrategy.parseProcessInfo(jsonOutput);

            assert.ok(result);
            assert.strictEqual(result![0].pid, 13532);
            assert.strictEqual(result![0].extensionPort, 38107);
            assert.strictEqual(result![0].httpsPort, 37051);
            assert.strictEqual(result![0].csrfToken, 'hub-file-token');
            assert.strictEqual(result![0].workspaceId, 'file_c_3A_work_my_project');
        });

        test('should reject stale hub discovery file whose PID does not match', () => {
            const hubStrategy = new WindowsStrategy(makeHubDeps({
                '/home/dev/.gemini/antigravity/daemon/hub_38107.json': JSON.stringify({
                    pid: 99999,
                    httpsPort: 37051,
                    httpPort: 38107,
                    csrfToken: 'stale-token',
                }),
            }));
            const jsonOutput = JSON.stringify({
                ProcessId: 13532,
                ParentProcessId: 25312,
                CommandLine: 'C:\\Users\\dev\\.gemini\\bin\\agy.exe --hub --hub-port=38107 --app_data_dir=antigravity',
            });

            assert.strictEqual(hubStrategy.parseProcessInfo(jsonOutput), null);
        });

        test('should parse an agy hub wmic CSV row without --csrf_token using hub discovery file', () => {
            const hubStrategy = new WindowsStrategy(makeHubDeps({
                '/home/dev/.gemini/antigravity/daemon/hub_38107.json': JSON.stringify({
                    pid: 13532,
                    httpsPort: 37051,
                    httpPort: 38107,
                    csrfToken: 'csv-hub-token',
                }),
            }));
            const csv = 'Node,CommandLine,ParentProcessId,ProcessId\r\nPC,C:\\bin\\agy.exe --hub --hub-port=38107 --app_data_dir=antigravity,25312,13532';

            const result = hubStrategy.parseProcessInfo(csv);

            assert.ok(result);
            assert.strictEqual(result![0].pid, 13532);
            assert.strictEqual(result![0].csrfToken, 'csv-hub-token');
            assert.strictEqual(result![0].httpsPort, 37051);
        });

        test('should parse WMIC CSV lines containing brackets/braces, paired arg quotes, and hub processes without CLI port', () => {
            const hubStrategy = new WindowsStrategy(makeHubDeps({
                '/home/dev/.gemini/antigravity/daemon/hub_38107.json': JSON.stringify({
                    pid: 13532,
                    httpsPort: 37051,
                    httpPort: 38107,
                    csrfToken: 'csv-no-port-token',
                }),
            }));
            const csv = [
                'Node,CommandLine,ParentProcessId,ProcessId',
                'PC,"C:\\bin\\agy.exe" --hub --app_data_dir=antigravity --add-dir "C:\\Work\\proj[1]\\My App",25312,13532',
            ].join('\r\n');

            const result = hubStrategy.parseProcessInfo(csv);
            assert.ok(result, 'WMIC CSV with brackets and no CLI port must still parse');
            assert.strictEqual(result![0].pid, 13532);
            assert.strictEqual(result![0].csrfToken, 'csv-no-port-token');
            assert.strictEqual(result![0].extensionPort, 38107);
            assert.strictEqual(result![0].workspaceId, 'file_c_3A_Work_proj_5B1_5D_My_20App');
        });
    });

    suite('UnixStrategy - macOS', () => {
        const strategy = new UnixStrategy('darwin');

        test('should parse ps output with workspace ID', () => {
            // Mock output of: ps -A -ww -o pid,ppid,args | grep ...
            // PID PPID COMMAND
            const psOutput = `12345 11111 /Applications/Antigravity.app/Contents/MacOS/language_server_macos --app_data_dir antigravity --extension_server_port=42100 --csrf_token=abc123xyz --workspace_id=my-workspace`;

            const result = strategy.parseProcessInfo(psOutput);

            assert.ok(result, 'Should parse process info');
            assert.strictEqual(result![0].pid, 12345);
            assert.strictEqual(result![0].ppid, 11111);
            assert.strictEqual(result![0].extensionPort, 42100);
            assert.strictEqual(result![0].csrfToken, 'abc123xyz');
            assert.strictEqual(result![0].workspaceId, 'my-workspace');
        });

        test('should handle quoted args in Unix', () => {
            const psOutput = `12345 11111 LS --app_data_dir "antigravity" --csrf_token "unix-token" --workspace_id 'unix-ws' --extension_server_port 42100`;
            const result = strategy.parseProcessInfo(psOutput);
            assert.ok(result);
            assert.strictEqual(result![0].csrfToken, 'unix-token');
            assert.strictEqual(result![0].workspaceId, 'unix-ws');
        });

        test('should generate correct keyword search command', () => {
            const command = strategy.getProcessListByKeywordCommand!('csrf_token');
            assert.ok(command.startsWith('ps -A -ww -o pid,ppid,args'));
            assert.ok(command.includes('grep "csrf_token"'));
            assert.ok(command.includes('grep -v grep'));
        });

        test('should handle multiple processes and find the right one', () => {
            const psOutput = `11111 11000 /usr/bin/node server.js
12345 30372 /Applications/Antigravity.app/language_server_macos --app_data_dir antigravity --extension_server_port 42100 --csrf_token abc123
22222 22000 /usr/bin/python script.py`;

            const result = strategy.parseProcessInfo(psOutput);

            assert.ok(result, 'Should find process with extension_server_port');
            assert.strictEqual(result![0].pid, 12345);
        });

        test('should return null when no process has extension_server_port', () => {
            const psOutput = `11111 11000 /usr/bin/node server.js
22222 22000 /usr/bin/python script.py`;

            const result = strategy.parseProcessInfo(psOutput);
            assert.strictEqual(result, null);
        });

        test('should parse lsof output for macOS', () => {
            const lsofOutput = `COMMAND   PID USER   FD   TYPE             DEVICE SIZE/OFF NODE NAME
language 12345 user   10u  IPv4 0x1234567890      0t0  TCP *:42100 (LISTEN)
language 12345 user   11u  IPv4 0x1234567891      0t0  TCP 127.0.0.1:42101 (LISTEN)
language 12345 user   12u  IPv6 0x1234567892      0t0  TCP [::1]:42102 (LISTEN)`;

            const ports = strategy.parseListeningPorts(lsofOutput, 12345);

            assert.strictEqual(ports.length, 3);
            assert.ok(ports.includes(42100));
            assert.ok(ports.includes(42101));
            assert.ok(ports.includes(42102));
        });

        test('should return sorted ports for macOS', () => {
            const lsofOutput = `language 12345 user   10u  IPv4 0x123  0t0  TCP *:8080 (LISTEN)
language 12345 user   11u  IPv4 0x124  0t0  TCP *:42100 (LISTEN)
language 12345 user   12u  IPv4 0x125  0t0  TCP *:3000 (LISTEN)`;

            const ports = strategy.parseListeningPorts(lsofOutput, 12345);
            assert.deepStrictEqual(ports, [3000, 8080, 42100]);
        });

        test('should filter ports by PID on macOS (Issue #21)', () => {
            // Simulates the bug scenario: lsof returns ports from multiple processes
            const lsofOutput = `COMMAND   PID USER   FD   TYPE             DEVICE SIZE/OFF NODE NAME
QQ         9691 user   10u  IPv4 0x1234567890      0t0  TCP 127.0.0.1:4001 (LISTEN)
language  71666 user   10u  IPv4 0x1234567890      0t0  TCP *:42100 (LISTEN)
language  71666 user   11u  IPv4 0x1234567891      0t0  TCP 127.0.0.1:42101 (LISTEN)`;

            const ports = strategy.parseListeningPorts(lsofOutput, 71666);

            assert.strictEqual(ports.length, 2);
            assert.ok(ports.includes(42100));
            assert.ok(ports.includes(42101));
            assert.ok(!ports.includes(4001), 'Should NOT include port from different PID (9691)');
        });

        test('should return empty array when PID not found in lsof output', () => {
            const lsofOutput = `QQ 9691 user 10u IPv4 0x123 0t0 TCP 127.0.0.1:4001 (LISTEN)`;

            const ports = strategy.parseListeningPorts(lsofOutput, 99999);
            assert.deepStrictEqual(ports, []);
        });
    });

    suite('UnixStrategy - Linux', () => {
        const strategy = new UnixStrategy('linux');

        test('should parse ps output', () => {
            const psOutput = `12345 30372 /opt/antigravity/language_server_linux_x64 --app_data_dir antigravity --extension_server_port=42100 --csrf_token=abc123xyz`;

            const result = strategy.parseProcessInfo(psOutput);

            assert.ok(result, 'Should parse process info');
            assert.strictEqual(result![0].pid, 12345);
            assert.strictEqual(result![0].extensionPort, 42100);
            assert.strictEqual(result![0].csrfToken, 'abc123xyz');
        });

        test('should list the agy backend alongside the legacy language server', () => {
            const cmd = strategy.getProcessListCommand(['language_server_linux_x64', 'agy']);
            assert.strictEqual(cmd, 'ps -A -ww -o pid,ppid,args | grep -E "[l]anguage_server_linux_x64|[a]gy"');
        });

        test('should parse an agy hub process', () => {
            const psOutput = `13532 25312 /home/dev/.gemini/bin/agy --hub --hub-port=64233 --app_data_dir=antigravity --csrf_token=hub-token --add-dir=/home/dev/project`;

            const result = strategy.parseProcessInfo(psOutput);

            assert.ok(result, 'agy carries --hub-port instead of --extension_server_port');
            assert.strictEqual(result![0].pid, 13532);
            assert.strictEqual(result![0].ppid, 25312);
            assert.strictEqual(result![0].extensionPort, 64233);
            assert.strictEqual(result![0].csrfToken, 'hub-token');
            assert.strictEqual(result![0].workspaceId, 'file_home_dev_project');
        });

        test('should parse an agy hub process without --csrf_token using hub discovery file', () => {
            const hubStrategy = new UnixStrategy('linux', makeHubDeps({
                '/home/dev/.gemini/antigravity/daemon/hub_38107.json': JSON.stringify({
                    pid: 116951,
                    httpsPort: 37051,
                    httpPort: 38107,
                    lsVersion: '2.31.2',
                    csrfToken: 'unix-hub-token',
                }),
            }));
            const psOutput = `116951 116556 /home/dev/.gemini/bin/agy --hub --hub-port=38107 --app_data_dir=antigravity --add-dir=/home/dev/antigravity-panel`;

            const result = hubStrategy.parseProcessInfo(psOutput);

            assert.ok(result);
            assert.strictEqual(result![0].pid, 116951);
            assert.strictEqual(result![0].ppid, 116556);
            assert.strictEqual(result![0].extensionPort, 38107);
            assert.strictEqual(result![0].httpsPort, 37051);
            assert.strictEqual(result![0].csrfToken, 'unix-hub-token');
            assert.strictEqual(result![0].workspaceId, 'file_home_dev_antigravity_panel');
        });

        test('should parse ss output for Linux', () => {
            const ssOutput = `State      Recv-Q Send-Q Local Address:Port               Peer Address:Port
LISTEN     0      128    127.0.0.1:42100                  *:*                   users:(("language_server",pid=12345,fd=10))
LISTEN     0      128    *:42101                  *:*                   users:(("language_server",pid=12345,fd=11))
LISTEN     0      128    [::1]:42102               [::]:*                   users:(("language_server",pid=12345,fd=12))`;

            const ports = strategy.parseListeningPorts(ssOutput, 12345);

            assert.strictEqual(ports.length, 3);
            assert.ok(ports.includes(42100));
            assert.ok(ports.includes(42101));
            assert.ok(ports.includes(42102));
        });

        test('should fallback to lsof when ss output is empty', () => {
            const lsofOutput = `COMMAND   PID USER   FD   TYPE DEVICE SIZE/OFF NODE NAME
language 12345 user   10u  IPv4  12345      0t0  TCP *:42100 (LISTEN)
language 12345 user   11u  IPv4  12346      0t0  TCP 127.0.0.1:42101 (LISTEN)`;

            const ports = strategy.parseListeningPorts(lsofOutput, 12345);

            assert.strictEqual(ports.length, 2);
            assert.ok(ports.includes(42100));
            assert.ok(ports.includes(42101));
        });

        test('should return empty array for empty output', () => {
            const ports = strategy.parseListeningPorts('', 12345);
            assert.deepStrictEqual(ports, []);
        });

        test('should parse Linux netstat output, IPv4-mapped IPv6, and %lo scoped interfaces', () => {
            const netstatOutput = [
                'tcp        0      0 127.0.0.1%lo:42100      0.0.0.0:*               LISTEN      12345/language_server',
                'tcp6       0      0 [::ffff:127.0.0.1]:42101 :::*                   LISTEN      12345/agy',
                'tcp6       0      0 [::1]%lo:42102          :::*                    LISTEN      12345/agy',
                'tcp        0      0 127.0.0.1:49999         0.0.0.0:*               LISTEN      123450/other',
            ].join('\n');
            assert.deepStrictEqual(strategy.parseListeningPorts(netstatOutput, 12345), [42100, 42101, 42102]);

            const ssOutput = [
                'LISTEN 0 128 [::ffff:127.0.0.1]:43100 *:* users:(("agy",pid=12345,fd=9))',
                'LISTEN 0 128 127.0.0.1%lo:43101 *:* users:(("agy",pid=12345,fd=10))',
            ].join('\n');
            assert.deepStrictEqual(strategy.parseListeningPorts(ssOutput, 12345), [43100, 43101]);
        });
    });
    suite('agy hub discovery files on disk', () => {
        let tempRoot: string;
        let diskDeps: HubDiscoveryDeps;

        setup(() => {
            tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-hub-test-'));
            diskDeps = {
                ...defaultHubDiscoveryDeps,
                getGeminiRoots: () => [{ root: path.join(tempRoot, '.gemini'), local: true }],
            };
        });

        teardown(() => {
            fs.rmSync(tempRoot, { recursive: true, force: true });
        });

        function writeHubFile(appDataDir: string, hubPort: number, payload: Record<string, unknown>): void {
            const daemonDir = path.join(tempRoot, '.gemini', appDataDir, 'daemon');
            fs.mkdirSync(daemonDir, { recursive: true });
            fs.writeFileSync(path.join(daemonDir, `hub_${hubPort}.json`), JSON.stringify(payload), 'utf8');
        }

        test('extractCliArgument reads quoted and unquoted app_data_dir values', () => {
            assert.strictEqual(
                extractCliArgument('agy.exe --hub --hub-port=58073 --app_data_dir=antigravity', 'app_data_dir'),
                'antigravity',
            );
            assert.strictEqual(
                extractCliArgument('agy --app_data_dir "antigravity-ide" --hub-port 58073', 'app_data_dir'),
                'antigravity-ide',
            );
            assert.strictEqual(extractCliArgument('agy --hub-port=58073', 'app_data_dir'), undefined);
            assert.strictEqual(
                extractCliArgument('agy --app_data_dir="antigravity"suffix --hub-port=58073', 'app_data_dir'),
                undefined,
            );
        });

        test('extractCliArgument preserves unquoted Unix paths with spaces and Windows outer-quoted arguments', () => {
            assert.strictEqual(
                extractCliArgument(
                    'agy --hub --app_data_dir=antigravity --add-dir=/Users/alice/My Project --hub-port=58090',
                    'add-dir',
                ),
                '/Users/alice/My Project',
            );
            assert.strictEqual(
                extractCliArgument('agy --hub --add-dir /Users/alice/Project - Copy', 'add-dir'),
                '/Users/alice/Project - Copy',
            );
            assert.strictEqual(
                extractCliArgument('agy.exe "--add-dir=C:\\Users\\alice\\My Project" "--app_data_dir=antigravity"', 'add-dir'),
                'C:\\Users\\alice\\My Project',
            );
            assert.strictEqual(
                extractCliArgument('agy.exe "--add-dir=C:\\Users\\alice\\My Project" "--app_data_dir=antigravity"', 'app_data_dir'),
                'antigravity',
            );
        });

        test('parseHubDiscoveryJson rejects a blank csrfToken and malformed JSON', () => {
            assert.strictEqual(parseHubDiscoveryJson(JSON.stringify({ csrfToken: '   ', httpPort: 58081 })), null);
            assert.strictEqual(parseHubDiscoveryJson('{not json'), null);
            assert.deepStrictEqual(
                parseHubDiscoveryJson(JSON.stringify({ csrfToken: ' token ', httpPort: 58074, pid: 4242 })),
                { pid: 4242, httpPort: 58074, csrfToken: 'token' },
            );
        });

        test('readHubDiscoveryForProcess reads the directory named by --app_data_dir only', () => {
            writeHubFile('antigravity', 58073, {
                pid: 4242,
                httpPort: 58074,
                httpsPort: 58075,
                lsVersion: '2.32.0',
                csrfToken: 'daemon-csrf-token',
            });

            assert.deepStrictEqual(
                readHubDiscoveryForProcess('agy --hub --hub-port=58073 --app_data_dir=antigravity', 4242, diskDeps),
                {
                    pid: 4242,
                    httpsPort: 58075,
                    httpPort: 58074,
                    lsVersion: '2.32.0',
                    csrfToken: 'daemon-csrf-token',
                },
            );
            assert.strictEqual(
                readHubDiscoveryForProcess('agy --hub --hub-port=58073 --app_data_dir=antigravity-ide', 4242, diskDeps),
                null,
            );
            assert.strictEqual(
                readHubDiscoveryForProcess('agy --hub --hub-port=59999 --app_data_dir=antigravity', 9999, diskDeps),
                null,
            );
        });

        test('UnixStrategy resolves the token from antigravity-ide when the file has only httpsPort', () => {
            writeHubFile('antigravity-ide', 58090, {
                pid: 13532,
                httpsPort: 58092,
                csrfToken: 'unix-daemon-token',
            });

            const result = new UnixStrategy('linux', diskDeps).parseProcessInfo(
                '13532 25312 /home/dev/.gemini/bin/agy --hub --hub-port=58090 --app_data_dir=antigravity-ide --add-dir=/home/dev/project',
            );

            assert.ok(result);
            assert.strictEqual(result[0].pid, 13532);
            assert.strictEqual(result[0].csrfToken, 'unix-daemon-token');
            assert.strictEqual(result[0].httpsPort, 58092);
            assert.strictEqual(result[0].extensionPort, 58090);
            assert.strictEqual(result[0].workspaceId, 'file_home_dev_project');
        });

        test('listAllHubDiscoveryEntries keeps live local PIDs and skips dead ones', () => {
            writeHubFile('antigravity', 58110, {
                pid: process.pid,
                httpPort: 58111,
                csrfToken: 'live-token',
            });
            writeHubFile('antigravity-ide', 58120, {
                pid: 99999999,
                httpPort: 58121,
                csrfToken: 'dead-token',
            });

            const entries = listAllHubDiscoveryEntries(diskDeps);
            assert.strictEqual(entries.length, 1);
            assert.strictEqual(entries[0].pid, process.pid);
            assert.strictEqual(entries[0].csrfToken, 'live-token');
            assert.strictEqual(entries[0].httpPort, 58111);
        });

        test('parseAntigravityProcess populates httpsPort from hub_<port>.json even when --csrf_token is on the CLI', () => {
            writeHubFile('antigravity', 63374, {
                pid: 4242,
                httpPort: 63374,
                httpsPort: 63376,
                lsVersion: '2.33.0',
                csrfToken: 'cli-or-daemon-token',
            });

            const parsed = parseAntigravityProcess(
                'agy.exe --hub --hub-port=63374 --app_data_dir=antigravity --csrf_token=cli-token',
                4242,
                1000,
                diskDeps,
            );

            assert.ok(parsed);
            assert.strictEqual(parsed.pid, 4242);
            assert.strictEqual(parsed.csrfToken, 'cli-token');
            assert.strictEqual(parsed.httpsPort, 63376);
            assert.strictEqual(parsed.extensionPort, 63374);
        });
    });
});
