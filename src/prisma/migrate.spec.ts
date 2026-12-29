import { createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { applyMigrations, resolveDatabasePath } from './migrate.js';

describe('resolveDatabasePath', () => {
  it('parses file: URLs with and without query strings', () => {
    expect(resolveDatabasePath('file:/data/merge-verdict.db')).toBe('/data/merge-verdict.db');
    expect(resolveDatabasePath('file:/data/merge-verdict.db?connection_limit=1')).toBe(
      '/data/merge-verdict.db'
    );
  });

  it('rejects empty, non-file, and in-memory URLs', () => {
    expect(() => resolveDatabasePath('')).toThrow('DATABASE_URL is required');
    expect(() => resolveDatabasePath('postgresql://localhost/db')).toThrow('Unsupported');
    expect(() => resolveDatabasePath('file::memory:')).toThrow('SQLite file path');
  });
});

describe('applyMigrations', () => {
  let rootDir: string;
  let migrationsDir: string;
  let dbPath: string;
  let dbUrl: string;

  const addMigration = (name: string, sql: string): string => {
    const dir = join(migrationsDir, name);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'migration.sql'), sql, 'utf8');
    return createHash('sha256').update(sql).digest('hex');
  };

  beforeEach(() => {
    rootDir = mkdtempSync(join(tmpdir(), 'merge-verdict-migrate-'));
    migrationsDir = join(rootDir, 'migrations');
    mkdirSync(migrationsDir, { recursive: true });
    dbPath = join(rootDir, 'nested', 'test.db');
    dbUrl = `file:${dbPath}`;
  });

  afterEach(() => {
    rmSync(rootDir, { recursive: true, force: true });
  });

  it('creates missing parent dirs, applies migrations in order, and records Prisma-compatible rows', () => {
    const firstHash = addMigration(
      '20260101000001_init',
      'CREATE TABLE "Item" ("id" INTEGER PRIMARY KEY);'
    );
    const secondHash = addMigration(
      '20260101000002_add_name',
      'ALTER TABLE "Item" ADD COLUMN "name" TEXT;'
    );

    expect(applyMigrations(dbUrl, migrationsDir)).toStrictEqual([
      '20260101000001_init',
      '20260101000002_add_name',
    ]);
    // Re-running is a no-op.
    expect(applyMigrations(dbUrl, migrationsDir)).toStrictEqual([]);

    const db = new DatabaseSync(dbPath, { readOnly: true });
    try {
      const rows = db
        .prepare(
          'SELECT migration_name, checksum, applied_steps_count, finished_at, rolled_back_at FROM "_prisma_migrations" ORDER BY migration_name'
        )
        .all() as {
        migration_name: string;
        checksum: string;
        applied_steps_count: number;
        finished_at: number | null;
        rolled_back_at: number | null;
      }[];

      expect(rows).toHaveLength(2);
      expect(rows[0]).toMatchObject({
        migration_name: '20260101000001_init',
        checksum: firstHash,
        applied_steps_count: 1,
        rolled_back_at: null,
      });
      expect(typeof rows[0].finished_at).toBe('number');
      expect(rows[1]).toMatchObject({
        migration_name: '20260101000002_add_name',
        checksum: secondHash,
        applied_steps_count: 1,
        rolled_back_at: null,
      });
    } finally {
      db.close();
    }
  });

  it('rolls back a failing migration without recording it as applied', () => {
    addMigration('20260101000001_init', 'CREATE TABLE "Item" ("id" INTEGER PRIMARY KEY);');
    addMigration('20260101000002_bad', 'CREATE TABLE "Partial" ("id" INT); INVALID SQL;');

    expect(() => applyMigrations(dbUrl, migrationsDir)).toThrow('syntax error');

    const db = new DatabaseSync(dbPath, { readOnly: true });
    try {
      const tables = db
        .prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'Partial'`)
        .all();
      expect(tables).toStrictEqual([]);
      const applied = db.prepare('SELECT migration_name FROM "_prisma_migrations"').all() as {
        migration_name: string;
      }[];
      expect(applied.map((row) => row.migration_name)).toStrictEqual(['20260101000001_init']);
    } finally {
      db.close();
    }
  });

  it('refuses to run when a previous migration failed without rollback', () => {
    applyMigrations(dbUrl, migrationsDir);
    const db = new DatabaseSync(dbPath);
    try {
      db.prepare(
        `INSERT INTO "_prisma_migrations" ("id", "checksum", "finished_at", "migration_name", "rolled_back_at", "started_at", "applied_steps_count")
         VALUES ('id-1', 'abc', NULL, '20260101000001_broken', NULL, 1000, 0)`
      ).run();
    } finally {
      db.close();
    }

    expect(() => applyMigrations(dbUrl, migrationsDir)).toThrow(
      'Migration 20260101000001_broken failed previously'
    );
  });
});
