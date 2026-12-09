import * as assert from "assert";
import * as sinon from "sinon";
import * as wsl from "../../shared/utils/wsl";
import { ProcessFinder } from "../../shared/platform/process_finder";

/**
 * Cross-platform test ProcessFinder subclass
 * Fully mocks all system calls, no platform-specific commands
 */
class MockProcessFinder extends ProcessFinder {
  private mockTryDetectResult: { port: number; csrfToken: string } | null =
    null;
  private mockTryDetectError: Error | null = null;
  public tryDetectCallCount = 0;

  /**
   * Set mock return value for tryDetect
   */
  setMockResult(result: { port: number; csrfToken: string } | null) {
    this.mockTryDetectResult = result;
    this.mockTryDetectError = null;
  }

  /**
   * Set tryDetect to throw an error
   */
  setMockError(error: Error) {
    this.mockTryDetectError = error;
    this.mockTryDetectResult = null;
  }

  /**
   * Set sequence results for multiple calls
   */
  private sequenceResults: Array<
    { port: number; csrfToken: string } | null | Error
  > = [];

  setMockSequence(
    results: Array<{ port: number; csrfToken: string } | null | Error>,
  ) {
    this.sequenceResults = [...results];
  }

  /**
   * Commands the finder would run, e.g. the diagnostics after a failed
   * detection. Never executed: real ones start PowerShell on Windows and can
   * exceed the test timeout.
   */
  public executedCommands: string[] = [];

  protected async execute(
    command: string,
  ): Promise<{ stdout: string; stderr: string }> {
    this.executedCommands.push(command);
    return { stdout: "", stderr: "" };
  }

  protected async tryDetect(): Promise<{
    port: number;
    csrfToken: string;
  } | null> {
    this.tryDetectCallCount++;

    // If sequence results exist, use them first
    if (this.sequenceResults.length > 0) {
      const result = this.sequenceResults.shift();
      if (result instanceof Error) {
        throw result;
      }
      return result ?? null;
    }

    // Otherwise use single setting
    if (this.mockTryDetectError) {
      throw this.mockTryDetectError;
    }
    return this.mockTryDetectResult;
  }
}

suite("ProcessFinder Test Suite", () => {
  let finder: MockProcessFinder;

  setup(() => {
    finder = new MockProcessFinder();
  });

  test("should return result when process is found", async () => {
    finder.setMockResult({ port: 44000, csrfToken: "test-token-123" });

    const result = await finder.detect({ attempts: 1 });

    assert.ok(result, "Should return a result");
    assert.strictEqual(result?.port, 44000);
    assert.strictEqual(result?.csrfToken, "test-token-123");
    assert.strictEqual(finder.tryDetectCallCount, 1);
  });

  test("should return null when no process found", async () => {
    finder.setMockResult(null);

    const result = await finder.detect({ attempts: 1, skipAmbientDiscovery: true });

    assert.strictEqual(result, null);
    assert.strictEqual(finder.tryDetectCallCount, 1);
    assert.ok(
      finder.executedCommands.length > 0,
      "Diagnostics after a failed detection go through the mocked execute",
    );
  });

  test("should retry on null result", async () => {
    // First returns null, second returns result
    finder.setMockSequence([null, { port: 44000, csrfToken: "retry-success" }]);

    const result = await finder.detect({ attempts: 3, baseDelay: 10 });

    assert.ok(result, "Should return result after retry");
    assert.strictEqual(result?.port, 44000);
    assert.strictEqual(finder.tryDetectCallCount, 2);
  });

  test("should retry on error", async () => {
    // First throws error, second succeeds
    finder.setMockSequence([
      new Error("Connection refused"),
      { port: 44000, csrfToken: "error-then-success" },
    ]);

    const result = await finder.detect({ attempts: 3, baseDelay: 10 });

    assert.ok(result, "Should return result after error retry");
    assert.strictEqual(result?.csrfToken, "error-then-success");
    assert.strictEqual(finder.tryDetectCallCount, 2);
  });

  test("should respect max attempts", async () => {
    // Always returns null
    finder.setMockResult(null);

    const result = await finder.detect({ attempts: 3, baseDelay: 10, skipAmbientDiscovery: true });

    assert.strictEqual(result, null);
    assert.strictEqual(
      finder.tryDetectCallCount,
      3,
      "Should have tried 3 times",
    );
  });

  test("should return null after all retries fail", async () => {
    // All attempts fail
    finder.setMockSequence([
      new Error("Attempt 1 failed"),
      new Error("Attempt 2 failed"),
      null, // Last attempt returns null
    ]);

    const result = await finder.detect({ attempts: 3, baseDelay: 10, skipAmbientDiscovery: true });

    assert.strictEqual(result, null);
    assert.strictEqual(finder.tryDetectCallCount, 3);
  });

  test("should succeed on first attempt", async () => {
    finder.setMockResult({ port: 12345, csrfToken: "first-try" });

    const result = await finder.detect({ attempts: 5, baseDelay: 10 });

    assert.ok(result);
    assert.strictEqual(result?.port, 12345);
    assert.strictEqual(
      finder.tryDetectCallCount,
      1,
      "Should only try once on success",
    );
  });

  test("should handle default options", async () => {
    finder.setMockResult({ port: 8080, csrfToken: "default-opts" });

    const result = await finder.detect(); // Use default options

    assert.ok(result);
    assert.strictEqual(result?.port, 8080);
  });
});

