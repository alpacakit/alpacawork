/** A fixed number of places, given in the order they were asked for. */
export class Slots {
  private readonly waiting = new Set<() => void>();

  constructor(private free: number) {}

  /** The function that gives the place back, or null when the signal ended the wait. */
  async take(signal: AbortSignal): Promise<(() => void) | null> {
    if (signal.aborted) return null;
    if (this.free > 0) this.free--;
    else {
      const given = await new Promise<boolean>(resolve => {
        const give = () => { signal.removeEventListener('abort', leave); resolve(true); };
        const leave = () => { this.waiting.delete(give); resolve(false); };
        this.waiting.add(give);
        signal.addEventListener('abort', leave, { once: true });
      });
      if (!given) return null;
    }
    let held = true;
    return () => {
      if (!held) return;
      held = false;
      const [next] = this.waiting;
      if (next) { this.waiting.delete(next); next(); } else this.free++;
    };
  }
}
