import type { KeyValueStore } from "./handleService.js";

/**
 * Upstash Redis over its REST API, so the serverless function needs no
 * driver. Vercel's Upstash integration sets KV_REST_API_URL and
 * KV_REST_API_TOKEN; a direct Upstash database uses the UPSTASH_ names.
 */
export const redisStoreFromEnv = (env: Record<string, string | undefined> = process.env): KeyValueStore | null => {
  const url = env.KV_REST_API_URL || env.UPSTASH_REDIS_REST_URL;
  const token = env.KV_REST_API_TOKEN || env.UPSTASH_REDIS_REST_TOKEN;
  if (!url || !token) return null;

  const command = async (args: string[]): Promise<unknown> => {
    const response = await fetch(url, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify(args),
    });
    if (!response.ok) throw new Error(`Handle store error ${response.status}`);
    const body = (await response.json()) as { result?: unknown; error?: string };
    if (body.error) throw new Error(body.error);
    return body.result ?? null;
  };

  return {
    get: async (key) => {
      const result = await command(["GET", key]);
      return typeof result === "string" ? result : null;
    },
    set: async (key, value) => {
      await command(["SET", key, value]);
    },
    setIfAbsent: async (key, value) => (await command(["SET", key, value, "NX"])) === "OK",
    del: async (key) => {
      await command(["DEL", key]);
    },
  };
};
