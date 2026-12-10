/**
 * One paper agent per moopay account, running on the server around the clock and kept across restarts.
 * It holds numbers only: a paper vault, positions, a ledger. It holds no key, touches no wallet and moves no money.
 * The account is identified by the same device token the chat page uses; this file never sees the token, only the account id.
 */
import type { SealedFile } from "../../../storage/index.js";
import type { PitSetupConfig } from "../shared/strategy.js";
import { HouseAgent, freshState, type HouseDeps, type HouseSnapshot, type HouseState } from "./house.js";

export interface MemberView extends HouseSnapshot { paused: boolean }

export class MooPitMembers {
  private agents = new Map<string, HouseAgent>();
  private timers: NodeJS.Timeout[] = [];
  private dirty = false;
  private saver: NodeJS.Timeout | undefined;

  constructor(
    private deps: HouseDeps,
    private file: SealedFile | undefined,
    saved: Record<string, HouseState> = {},
    readonly max = 200,
    private scanMs = 30_000,
    private tickMs = 10_000,
  ) {
    for (const [id, st] of Object.entries(saved)) {
      if (st && st.version === 1 && Array.isArray(st.positions)) this.agents.set(id, this.make({ ...freshState(deps.now()), ...st }));
    }
  }

  private make(state: HouseState): HouseAgent {
    return new HouseAgent(this.deps, undefined, undefined, this.scanMs, this.tickMs, state, () => this.touch());
  }

  /** Persist soon, not on every tick: many agents change state every few seconds. */
  private touch(): void {
    this.dirty = true;
    this.saver ??= setTimeout(() => { this.saver = undefined; this.flush(); }, 5_000).unref();
  }

  flush(): void {
    if (!this.dirty || !this.file) return;
    this.dirty = false;
    this.file.save(Object.fromEntries([...this.agents].map(([id, a]) => [id, a.state])));
  }

  count = (): number => this.agents.size;
  /** Every agent's state, for the team-only numbers (never sent to a browser as it is). */
  states = (): HouseState[] => [...this.agents.values()].map((a) => a.state);
  has = (id: string): boolean => this.agents.has(id);

  /** Creates the member's agent. Returns undefined when the server is at its limit. */
  start(id: string, scanNow = true): HouseAgent | undefined {
    const have = this.agents.get(id);
    if (have) return have;
    if (this.agents.size >= this.max) return undefined;
    const a = this.make(freshState(this.deps.now()));
    this.agents.set(id, a);
    this.deps.stats?.agentStarted(); // a new account claims its first 10 paper SOL
    this.touch();
    if (scanNow) void a.scan().catch(() => {}); // first look right away
    return a;
  }

  view(id: string): MemberView | undefined {
    const a = this.agents.get(id);
    return a ? { ...a.snapshot(), running: this.timers.length > 0 && !a.state.paused, paused: !!a.state.paused } : undefined;
  }

  setPaused(id: string, paused: boolean): boolean {
    const a = this.agents.get(id);
    if (!a) return false;
    a.setPaused(paused);
    return true;
  }

  setSetup(id: string, cfg: Partial<PitSetupConfig>): PitSetupConfig | undefined {
    return this.agents.get(id)?.setSetup(cfg);
  }

  setDesk(id: string, change: Parameters<HouseAgent["setDesk"]>[0]): PitSetupConfig | undefined {
    const a = this.agents.get(id), had = !!a?.setup.customDesk;
    const out = a?.setDesk(change);
    if (out && "launch" in change) this.deps.stats?.desk(!had);
    return out;
  }

  sellAll(id: string): Promise<{ sold: number; failed: number }> | undefined {
    return this.agents.get(id)?.sellAll();
  }

  reset(id: string): boolean {
    const a = this.agents.get(id);
    if (!a) return false;
    a.reset();
    this.deps.stats?.refill(); // a refill hands the vault a fresh 10 paper SOL
    return true;
  }

  /** Remove a member's agent and its history (account deleted or asked to leave). */
  remove(id: string): boolean {
    const gone = this.agents.delete(id);
    if (gone) { this.deps.stats?.agentRemoved(); this.touch(); }
    return gone;
  }

  /** Agents take turns, so one member's slow call never blocks the others and the shared CoinGecko cache is reused. */
  start_loops(): void {
    if (this.timers.length) return;
    let scanning = false, ticking = false;
    const each = async (f: (a: HouseAgent) => Promise<void>) => { for (const a of [...this.agents.values()]) await f(a).catch(() => {}); };
    this.timers = [
      setInterval(() => { if (scanning) return; scanning = true; void each((a) => a.scan()).finally(() => { scanning = false; }); }, this.scanMs),
      setInterval(() => { if (ticking) return; ticking = true; void each((a) => a.tick()).finally(() => { ticking = false; }); }, this.tickMs),
    ];
    this.timers.forEach((t) => t.unref());
  }

  stop(): void { this.timers.forEach(clearInterval); this.timers = []; this.flush(); }

  /** Shutdown: stop the loops and wait until the disk matches the last change. */
  async close(): Promise<void> { this.stop(); await this.file?.flush(); }
}
