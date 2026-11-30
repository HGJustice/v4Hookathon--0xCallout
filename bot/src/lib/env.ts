import "dotenv/config";
import { z } from "zod";

const address = z
  .string()
  .regex(/^0x[a-fA-F0-9]{40}$/, "must be a 0x-prefixed 40-character hex address");

const privateKey = z
  .string()
  .regex(/^0x[a-fA-F0-9]{64}$/, "must be a 0x-prefixed 64-character hex private key");

const schema = z.object({
  NEYNAR_API_KEY: z.string().min(1),
  NEYNAR_WEBHOOK_SECRET: z.string().min(1),
  BOT_FID: z.coerce.number().int().positive(),
  BOT_SIGNER_UUID: z.string().min(1),
  BOT_PRIVATE_KEY: privateKey,
  RPC_URL: z.string().url(),
  FACTORY_ADDRESS: address,
  CHAIN_ID: z.coerce.number().int().positive(),
  APP_URL: z.string().url(),
  DATABASE_URL: z.string().startsWith("postgresql://"),
  PORT: z.coerce.number().int().positive(),
});

export type Env = z.infer<typeof schema>;

let cachedEnv: Env | null = null;

export function getEnv(): Env {
  if (cachedEnv) return cachedEnv;

  const parsed = schema.safeParse(process.env);
  if (!parsed.success) {
    console.error("Invalid env configuration!");
    for (const issue of parsed.error.issues) {
      console.error(`${issue.path.join(".")}: ${issue.message}`);
    }
    process.exit(1);
  }

  cachedEnv = parsed.data;
  return cachedEnv;
}
