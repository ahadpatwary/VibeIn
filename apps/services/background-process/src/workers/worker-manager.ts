import { inject, injectable } from 'tsyringe';
import { TOKENS } from '../config/tokens';
import type { Logger } from '../core/logger/logger';
import type { Worker } from './worker';

@injectable()
export class WorkerManager {
  private stopping = false;

  constructor(
    @inject(TOKENS.Workers) private readonly workers: Worker[],
    @inject(TOKENS.Logger) private readonly logger: Logger,
  ) {}

  start(onFatal: (worker: string, err: Error) => void): void {
    for (const worker of this.workers) {
      this.logger.info({ worker: worker.name }, 'Starting worker');
      worker.start((err) => onFatal(worker.name, err));
    }
  }

  /** Stops all workers in parallel; one failing worker never blocks the others. */
  async stop(graceMs: number): Promise<void> {
    this.stopping = true;
    const results = await Promise.allSettled(this.workers.map((worker) => worker.stop(graceMs)));
    results.forEach((result, i) => {
      if (result.status === 'rejected') this.logger.error({ err: result.reason, worker: this.workers[i]?.name }, 'Worker failed to stop cleanly');
    });
  }

  isStopping(): boolean {
    return this.stopping;
  }

  status(): Array<{ name: string; running: boolean }> {
    return this.workers.map((w) => ({ name: w.name, running: w.isRunning() }));
  }

  /** Ready = every configured worker is running and we are not shutting down. */
  isHealthy(): boolean {
    return !this.stopping && this.workers.every((w) => w.isRunning());
  }
}
