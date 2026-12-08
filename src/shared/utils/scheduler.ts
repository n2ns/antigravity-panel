/**
 * Scheduler: Generic task scheduler
 * Manages polling tasks, completely decoupled from business logic
 */

/** Largest delay setTimeout/setInterval accept; Node turns anything larger into 1 ms */
const MAX_TIMER_DELAY_MS = 2_147_483_647;

export interface SchedulerTask {
  /** Task name (for logging and debugging) */
  name: string;
  /** Execution interval (milliseconds) */
  interval: number;
  /** Task execution function */
  execute: () => void | Promise<void>;
  /** Whether to execute immediately once */
  immediate?: boolean;
}

export interface SchedulerOptions {
  /** Error handling callback */
  onError?: (taskName: string, error: Error) => void;
}

/**
 * Task scheduler
 *
 * @example
 * const scheduler = new Scheduler();
 *
 * scheduler.register({
 *   name: 'quota',
 *   interval: 60000,
 *   execute: () => quotaManager.fetchQuota(),
 *   immediate: true,
 * });
 *
 * scheduler.register({
 *   name: 'cache',
 *   interval: 300000,
 *   execute: () => cacheManager.scan(),
 * });
 *
 * scheduler.start('quota');
 * scheduler.start('cache');
 */
export class Scheduler {
  private tasks: Map<string, SchedulerTask> = new Map();
  private timers: Map<string, ReturnType<typeof setInterval>> = new Map();
  private runningTasks: Set<string> = new Set();
  private options: SchedulerOptions;

  constructor(options: SchedulerOptions = {}) {
    this.options = options;
  }

  /**
   * Register a scheduled task
   */
  register(task: SchedulerTask): void {
    if (this.tasks.has(task.name)) {
      this.stop(task.name);
    }
    this.tasks.set(task.name, task);
  }

  /** Schedule the recurring timer without triggering an immediate run */
  private scheduleTimer(task: SchedulerTask): void {
    const timer = setInterval(() => this.executeTask(task), Math.min(task.interval, MAX_TIMER_DELAY_MS));
    this.timers.set(task.name, timer);
  }

  /**
   * Start specified task
   */
  start(name: string): boolean {
    const task = this.tasks.get(name);
    if (!task || !Number.isFinite(task.interval) || task.interval <= 0) return false;

    // If already running, stop first
    this.stop(name);

    // Execute immediately once
    if (task.immediate) {
      this.executeTask(task);
    }

    this.scheduleTimer(task);
    return true;
  }

  /**
   * Stop specified task
   */
  stop(name: string): boolean {
    const timer = this.timers.get(name);
    if (timer) {
      clearInterval(timer);
      this.timers.delete(name);
      return true;
    }
    return false;
  }

  /**
   * Stop all tasks
   */
  stopAll(): void {
    for (const name of this.timers.keys()) {
      this.stop(name);
    }
  }

  /**
   * Update task execution interval
   */
  updateInterval(name: string, interval: number): boolean {
    if (!Number.isFinite(interval) || interval <= 0) return false;
    const task = this.tasks.get(name);
    if (!task) return false;

    if (task.interval === interval) return true;
    task.interval = interval;

    // If running, restart timer only to apply new interval without re-running immediate tasks
    if (this.timers.has(name)) {
      this.stop(name);
      this.scheduleTimer(task);
    }

    return true;
  }

  /**
   * Execute task (internal method)
   */
  private async executeTask(task: SchedulerTask): Promise<void> {
    // Overlap guard: skip if this task is already running
    if (this.runningTasks.has(task.name)) return;
    this.runningTasks.add(task.name);
    try {
      await task.execute();
    } catch (error) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.options.onError?.(task.name, err);
    } finally {
      this.runningTasks.delete(task.name);
    }
  }

  /**
   * Dispose scheduler, stop all tasks and clean up resources
   */
  dispose(): void {
    this.stopAll();
    this.tasks.clear();
    this.runningTasks.clear();
  }
}
