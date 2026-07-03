import { z } from "zod";
import process from "node:process";

const configSchema = z.object({
  PORT: z.coerce.number().int().min(1).max(65535).default(8080),
  ALLOWED_ORIGINS: z
    .string()
    .default(
      "http://localhost:5173,http://localhost:3000,http://localhost:8080,http://localhost:8081",
    ),
  SNAPSHOT_FILE: z.string().default("./data/awareness-snapshot.json"),
  SNAPSHOT_TTL_MS: z.coerce
    .number()
    .int()
    .positive()
    .default(1000 * 60 * 30),
});

const parsedConfig = configSchema.parse(process.env);

const normalizedAllowedOrigins = parsedConfig.ALLOWED_ORIGINS.split(",")
  .map((origin) => origin.trim())
  .filter((origin) => origin.length > 0);

export const config = {
  port: parsedConfig.PORT,
  allowedOrigins: normalizedAllowedOrigins,
  allowAllOrigins: normalizedAllowedOrigins.includes("*"),
  snapshotFile: parsedConfig.SNAPSHOT_FILE,
  snapshotTtlMs: parsedConfig.SNAPSHOT_TTL_MS,
};

export const isOriginAllowed = (originHeader: string | undefined): boolean => {
  if (config.allowAllOrigins) {
    return true;
  }

  if (!originHeader) {
    return true;
  }

  return config.allowedOrigins.includes(originHeader);
};
