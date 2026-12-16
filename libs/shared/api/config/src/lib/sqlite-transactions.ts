import { AsyncLocalStorage } from 'node:async_hooks';
import type Database from 'better-sqlite3';
import { DataSource, EntityManager } from 'typeorm';
import { BetterSqlite3Driver } from 'typeorm/driver/better-sqlite3/BetterSqlite3Driver';
import { BetterSqlite3QueryRunner } from 'typeorm/driver/better-sqlite3/BetterSqlite3QueryRunner';

/*
 * TypeORM's SQLite drivers share one query runner, so a query from any request joins whichever transaction is open.
 * Here each operation gets its own runner, and the runner that starts a transaction holds the connection until it ends.
 * This extends TypeORM internals: keep TypeORM pinned exactly and run test/transactions.test.cjs before upgrading it.
 */

/** Accepts an uninitialized better-sqlite3 data source; returns it with isolated transactions on its one connection. */
export function isolateTransactions(source: DataSource) {
  const driver = source.driver as BetterSqlite3Driver;
  const transactionScope = new AsyncLocalStorage<{ open: boolean }>();
  const statements = new Map<string, Database.Statement>();
  const waiting: (() => void)[] = [];
  let busy = false;

  /** Accepts no input; resolves once the caller holds the connection, refusing a wait that could never finish. */
  async function acquire() {
    if (transactionScope.getStore()?.open)
      throw new Error('Use the transaction manager inside a transaction.');
    if (busy) await new Promise<void>((resolve) => waiting.push(resolve));
    else busy = true;
  }
  /** Accepts no input; hands the connection to the next caller in arrival order. */
  function free() {
    const next = waiting.shift();
    if (next) next();
    else busy = false;
  }

  class IsolatedQueryRunner extends BetterSqlite3QueryRunner {
    private owner = false;
    private begun = false;
    /** Accepts no input; creates an independent runner sharing only the prepared-statement cache. */
    constructor() {
      super(driver);
      Object.assign(this, { stmtCache: statements });
    }
    /** Accepts no input; returns the native connection. */
    private get database(): Database.Database {
      return driver.databaseConnection;
    }
    /** Accepts no input; ends any unfinished transaction and frees the connection, even after SQLite aborted it. */
    private settle() {
      if (!this.owner) return;
      try {
        if (this.database.inTransaction) this.database.exec('ROLLBACK');
      } finally {
        this.owner = this.begun = false;
        this.isTransactionActive = false;
        this.transactionDepth = 0;
        free();
      }
    }
    /** Accepts an optional isolation level; waits for the connection, or opens a savepoint if already holding it. */
    override async startTransaction(
      isolation?: Parameters<BetterSqlite3QueryRunner['startTransaction']>[0],
    ) {
      if (this.owner) return super.startTransaction(isolation);
      await acquire();
      this.owner = true;
      try {
        await super.startTransaction(isolation);
        this.begun = true;
      } catch (error) {
        this.settle();
        throw error;
      }
    }
    /** Accepts no input; commits, freeing the connection after the outermost commit. A failure leaves rollback to the caller. */
    override async commitTransaction() {
      await super.commitTransaction();
      if (!this.isTransactionActive) this.settle();
    }
    /** Accepts no input; rolls back, always freeing the connection when the outermost transaction ends. */
    override async rollbackTransaction() {
      const outermost = this.transactionDepth <= 1;
      try {
        if (this.begun && !this.database.inTransaction) return;
        await super.rollbackTransaction();
      } finally {
        if (outermost) this.settle();
      }
    }
    /** Accepts no input; closes this runner so a forgotten await cannot write after its transaction ended. */
    override async release() {
      this.settle();
      await super.release();
      Object.assign(this, { isReleased: true });
    }
    /** Accepts SQL and values; runs inside this runner's transaction, or waits until no other transaction is open. */
    override async query(sql: string, values: any[] = [], structured = false): Promise<any> {
      if (this.owner) {
        // Some disk errors roll back automatically. Later statements must not then commit one by one.
        if (this.begun && !this.database.inTransaction)
          throw new Error('The transaction was already rolled back.');
        return super.query(sql, values, structured);
      }
      await acquire();
      try {
        return await super.query(sql, values, structured);
      } finally {
        free();
      }
    }
  }
  /** Accepts no input; returns a separate runner for each operation. */
  driver.createQueryRunner = () => new IsolatedQueryRunner();

  const transaction = source.manager.transaction.bind(source.manager) as (
    ...args: any[]
  ) => Promise<any>;
  /** Accepts an optional isolation level and a callback; marks the callback so root-repository use fails instead of deadlocking. */
  source.manager.transaction = (...args: any[]) => {
    // DataSource.transaction forwards (callback, undefined), while managers also accept (isolation, callback).
    const index = args.findIndex((value) => typeof value === 'function');
    const work: (manager: EntityManager) => Promise<any> = args[index];
    return transaction(
      ...args.slice(0, index),
      /** Accepts the transaction manager; returns the callback's result. */
      async (manager: EntityManager) => {
        const scope = { open: true };
        try {
          return await transactionScope.run(scope, () => work(manager));
        } finally {
          scope.open = false;
        }
      },
    );
  };
  return source;
}
