import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';

const MIGRATIONS_TABLE_SQL = `
CREATE TABLE IF NOT EXISTS "_prisma_migrations" (
    "id"                    TEXT PRIMARY KEY NOT NULL,
    "checksum"              TEXT NOT NULL,
    "finished_at"           DATETIME,
    "migration_name"        TEXT NOT NULL,
    "logs"                  TEXT,
    "rolled_back_at"        DATETIME,
    "started_at"            DATETIME NOT NULL DEFAULT current_timestamp,
    "applied_steps_count"   INTEGER UNSIGNED NOT NULL DEFAULT 0
)`;

export const resolveDatabasePath = (databaseUrl: string): string => {
  if (!databaseUrl) {
    throw new Error('DATABASE_URL is required to apply migrations');
  }
  if (!databaseUrl.startsWith('file:')) {
    throw new Error(`Unsupported DATABASE_URL scheme for SQLite migrations: ${databaseUrl}`);
  }
  const withoutScheme = databaseUrl.slice('file:'.length);
  const queryIndex = withoutScheme.indexOf('?');
  const filePath = queryIndex === -1 ? withoutScheme : withoutScheme.slice(0, queryIndex);
  if (!filePath || filePath === ':memory:') {
    throw new Error(`DATABASE_URL must point to a SQLite file path: ${databaseUrl}`);
  }
  return resolve(filePath);
};

export const applyMigrations = (
  databaseUrl: string,
  migrationsDir = resolve('prisma/migrations')
): string[] => {
  const dbPath = resolveDatabasePath(databaseUrl);
  mkdirSync(dirname(dbPath), { recursive: true });

  const db = new DatabaseSync(dbPath);
  try {
    db.exec(MIGRATIONS_TABLE_SQL);

    const pendingFailed = db
      .prepare(
        `SELECT "migration_name" FROM "_prisma_migrations"
         WHERE "finished_at" IS NULL AND "rolled_back_at" IS NULL
         LIMIT 1`
      )
      .get() as { migration_name: string } | undefined;

    if (pendingFailed) {
      throw new Error(
        `Migration ${pendingFailed.migration_name} failed previously and was not rolled back`
      );
    }

    const appliedRows = db
      .prepare(
        `SELECT "migration_name" FROM "_prisma_migrations"
         WHERE "finished_at" IS NOT NULL AND "rolled_back_at" IS NULL`
      )
      .all() as { migration_name: string }[];
    const applied = new Set(appliedRows.map((row) => row.migration_name));

    const entries = readdirSync(migrationsDir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort((a, b) => a.localeCompare(b));

    const insertMigration = db.prepare(
      `INSERT INTO "_prisma_migrations"
       ("id", "checksum", "finished_at", "migration_name", "logs", "rolled_back_at", "started_at", "applied_steps_count")
       VALUES (?, ?, ?, ?, NULL, NULL, ?, 1)`
    );

    const newlyApplied: string[] = [];
    for (const name of entries) {
      if (applied.has(name)) {
        continue;
      }
      const sqlPath = join(migrationsDir, name, 'migration.sql');
      if (!existsSync(sqlPath)) {
        continue;
      }
      const content = readFileSync(sqlPath);
      const checksum = createHash('sha256').update(content).digest('hex');
      const startedAt = Date.now();

      db.exec('BEGIN');
      try {
        db.exec(content.toString('utf8'));
        insertMigration.run(randomUUID(), checksum, Date.now(), name, startedAt);
        db.exec('COMMIT');
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
      newlyApplied.push(name);
    }

    return newlyApplied;
  } finally {
    db.close();
  }
};

const isMain =
  process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isMain) {
  const applied = applyMigrations(process.env.DATABASE_URL ?? '');
  const summary =
    applied.length === 0
      ? 'No pending migrations.'
      : `Applied ${applied.length} migration(s): ${applied.join(', ')}`;
  process.stdout.write(`${summary}\n`);
}
