// The World is the per-scenario state every step receives. QuickPickle creates a new one for each scenario.
import { QuickPickleWorld } from 'quickpickle';
import type { AllocationSummary, OmsData } from '@breakdesk/oms-data';
import type { BudgetFile, Gateway, StartRefusal } from '@breakdesk/gateway';
import type { GatewayData, RequestEnd } from '@breakdesk/gateway-data';
import { randomBytes } from 'node:crypto';
import { Document } from 'yaml';
import type { FakeClaude } from './fake-claude.ts';
import type { Seed } from './seed.ts';

/** The budget a scenario's gateway has, unless its steps change it. */
const BUDGET: BudgetFile = {
  limits: { monthly_usd: 50, daily_usd: 5 },
  max_call_mb: 8,
  calls_a_minute_per_agent: 60,
  anthropic: {
    models: {
      'claude-haiku-5-5': {
        prices_usd_per_million_tokens: {
          input: 0.1,
          cache_write_5m: 0.125,
          cache_write_1h: 0.2,
          cache_read: 0.01,
          output: 0.5,
        },
      },
    },
  },
};

/** The gateway in one scenario. */
type ScenarioGateway = {
  /** The budget file it starts with. Steps edit it as YAML, so a scenario can put in values that make no sense. */
  readonly budgetFile: Document;
  /** Text to write as the budget file instead of `budgetFile`, or `null` for no budget file at all. */
  budgetFileText: string | null | undefined;
  /** Text to write as the agents file instead of one listing `agentToken`'s hash, or `null` for no agents file. */
  agentsFileText: string | null | undefined;
  /** The token "an agent" calls Claude with, made up for this scenario. A step can swap it for a new one. */
  agentToken: string;
  /** The token the agent had before a step swapped it. */
  oldAgentToken: string | undefined;
  /** The token of a second agent, "another-agent", once a step adds one to the agents file. */
  anotherAgentToken: string | undefined;
  /**
   * The agent's `expires`, as written in the agents file: a day such as 2027-03-01, or an exact time. A year from
   * now, unless the scenario says otherwise.
   */
  agentTokenExpires: string;
  /** Where the gateway's agents file is, once it has started. */
  agentsFile: string | undefined;
  /**
   * How the agents file is laid out: a plain file, or the way Kubernetes mounts a Secret (the file is a link
   * through `..data`, a link to a folder holding this version of the Secret).
   */
  agentsFileMount: 'file' | 'secret';
  /**
   * Its environment: a made-up ANTHROPIC_API_KEY, and what the scenario sets. Never this machine's own variables,
   * so a scenario can't use a real key.
   */
  readonly env: Record<string, string>;
  /** The fake Claude it calls, unless the scenario set ANTHROPIC_API_URL. The @gateway hook stops it. */
  claude: FakeClaude | undefined;
  /** Set when it started. The @gateway hook stops it after the scenario. */
  running: Gateway | undefined;
  /** Why it refused to start, if it did. */
  refusal: StartRefusal | undefined;
  /** The call the agent made, when a scenario checks that Claude got all of it. */
  agentsCall: object | undefined;
  /** What the agent got back from its last call: Claude's answer, or the error its SDK reported. */
  agentsReply: { readonly content: readonly unknown[] } | Error | undefined;
  /** The headers of the agent's last answer, when the step kept them. */
  agentsReplyHeaders: Headers | undefined;
  /** What the agent got back from each of its questions, in order, when a step asks several. */
  agentsReplies: Array<{ readonly content: readonly unknown[] } | Error>;
  /** Its log lines, as JSON text. */
  readonly log: string[];
  /** A folder for this scenario's files (the budget and agents files). The @gateway hook deletes it. */
  tempDir: string | undefined;
};

