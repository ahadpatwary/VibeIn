import type { DependencyContainer } from 'tsyringe';

export interface Worker {
  readonly name: string;
  /** Non-blocking: launches the background loop. `onFatal` is called if the loop ever dies. */
  start(onFatal: (err: Error) => void): void;
  /** Stops intake, drains in-flight work for up to `graceMs`, then aborts what is left. */
  stop(graceMs: number): Promise<void>;
  isRunning(): boolean;
}

/**
 * A worker plugs into the host application through a module:
 * it builds its own child DI container (own config, own logger) and returns the worker.
 */
export interface WorkerModule {
  readonly name: string;
  create(parent: DependencyContainer): Worker;
}
