export class ProcessPool {
  private active = 0;
  private readonly waiters: Array<() => void> = [];

  constructor(private readonly maxConcurrency: number) {
    if (maxConcurrency <= 0) throw new Error('maxConcurrency must be positive');
  }

  snapshot(): { active: number; queued: number; maxConcurrency: number } {
    return { active: this.active, queued: this.waiters.length, maxConcurrency: this.maxConcurrency };
  }

  async acquire(opts: { wait?: boolean } = {}): Promise<() => void> {
    if (this.active < this.maxConcurrency) {
      this.active += 1;
      return () => this.release();
    }
    if (opts.wait === false) throw new Error('pool full');
    await new Promise<void>((resolve) => this.waiters.push(resolve));
    this.active += 1;
    return () => this.release();
  }

  private release(): void {
    this.active = Math.max(0, this.active - 1);
    const next = this.waiters.shift();
    if (next) next();
  }
}