export class BreakdeskWorld extends QuickPickleWorld {
  /** Set by the @postgres hook: the data package, connected to this scenario's own database. */
  oms: OmsData | undefined;
  /** The same for the gateway's tables, which are in the same database. */
  gatewayData: GatewayData | undefined;
  /** Name of this scenario's database, so the After hook can drop it. */
  dbName: string | undefined;
  /** What the last run of the gateway's migrations returned: the names it applied, or why it failed. */
  migrationRun: Awaited<ReturnType<GatewayData['migrate']>> | undefined;
  /** The order the scenario is about. Generated: feature files describe orders, they don't name them. */
  orderId: string | undefined;
  /** The last call to Claude the scenario saved: its `request_id` in the `requests` table. Postgres makes it. */
  requestId: number | undefined;
  /** Claude's last answer, as the gateway saved it: its tokens and cost. Lets a step save the same one again. */
  answer: RequestEnd | undefined;
  /** Accounts the scenario mentioned, by role ("a client account", "an unknown account") → generated ID. */
  readonly accounts = new Map<string, string>();
  /** What the analyst saw when they looked up allocations. `null` means the order wasn't found. */
  summary: AllocationSummary | null | undefined;

  /** Everything about the gateway in this scenario: how it starts, and what happened when it did. */
  readonly gateway: ScenarioGateway = {
    budgetFile: new Document(BUDGET),
    budgetFileText: undefined,
    agentsFileText: undefined,
    agentToken: randomBytes(32).toString('base64url'),
    oldAgentToken: undefined,
    anotherAgentToken: undefined,
    agentTokenExpires: Temporal.Now.plainDateISO('UTC').add({ years: 1 }).toString(),
    agentsFile: undefined,
    agentsFileMount: 'file',
    env: { ANTHROPIC_API_KEY: `the-gateways-own-key-${randomBytes(8).toString('hex')}` },
    claude: undefined,
    running: undefined,
    refusal: undefined,
    agentsCall: undefined,
    agentsReply: undefined,
    agentsReplyHeaders: undefined,
    agentsReplies: [],
    log: [],
    tempDir: undefined,
  };

  /** Seeds already loaded into this scenario's database, so a seed used by several others runs once. */
  private readonly seeded = new Set<Seed>();

  /** Loads a seed, and the seeds it uses, unless this scenario already has it. */
  async seed(seed: Seed): Promise<void> {
    if (this.seeded.has(seed)) return;
    this.seeded.add(seed);
    await seed.run(this);
  }

  /** The scenario's database. Fails clearly if the feature forgot the @postgres tag. */
  requireOms(): OmsData {
    if (!this.oms) throw new Error('No database: tag the feature or scenario with @postgres');
    return this.oms;
  }

  /** The gateway's tables in the scenario's database. Fails clearly if the feature forgot the @postgres tag. */
  requireGatewayData(): GatewayData {
    if (!this.gatewayData) throw new Error('No database: tag the feature or scenario with @postgres');
    return this.gatewayData;
  }

  /** Why the last run of the gateway's migrations failed. */
  requireMigrationFailure() {
    if (this.migrationRun === undefined) throw new Error('No migrations have run: use "the gateway\'s migrations run"');
    if (this.migrationRun.ok) throw new Error('The migrations did not fail');
    return this.migrationRun.error;
  }

  requireOrderId(): string {
    if (this.orderId === undefined)
      throw new Error('No order yet: start the scenario with "Given an order filled ..."');
    return this.orderId;
  }

  requireRequestId(): number {
    if (this.requestId === undefined)
      throw new Error('No call yet: start with "Given a call to Claude has started ..."');
    return this.requestId;
  }

  requireAnswer(): RequestEnd {
    if (this.answer === undefined) throw new Error('No answer yet: start with "When Claude answers, and the call ..."');
    return this.answer;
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

  requireGateway(): Gateway {
    const { running, refusal } = this.gateway;
    if (running === undefined) {
      throw new Error(`The gateway isn't running: ${refusal?.message ?? 'start it with "When the gateway starts"'}`);
    }
    return running;
  }

  /** The fake Claude the gateway calls. */
  requireClaude(): FakeClaude {
    if (this.gateway.claude === undefined) throw new Error('No fake Claude: start the gateway first');
    return this.gateway.claude;
  }

  requireSummary(): AllocationSummary {
    if (this.summary === undefined) throw new Error('The analyst has not looked up allocations yet');
    if (this.summary === null) throw new Error('Order was not found');
    return this.summary;
  }
}
