import { runMigrations } from "../src/infrastructure/database/migrate.js";
import { database } from "../src/infrastructure/database/client.js";

try {
  await runMigrations();
  process.stdout.write("Database migrations completed.\n");
} catch (error) {
  process.stderr.write(`Database migration failed: ${String(error)}\n`);
  process.exitCode = 1;
} finally {
  database.close();
}
