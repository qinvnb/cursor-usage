/**
 * Decrypt Cursor's `cursor-safe-storage:v1:` auth secrets.
 *
 * On Windows, Cursor stores accessToken and refreshToken with Electron
 * safeStorage: a DPAPI-wrapped AES-256 key in Local State, then a `v10`
 * AES-GCM blob. The plaintext stays in memory and is never written back.
 */
import { execFileSync } from "node:child_process";
import { createDecipheriv } from "node:crypto";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { L } from "@cursor-usage/core";

export const SAFE_STORAGE_PREFIX = "cursor-safe-storage:v1:";
const SECRET_KEYS = new Set(["accessToken", "refreshToken"]);

let cachedKey: Buffer | null = null;

function own(message: string): Error {
  const error = new Error(message);
  error.name = "SafeStorageError";
  return error;
}

function fail(): Error {
  return own(
    L(
      "无法解密 Cursor 登录令牌。请确认 Cursor 已在本机登录后重试。",
      "Could not decrypt the Cursor sign-in token. Make sure Cursor is signed in on this machine, then try again.",
    ),
  );
}

export function localStatePath(env: NodeJS.ProcessEnv = process.env): string {
  if (process.platform === "darwin") return join(homedir(), "Library", "Application Support", "Cursor", "Local State");
  if (process.platform === "win32") return join(env.APPDATA || "", "Cursor", "Local State");
  return join(homedir(), ".config", "Cursor", "Local State");
}

export function openAuthValue(name: string, value: string, open: (value: string) => string = openStoredSecret): string {
  if (!SECRET_KEYS.has(name) || !value.startsWith(SAFE_STORAGE_PREFIX)) return value;
  return open(value);
}

export function openStoredSecret(value: string, options: { key?: Buffer; unprotect?: (blob: Buffer) => Buffer; localStatePath?: string } = {}): string {
  if (!value.startsWith(SAFE_STORAGE_PREFIX)) return value;
  try {
    const blob = Buffer.from(value.slice(SAFE_STORAGE_PREFIX.length), "base64");
    const plain = blob.subarray(0, 3).toString("utf8") === "v10" ? decryptV10(blob, options) : (options.unprotect ?? dpapiUnprotect)(blob);
    const text = plain.toString("utf8");
    if (!text) throw fail();
    return text;
  } catch (error) {
    if (error instanceof Error && error.name === "SafeStorageError") throw error;
    throw fail();
  }
}

function decryptV10(blob: Buffer, options: { key?: Buffer; unprotect?: (blob: Buffer) => Buffer; localStatePath?: string }): Buffer {
  if (blob.length < 3 + 12 + 16) throw fail();
  const key = options.key ?? encryptionKey(options.unprotect ?? dpapiUnprotect, options.localStatePath);
  const nonce = blob.subarray(3, 15);
  const body = blob.subarray(15);
  const decipher = createDecipheriv("aes-256-gcm", key, nonce);
  decipher.setAuthTag(body.subarray(body.length - 16));
  return Buffer.concat([decipher.update(body.subarray(0, body.length - 16)), decipher.final()]);
}

function encryptionKey(unprotect: (blob: Buffer) => Buffer, statePath?: string): Buffer {
  if (!statePath && cachedKey) return cachedKey;
  const path = statePath ?? localStatePath();
  let raw: Buffer;
  try {
    const encoded = JSON.parse(readFileSync(path, "utf8")).os_crypt.encrypted_key as string;
    raw = Buffer.from(encoded, "base64");
  } catch {
    throw own(L(`找不到 Cursor 的加密密钥：${path}`, `Cursor's encryption key was not found: ${path}`));
  }
  if (raw.subarray(0, 5).toString("utf8") === "DPAPI") raw = raw.subarray(5);
  const key = unprotect(raw);
  if (key.length !== 32) throw fail();
  if (!statePath) cachedKey = key;
  return key;
}

function dpapiUnprotect(data: Buffer): Buffer {
  if (process.platform !== "win32") {
    throw own(L("当前系统还不能解密 Cursor 的登录令牌。", "Decrypting Cursor sign-in tokens is not supported on this system yet."));
  }
  const script = `
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Security
$b64 = [Console]::In.ReadToEnd().Trim()
$secret = [Convert]::FromBase64String($b64)
$plain = [System.Security.Cryptography.ProtectedData]::Unprotect($secret, $null, [System.Security.Cryptography.DataProtectionScope]::CurrentUser)
[Console]::Out.Write([Convert]::ToBase64String($plain))
`;
  const exe = join(process.env.SystemRoot || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  try {
    const out = execFileSync(exe, ["-NoProfile", "-NonInteractive", "-Command", script], {
      input: data.toString("base64"),
      encoding: "utf8",
      windowsHide: true,
      timeout: 20_000,
    }).trim();
    return Buffer.from(out, "base64");
  } catch {
    throw fail();
  }
}
