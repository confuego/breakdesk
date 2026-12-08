// The World is the per-scenario state every step receives. QuickPickle creates a new one for each scenario.
import { QuickPickleWorld } from 'quickpickle';
import type { AllocationSummary, OmsData } from '@breakdesk/oms-data';
import type { Seed } from './seed.ts';

export class BreakdeskWorld extends QuickPickleWorld {
  /** Set by the @postgres hook: the data package, connected to this scenario's own database. */
  oms: OmsData | undefined;
  /** Name of this scenario's database, so the After hook can drop it. */
  dbName: string | undefined;
  /** The order the scenario is about. Generated: feature files describe orders, they don't name them. */
  orderId: string | undefined;
  /** Accounts the scenario mentioned, by role ("a client account", "an unknown account") → generated ID. */
  readonly accounts = new Map<string, string>();
  /** What Maya saw when she looked up allocations. `null` means the order wasn't found. */
  summary: AllocationSummary | null | undefined;

  /** Seeds already loaded into this scenario's database, so a seed used by several others runs once. */
  readonly #seeded = new Set<Seed>();

  /** Loads a seed, and the seeds it uses, unless this scenario already has it. */
  async seed(seed: Seed): Promise<void> {
    if (this.#seeded.has(seed)) return;
    this.#seeded.add(seed);
    await seed.run(this);
  }

  /** The scenario's database. Fails clearly if the feature forgot the @postgres tag. */
  requireOms(): OmsData {
    if (!this.oms) throw new Error('No database: tag the feature or scenario with @postgres');
    return this.oms;
  }

  requireOrderId(): string {
    if (this.orderId === undefined)
      throw new Error('No order yet: start the scenario with "Given an order filled ..."');
    return this.orderId;
  }

  /** The ID for an account role, created the first time a step mentions it. */
  account(role: string): string {
    let id = this.accounts.get(role);
    if (id === undefined) {
      id = `ACCT-${this.accounts.size + 1}`;
      this.accounts.set(role, id);
    }
    return id;
  }

  requireSummary(): AllocationSummary {
    if (this.summary === undefined) throw new Error('Maya has not looked up allocations yet');
    if (this.summary === null) throw new Error('Order was not found');
    return this.summary;
  }
}