/**
 * Test subclass to expose private normalization methods for testing
 * Now imports from the workspace_id module
 */
import {
  normalizeWindowsPath,
  normalizeUnixPath,
} from "../../shared/utils/workspace_id";

suite("Workspace ID Normalization Test Suite", () => {
  suite("Windows Path Normalization", () => {
    test("should encode drive letter and colon correctly", () => {
      // V:\DevSpace\daisy-box → file_v_3A_DevSpace_daisy_box (hyphens become underscores)
      const result = normalizeWindowsPath("V:\\DevSpace\\daisy-box");
      assert.strictEqual(result, "file_v_3A_DevSpace_daisy_box");
    });

    test("should handle simple drive path", () => {
      // D:\Tools → file_d_3A_Tools
      const result = normalizeWindowsPath("D:\\Tools");
      assert.strictEqual(result, "file_d_3A_Tools");
    });

    test("should preserve directory case", () => {
      // C:\Users\MyProject → file_c_3A_Users_MyProject
      const result = normalizeWindowsPath("C:\\Users\\MyProject");
      assert.strictEqual(result, "file_c_3A_Users_MyProject");
    });

    test("should handle spaces in path", () => {
      // E:\My Projects\Test App → file_e_3A_My_20Projects_Test_20App (spaces URL-encoded as %20 → _20)
      const result = normalizeWindowsPath("E:\\My Projects\\Test App");
      assert.strictEqual(result, "file_e_3A_My_20Projects_Test_20App");
    });

    test("should handle lowercase drive letter", () => {
      const result = normalizeWindowsPath("c:\\temp");
      assert.strictEqual(result, "file_c_3A_temp");
    });
  });

  suite("Unix Path Normalization", () => {
    test("should normalize simple path", () => {
      // /home/deploy/projects → file_home_deploy_projects
      const result = normalizeUnixPath("/home/deploy/projects");
      assert.strictEqual(result, "file_home_deploy_projects");
    });

    test("should preserve case in path", () => {
      // /Home/User/MyProject → file_Home_User_MyProject (preserves case)
      const result = normalizeUnixPath("/Home/User/MyProject");
      assert.strictEqual(result, "file_Home_User_MyProject");
    });

    test("should handle hyphens", () => {
      // /home/user/my-project → file_home_user_my_project
      const result = normalizeUnixPath("/home/user/my-project");
      assert.strictEqual(result, "file_home_user_my_project");
    });

    test("should handle trailing slashes", () => {
      const result = normalizeUnixPath("/home/user/project/");
      assert.strictEqual(result, "file_home_user_project");
    });

    test("should URL-encode spaces correctly", () => {
      // /Users/bob/open source/project → file_Users_bob_open_20source_project
      const result = normalizeUnixPath("/Users/bob/open source/project");
      assert.strictEqual(result, "file_Users_bob_open_20source_project");
    });
  });
});

suite("ProcessFinder WSL host IP", () => {
  /** Answers only on the hosts listed in `reachable` */
  class HostProbeFinder extends ProcessFinder {
    constructor(private reachable: string[]) {
      super();
    }
    protected async testPort(hostname: string) {
      const success = this.reachable.includes(hostname);
      return { success, statusCode: success ? 200 : 0, protocol: "http" as const };
    }
  }

  const info = { pid: 1, ppid: 0, extensionPort: 4321, csrfToken: "token" };

  function verify(finder: ProcessFinder) {
    const access = finder as unknown as {
      getListeningPorts(pid: number): Promise<number[]>;
      verifyAndConnect(i: typeof info): Promise<{ port: number; csrfToken: string; host?: string } | null>;
    };
    access.getListeningPorts = async () => [4321];
    return access.verifyAndConnect(info);
  }

  setup(() => {
    sinon.stub(wsl, "isWsl").returns(true);
    sinon.stub(wsl, "getWslHostIp").returns("172.28.16.1");
  });

  teardown(() => sinon.restore());

  test("returns the WSL host IP when only it answers", async () => {
    const result = await verify(new HostProbeFinder(["172.28.16.1"]));
    assert.deepStrictEqual(result, { port: 4321, csrfToken: "token", host: "172.28.16.1" });
  });

  test("returns no host when localhost answers", async () => {
    const result = await verify(new HostProbeFinder(["127.0.0.1", "172.28.16.1"]));
    assert.deepStrictEqual(result, { port: 4321, csrfToken: "token" });
  });
});

