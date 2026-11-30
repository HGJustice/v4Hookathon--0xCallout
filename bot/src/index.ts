import path from "node:path";
import { fileURLToPath } from "node:url";
import { serve } from "@hono/node-server";
import { Hono } from "hono";
import { startFactoryWatcher } from "./chain/watcher.js";
import { startExpiryJob } from "./jobs/expire-debates.js";
import { startReplyRecoveryJob } from "./jobs/retry-replies.js";
import { getEnv } from "./lib/env.js";
import { handleMention, type MentionCast } from "./webhook/handle-mention.js";
import { prismaCastStore, type CastStore } from "./webhook/record-cast.js";
import { isValidSignature } from "./webhook/verify.js";

export function createWebhookApp(deps: {
  webhookSecret: string;
  castStore: CastStore;
  handleMention: (cast: MentionCast) => Promise<void>;
}) {
  const app = new Hono();
  const inFlight = new Map<string, Promise<boolean>>();

  app.get("/health", (c) => c.json({ ok: true }));

  app.post("/webhook", async (c) => {
    const rawBody = await c.req.text();
    const signature = c.req.header("x-neynar-signature");

    if (!isValidSignature(rawBody, signature, deps.webhookSecret)) {
      return c.json({ error: "invalid signature" }, 401);
    }

    let event: { type?: string; data?: MentionCast };
    try {
      event = JSON.parse(rawBody) as { type?: string; data?: MentionCast };
    } catch {
      return c.json({ error: "invalid json" }, 400);
    }

    if (event.type !== "cast.created" || !event.data) {
      return c.json({ ok: true });
    }

    const cast = event.data;
    const existing = inFlight.get(cast.hash);
    if (existing) {
      try {
        await existing;
        return c.json({ ok: true, duplicate: true });
      } catch {
        return c.json({ error: "mention processing failed" }, 500);
      }
    }

    const work = (async (): Promise<boolean> => {
      const { alreadyCompleted } = await deps.castStore.beginCast(
        cast.hash,
        cast.author.fid,
      );
      if (alreadyCompleted) return false;

      await deps.handleMention(cast);
      await deps.castStore.markCompleted(cast.hash);
      return true;
    })();

    inFlight.set(cast.hash, work);
    try {
      const handled = await work;
      console.log(handled ? "handled" : "duplicate", cast.hash);
      return c.json({ ok: true });
    } catch (error) {
      console.error("failed to handle mention", cast.hash, error);
      // Return 500 so Neynar retries; handleMention resumes idempotently without
      // duplicating on-chain escrows or Farcaster replies.
      return c.json({ error: "mention processing failed" }, 500);
    } finally {
      inFlight.delete(cast.hash);
    }
  });

  return app;
}

const isEntrypoint =
  process.argv[1] !== undefined &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isEntrypoint) {
  const env = getEnv();
  const app = createWebhookApp({
    webhookSecret: env.NEYNAR_WEBHOOK_SECRET,
    castStore: prismaCastStore,
    handleMention,
  });

  startFactoryWatcher();
  startExpiryJob();
  startReplyRecoveryJob();

  serve({ fetch: app.fetch, port: env.PORT }, (info) => {
    console.log(`bot listening on http://localhost:${info.port}`);
  });
}
