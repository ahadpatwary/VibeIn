import type { WorkerModule } from './worker';
import { faststartModule } from './faststart/faststart.module';

/**
 * Every worker this codebase can run. A process runs the subset named in the WORKERS env var,
 * so one image can be deployed as N differently-scaled services.
 *
 * To add a worker: create src/workers/<name>/, export a WorkerModule, add it to this list.
 */
const modules: WorkerModule[] = [faststartModule];

export const workerRegistry: ReadonlyMap<string, WorkerModule> = new Map(modules.map((m) => [m.name, m]));