suite("ProcessFinder with no matching process on Unix", () => {
  const originalPlatform = Object.getOwnPropertyDescriptor(process, "platform")!;

  /** Every scan behaves like `ps | grep` without a match: grep exits 1 with empty stdout */
  class NoMatchFinder extends ProcessFinder {
    public commands: string[] = [];
    protected async execute(command: string): Promise<{ stdout: string; stderr: string }> {
      this.commands.push(command);
      throw Object.assign(new Error(`Command failed: ${command}`), {
        code: 1,
        stdout: "",
        stderr: "your 131072x1 screen size is bogus. expect trouble\n",
      });
    }
  }

  setup(() => {
    Object.defineProperty(process, "platform", { value: "linux" });
  });

  teardown(() => {
    Object.defineProperty(process, "platform", originalPlatform);
  });

  test("runs the keyword scan and reports no_process instead of an unexpected error", async () => {
    const finder = new NoMatchFinder();
    const result = await (finder as unknown as { tryDetect(): Promise<unknown> }).tryDetect();

    assert.strictEqual(result, null);
    assert.strictEqual(finder.failureReason, "no_process");
    assert.ok(finder.commands.some((c) => c.includes('grep "app_data_dir"')), "keyword scan ran");
  });
});

suite("ProcessFinder PowerShell warm-up & scan fallback (#1, #2)", () => {
  const originalPlatform = Object.getOwnPropertyDescriptor(process, "platform")!;

  setup(() => {
    Object.defineProperty(process, "platform", { value: "win32" });
  });

  teardown(() => {
    sinon.restore();
    Object.defineProperty(process, "platform", originalPlatform);
  });

  test("#1 retries after PowerShell warm-up on Node exec killed+SIGTERM timeout", async () => {
    class TimeoutWarmupFinder extends ProcessFinder {
      public executeCalls = 0;
      protected async execute(): Promise<{ stdout: string; stderr: string }> {
        this.executeCalls++;
        if (this.executeCalls === 1) {
          throw Object.assign(new Error("Command failed: powershell ..."), {
            killed: true,
            signal: "SIGTERM",
            code: null,
          });
        }
        return { stdout: "[]", stderr: "" };
      }
      protected async sleep(): Promise<void> {
        // Avoid 3s real delay in unit test
      }
    }

    const finder = new TimeoutWarmupFinder();
    const res = await (finder as unknown as {
      executeWithPowershellWarmup(cmd: string): Promise<{ stdout: string; stderr: string }>;
    }).executeWithPowershellWarmup("powershell test");

    assert.strictEqual(res.stdout, "[]");
    assert.strictEqual(finder.executeCalls, 2);
  });

  test("#2 falls through to keyword/wmic scans and sets failureReason=no_process when primary scan throws", async () => {
    class PrimaryFailsFinder extends ProcessFinder {
      public commands: string[] = [];
      constructor(private wmicStdout: string) {
        super();
      }
      protected async execute(command: string): Promise<{ stdout: string; stderr: string }> {
        this.commands.push(command);
        if (this.commands.length === 1) {
          throw new Error("Get-CimInstance failed");
        }
        if (command.startsWith("wmic ")) {
          return { stdout: this.wmicStdout, stderr: "" };
        }
        return { stdout: "[]", stderr: "" };
      }
    }

    const emptyFinder = new PrimaryFailsFinder("");
    const emptyResult = await (emptyFinder as unknown as { tryDetect(): Promise<unknown> }).tryDetect();
    assert.strictEqual(emptyResult, null);
    assert.strictEqual(emptyFinder.failureReason, "no_process");
    assert.ok(emptyFinder.commands.some(c => c.includes("Where-Object")), "keyword scan should run after primary failure");
    assert.ok(emptyFinder.commands.some(c => c.startsWith("wmic ")), "wmic fallback should run after keyword scan returns no processes");
  });
});
