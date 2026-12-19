import type { Deps, Executor } from "./deps";
import type { Handler } from "./runner";
import { runJob } from "./runner";

/** In-process executor for tests and the simulation: runs handlers directly; `drain` awaits them all. */
export class InProcessExecutor implements Executor {
  private pending = new Set<Promise<unknown>>();
  deps!: Deps;
  constructor(private handlers: Record<string, Handler>) {}
  start(jobId: string, leaseNo: number): Promise<void> {
    const p = runJob(this.deps, this.handlers, jobId, leaseNo).finally(() => this.pending.delete(p));
    this.pending.add(p);
    return Promise.resolve();
  }
  async drain(): Promise<void> {
    while (this.pending.size) await Promise.allSettled(this.pending);
  }
}
