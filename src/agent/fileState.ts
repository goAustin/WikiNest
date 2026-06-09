// Read-before-write cache (agent-loop-skeleton §2). Tracks which files the agent
// has read this session so that `task.write` / `task.edit` can refuse to mutate a
// file the model has not actually looked at — preventing blind clobbering.
//
// Keyed by absolute path so the same file referenced two ways is one entry.

export class FileState {
  private readonly read = new Set<string>();

  /** Record that `absPath` was read this session. */
  markRead(absPath: string): void {
    this.read.add(absPath);
  }

  /** Has `absPath` been read this session? */
  hasRead(absPath: string): boolean {
    return this.read.has(absPath);
  }

  /** Every absolute path read this session (e.g. to report which pages an answer used). */
  reads(): string[] {
    return [...this.read];
  }

  /** Forget a path (e.g. after it is deleted). */
  forget(absPath: string): void {
    this.read.delete(absPath);
  }
}
