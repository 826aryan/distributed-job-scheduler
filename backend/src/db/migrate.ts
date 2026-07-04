/**
 * Migration runner. Applies every *.sql file in ./migrations in lexical order,
 * tracking applied files in a schema_migrations table so it is idempotent.
 *
 * Usage: npm run migrate
 */
import fs from "fs";
import path from "path";
import { pool, closePool } from "./pool";

const MIGRATIONS_DIR = path.join(__dirname, "migrations");

async function ensureMigrationsTable(): Promise<void> {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      filename    TEXT PRIMARY KEY,
      applied_at  TIMESTAMPTZ NOT NULL DEFAULT now()
    )
  `);
}

async function appliedMigrations(): Promise<Set<string>> {
  const { rows } = await pool.query<{ filename: string }>(
    "SELECT filename FROM schema_migrations"
  );
  return new Set(rows.map((r) => r.filename));
}

async function run(): Promise<void> {
  await ensureMigrationsTable();
  const applied = await appliedMigrations();

  const files = fs
    .readdirSync(MIGRATIONS_DIR)
    .filter((f) => f.endsWith(".sql"))
    .sort();

  for (const file of files) {
    if (applied.has(file)) {
      console.log(`= skip   ${file} (already applied)`);
      continue;
    }
    const sql = fs.readFileSync(path.join(MIGRATIONS_DIR, file), "utf8");
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(sql);
      await client.query(
        "INSERT INTO schema_migrations(filename) VALUES ($1)",
        [file]
      );
      await client.query("COMMIT");
      console.log(`+ apply  ${file}`);
    } catch (err) {
      await client.query("ROLLBACK");
      console.error(`x failed ${file}:`, (err as Error).message);
      throw err;
    } finally {
      client.release();
    }
  }
  console.log("Migrations complete.");
}

run()
  .then(() => closePool())
  .then(() => process.exit(0))
  .catch(async (err) => {
    console.error(err);
    await closePool();
    process.exit(1);
  });
