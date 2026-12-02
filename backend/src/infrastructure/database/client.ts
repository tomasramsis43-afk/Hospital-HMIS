import { createClient } from "@libsql/client";
import { env } from "../../config/env.js";

// Server-side only. Never expose this client or its token to the browser.
export const database = createClient({
  url: env.tursoUrl,
  authToken: env.tursoAuthToken,
  concurrency: 10,
});

export async function verifyDatabaseConnection(): Promise<void> {
  await database.execute("SELECT 1 AS health");
}
