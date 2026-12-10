/**
 * API keys. The team ALWAYS comes from the key, never from what the user types.
 * keys.json stores only SHA-256 hashes, so reading the file does not reveal a usable key.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import type { IncomingHttpHeaders } from "node:http";
import { config } from "./config.js";

interface KeyEntry { team: string; revoked?: boolean; label?: string }
export interface Identity { team: string; keyId: string }

let keys: Record<string, KeyEntry> | undefined;
const loadKeys = () => (keys ??= JSON.parse(fs.readFileSync(config.keysFile, "utf8")) as Record<string, KeyEntry>);

/** Accepts "X-API-Key: <key>" or "Authorization: Bearer <key>". */
export function keyFromHeaders(headers: IncomingHttpHeaders): string | undefined {
  const direct = headers["x-api-key"];
  if (typeof direct === "string" && direct) return direct;
  const auth = headers.authorization ?? "";
  return auth.toLowerCase().startsWith("bearer ") ? auth.slice(7) : undefined;
}

/**
 * Returns the identity, or { keyId } only when the key is unknown or revoked, or {} when it is missing.
 * keyId is the first 8 characters of the hash: safe to write in logs.
 */
export function identify(rawKey: string | undefined): Partial<Identity> {
  if (!rawKey) return {};
  const digest = crypto.createHash("sha256").update(rawKey.trim()).digest("hex");
  const entry = loadKeys()[digest];
  const keyId = digest.slice(0, 8);
  return entry && !entry.revoked ? { team: entry.team, keyId } : { keyId };
}
