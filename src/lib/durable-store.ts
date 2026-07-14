import { createHash } from "node:crypto";
import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import path from "node:path";

export type DurableStoreBackend = "redis" | "filesystem" | "unavailable";
export type DurableStoreStatus = {
  backend: DurableStoreBackend;
  configured: boolean;
  shared: boolean;
  durable: boolean;
  detail: string;
};

const namespace = "axiom-flow:v1";
const localLocks = new Map<string, Promise<void>>();

function selectedBackend(): DurableStoreBackend {
  const explicit = process.env.PERSISTENCE_BACKEND?.toLowerCase();
  if (explicit === "redis") return "redis";
  if (explicit === "filesystem") return "filesystem";
  if (process.env.UPSTASH_REDIS_REST_URL && process.env.UPSTASH_REDIS_REST_TOKEN) return "redis";
  return process.env.NODE_ENV === "production" ? "unavailable" : "filesystem";
}

export function getDurableStoreStatus(): DurableStoreStatus {
  const backend = selectedBackend();
  if (backend === "redis") {
    const configured = Boolean(process.env.UPSTASH_REDIS_REST_URL && process.env.UPSTASH_REDIS_REST_TOKEN);
    return { backend, configured, shared: true, durable: configured, detail: configured ? "Upstash Redis REST" : "Missing UPSTASH_REDIS_REST_URL or UPSTASH_REDIS_REST_TOKEN" };
  }
  if (backend === "filesystem") {
    const explicit = process.env.PERSISTENCE_BACKEND === "filesystem" || process.env.NODE_ENV !== "production";
    return { backend, configured: explicit, shared: false, durable: explicit, detail: "Single-instance filesystem; production requires a mounted persistent volume" };
  }
  return { backend, configured: false, shared: false, durable: false, detail: "Set PERSISTENCE_BACKEND=redis or explicitly configure filesystem persistence" };
}

const qualified = (key: string) => `${namespace}:${key}`;
const storeDirectory = () => process.env.PERSISTENCE_DIR || path.join(process.cwd(), ".data", "shared-store");
const filePath = (key: string) => path.join(storeDirectory(), `${createHash("sha256").update(qualified(key)).digest("hex")}.json`);

async function redisCommand<T>(args: Array<string | number>): Promise<T> {
  const status = getDurableStoreStatus();
  if (status.backend !== "redis" || !status.configured) throw new Error(status.detail);
  const response = await fetch(process.env.UPSTASH_REDIS_REST_URL!, {
    method: "POST",
    headers: { Authorization: `Bearer ${process.env.UPSTASH_REDIS_REST_TOKEN!}`, "Content-Type": "application/json" },
    body: JSON.stringify(args),
    cache: "no-store",
    signal: AbortSignal.timeout(8_000),
  });
  const payload = await response.json() as { result?: T; error?: string };
  if (!response.ok || payload.error) throw new Error(payload.error || `Durable Redis returned HTTP ${response.status}`);
  return payload.result as T;
}

async function writeFilesystem<T>(key: string, value: T) {
  const directory = storeDirectory();
  await mkdir(directory, { recursive: true });
  const target = filePath(key);
  const temporary = `${target}.${process.pid}.${crypto.randomUUID()}.tmp`;
  await writeFile(temporary, JSON.stringify({ key: qualified(key), value }), "utf8");
  await rename(temporary, target);
}

export async function getDurableJson<T>(key: string): Promise<T | null> {
  const status = getDurableStoreStatus();
  if (!status.configured) throw new Error(status.detail);
  if (status.backend === "redis") {
    const value = await redisCommand<string | null>(["GET", qualified(key)]);
    return value === null ? null : JSON.parse(value) as T;
  }
  try {
    const payload = JSON.parse(await readFile(filePath(key), "utf8")) as { key?: string; value?: T };
    return payload.key === qualified(key) && "value" in payload ? payload.value ?? null : null;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

export async function setDurableJson<T>(key: string, value: T): Promise<void> {
  const status = getDurableStoreStatus();
  if (!status.configured) throw new Error(status.detail);
  if (status.backend === "redis") await redisCommand<string>(["SET", qualified(key), JSON.stringify(value)]);
  else await writeFilesystem(key, value);
}

export async function addDurableSetMember(key: string, member: string): Promise<void> {
  const status = getDurableStoreStatus();
  if (!status.configured) throw new Error(status.detail);
  if (status.backend === "redis") {
    await redisCommand<number>(["SADD", qualified(key), member]);
    return;
  }
  await withDurableLock(`set:${key}`, async () => {
    const members = new Set(await getDurableJson<string[]>(`set:${key}`) ?? []);
    members.add(member);
    await setDurableJson(`set:${key}`, [...members].sort());
  });
}

export async function getDurableSetMembers(key: string): Promise<string[]> {
  const status = getDurableStoreStatus();
  if (!status.configured) throw new Error(status.detail);
  return status.backend === "redis"
    ? await redisCommand<string[]>(["SMEMBERS", qualified(key)])
    : await getDurableJson<string[]>(`set:${key}`) ?? [];
}

export async function probeDurableStore(): Promise<DurableStoreStatus> {
  const status = getDurableStoreStatus();
  if (!status.configured) return status;
  try {
    if (status.backend === "redis") await redisCommand<string>(["PING"]);
    else {
      const key = `health:${process.pid}`;
      await setDurableJson(key, { checkedAt: Date.now() });
      await unlink(filePath(key)).catch(() => undefined);
    }
    return status;
  } catch (error) {
    return { ...status, durable: false, detail: error instanceof Error ? error.message : "Persistence probe failed" };
  }
}

export async function withDurableLock<T>(key: string, task: () => Promise<T>): Promise<T> {
  const status = getDurableStoreStatus();
  if (status.backend === "redis") {
    const token = crypto.randomUUID();
    let acquired = false;
    for (let attempt = 0; attempt < 20 && !acquired; attempt += 1) {
      acquired = (await redisCommand<string | null>(["SET", qualified(`lock:${key}`), token, "NX", "PX", 10_000])) === "OK";
      if (!acquired) await new Promise((resolve) => setTimeout(resolve, 25 + attempt * 10));
    }
    if (!acquired) throw new Error(`Durable lock timeout for ${key}`);
    try { return await task(); }
    finally {
      await redisCommand<number>(["EVAL", "if redis.call('get',KEYS[1]) == ARGV[1] then return redis.call('del',KEYS[1]) else return 0 end", 1, qualified(`lock:${key}`), token]).catch(() => undefined);
    }
  }
  const previous = localLocks.get(key) ?? Promise.resolve();
  let release: () => void = () => undefined;
  const current = new Promise<void>((resolve) => { release = resolve; });
  const chain = previous.then(() => current);
  localLocks.set(key, chain);
  await previous;
  try { return await task(); }
  finally {
    release();
    if (localLocks.get(key) === chain) localLocks.delete(key);
  }
}
