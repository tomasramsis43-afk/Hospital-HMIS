import "dotenv/config";
import { assertValidTimeZone } from "../shared/hospital-time.js";

function required(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`Missing required environment variable: ${name}`);
  return value;
}

const jwtSecret = required("JWT_SECRET");
if (Buffer.byteLength(jwtSecret, "utf8") < 32) throw new Error("JWT_SECRET must contain at least 32 bytes");

const hospitalTimezone = process.env.HOSPITAL_TIMEZONE?.trim() || "Africa/Cairo";
assertValidTimeZone(hospitalTimezone);

const databaseSchema = process.env.DATABASE_SCHEMA?.trim() || undefined;
if (databaseSchema && !/^[a-z_][a-z0-9_]*$/.test(databaseSchema)) {
  throw new Error("DATABASE_SCHEMA must be a lowercase SQL identifier (letters, digits, underscore)");
}

export const env = {
  hospitalTimezone,
  nodeEnv: process.env.NODE_ENV ?? "development",
  host: process.env.HOST ?? "0.0.0.0",
  port: Number(process.env.PORT ?? 8080),
  databaseUrl: required("DATABASE_URL"),
  databaseSchema,
  jwtSecret,
  corsOrigin: process.env.CORS_ORIGIN ?? "http://localhost:5173",
};
