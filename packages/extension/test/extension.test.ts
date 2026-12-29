import { createCipheriv, pbkdf2Sync } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { createNodeHost, credentialsInfo, httpRequest, readLocalAuthFrom, resolveStateDb, type SecretStore } from "../src/nodeHost";
import { openStoredSecret, SAFE_STORAGE_PREFIX } from "../src/safeStorage";
import { setLang } from "@cursor-usage/core";
import { dashboardHtml, levelOf, statusView, summaryText } from "../src/present";
import { route, type ExtensionFacade } from "../src/router";

const dir = mkdtempSync(join(tmpdir(), "cu-ext-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

function memorySecrets(): SecretStore & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    get: async (k) => data.get(k),
    store: async (k, v) => void data.set(k, v),
    delete: async (k) => void data.delete(k),
  };
}

const summary = (over: Partial<Record<string, number>> = {}) =>
  ({
    email: null,
    planName: "Pro",
    unifiedUsedCents: 0,
    individualUsedCents: 1234,
    individualLimitCents: 60000,
    individualRemainingCents: 58766,
    includedUsedCents: 2000,
    includedLimitCents: 2000,
    includedRemainingCents: 0,
    usedPercent: 2,
    topOnDemandModel: null,
    billingCycleStart: "1",
    billingCycleEnd: "2",
    ...over,
  }) as any;

const idle = { state: "idle", runningFull: false, lastError: null, lastSuccessAt: null, consecutiveFailures: 0, retryAt: null } as const;

describe("local auth via node:sqlite", () => {
  it("reads cursorAuth keys read-only", async () => {
    const { DatabaseSync } = (process as any).getBuiltinModule("node:sqlite") as typeof import("node:sqlite");
    const path = join(dir, "state.vscdb");
    const db = new DatabaseSync(path);
    db.exec("CREATE TABLE ItemTable (key TEXT UNIQUE ON CONFLICT REPLACE, value BLOB)");
    const insert = db.prepare("INSERT INTO ItemTable VALUES (?, ?)");
    insert.run("cursorAuth/accessToken", "a.b.c");
    insert.run("cursorAuth/cachedEmail", new TextEncoder().encode("me@x.y"));
    insert.run("workbench.other", "x");
    db.close();
    expect(await readLocalAuthFrom(path)).toEqual({ accessToken: "a.b.c", cachedEmail: "me@x.y" });
    await expect(readLocalAuthFrom(join(dir, "missing.vscdb"))).rejects.toThrow("找不到");
  });

  it("decrypts safe-storage tokens and does not rewrite them", async () => {
    const key = Buffer.from(Array.from({ length: 32 }, (_, i) => i));
    const nonce = Buffer.from(Array.from({ length: 12 }, (_, i) => i));
    const cipher = createCipheriv("aes-256-gcm", key, nonce);
    const body = Buffer.concat([cipher.update("header.payload.sig"), cipher.final(), cipher.getAuthTag()]);
    const stored = SAFE_STORAGE_PREFIX + Buffer.concat([Buffer.from("v10"), nonce, body]).toString("base64");
    expect(openStoredSecret(stored, { key })).toBe("header.payload.sig");
    expect(openStoredSecret("plain.jwt.sig", { key })).toBe("plain.jwt.sig");

    const { DatabaseSync } = (process as any).getBuiltinModule("node:sqlite") as typeof import("node:sqlite");
    const path = join(dir, "encrypted.vscdb");
    const db = new DatabaseSync(path);
    db.exec("CREATE TABLE ItemTable (key TEXT UNIQUE ON CONFLICT REPLACE, value BLOB)");
    db.prepare("INSERT INTO ItemTable VALUES (?, ?)").run("cursorAuth/accessToken", stored);
    db.close();
    const open = (name: string, value: string) => (name === "accessToken" ? openStoredSecret(value, { key }) : value);
    expect(await readLocalAuthFrom(path, open)).toEqual({ accessToken: "header.payload.sig" });
    const check = new DatabaseSync(path, { readOnly: true });
    const row = check.prepare("SELECT value FROM ItemTable WHERE key = ?").get("cursorAuth/accessToken") as { value: string };
    check.close();
    expect(row.value).toBe(stored);
  });

  it("decrypts macOS safe-storage with the Keychain password", () => {
    const password = "cursor-test-password";
    const key = pbkdf2Sync(password, "saltysalt", 1003, 16, "sha1");
    const cipher = createCipheriv("aes-128-cbc", key, Buffer.alloc(16, 0x20));
    const body = Buffer.concat([cipher.update("header.payload.sig"), cipher.final()]);
    const stored = SAFE_STORAGE_PREFIX + Buffer.concat([Buffer.from("v10"), body]).toString("base64");
    expect(openStoredSecret(stored, { macPassword: password })).toBe("header.payload.sig");
    expect(() => openStoredSecret(stored, { macPassword: "wrong" })).toThrow("无法解密");
  });

  it("finds state.vscdb next to the extension's global storage", () => {
    const storage = join(dir, "qinvnb.cursor-usage");
    expect(resolveStateDb("", storage, {})).toBe(join(dir, "state.vscdb"));
    expect(resolveStateDb("  C:/custom.vscdb ", storage, {})).toBe("C:/custom.vscdb");
  });
});

describe("node host", () => {
  it("only talks to Cursor hosts", async () => {
    await expect(httpRequest({ url: "https://example.com/x", method: "GET", headers: {}, timeoutMs: 1000 })).rejects.toThrow("blocked");
    const fake = (async () => new Response('{"ok":1}', { status: 201, headers: { "Retry-After": "3" } })) as typeof fetch;
    const res = await httpRequest({ url: "https://api2.cursor.sh/x", method: "POST", headers: {}, body: "{}", timeoutMs: 1000 }, fake);
    expect(res).toEqual({ status: 201, headers: { "content-type": "text/plain;charset=UTF-8", "retry-after": "3" }, body: '{"ok":1}' });
  });

  it("keeps manual credentials in secret storage and never writes Cursor's db", async () => {
    const secrets = memorySecrets();
    const host = createNodeHost({
      store: { read: async () => null, write: async () => {} },
      secrets,
      settings: () => ({ authSource: "manual", persistLocalRefresh: true, alertsEnabled: true, refreshSeconds: 60 }),
      stateDbOverride: () => "",
      globalStorageDir: dir,
      notify: async () => {},
      onReport: () => {},
      env: {},
    });
    await host.saveCredentials({ accessToken: " header.payload.signature ", email: "a@b.c" });
    expect(await host.getCredentials()).toEqual({ accessToken: "header.payload.signature", refreshToken: "", email: "a@b.c" });
    expect((await credentialsInfo(secrets)).tokenPreview).toBe("…ignature");
    await host.saveCredentials({ accessToken: "crsr_secretvalue" });
    expect((await credentialsInfo(secrets)).tokenPreview).toBe("crsr_…");
    await expect(host.writeLocalAuth({ accessToken: "x" })).rejects.toThrow();
    expect((await host.loadSettings()).persistLocalRefresh).toBe(false);
  });
});

describe("status bar", () => {
  it("auto mode shows included until exhausted, then on-demand", () => {
    expect(statusView(summary({ includedUsedCents: 500 }), idle, "auto").text).toBe("$(pulse) 套餐内 25%");
    expect(statusView(summary({ includedUsedCents: 500 }), idle, "auto").tooltip).toContain("| 套餐内 | 25% | 75% | $5.00 | $20 |");
    expect(statusView(summary(), idle, "auto").text).toBe("$(pulse) 个人按需 2%");
    expect(statusView(summary({ individualLimitCents: 0 }), idle, "auto").text).toBe("$(pulse) 个人按需 $12.34");
    expect(statusView(summary({ individualLimitCents: 0 }), idle, "auto").tooltip).toContain("| 个人按需 | — | — | $12.34 | — |");
    expect(statusView(summary(), idle, "both").text).toBe("$(pulse) 套餐内 100% · 个人按需 2%");
    expect(summaryText(summary({ includedUsedCents: 500 }))).toContain("套餐内：已用 25%（$5.00 / $20）");
  });

  it("shows both included pools and swaps any full pool for on-demand in auto mode", () => {
    const pools = summary({ autoPercentUsed: 10.4, apiPercentUsed: 62 });
    expect(statusView(pools, idle, "auto").text).toBe("$(pulse) Cursor 模型 10% · Other 模型 62%");
    expect(statusView(pools, idle, "included").level).toBe("ok");

    const apiDone = summary({ autoPercentUsed: 10.4, apiPercentUsed: 100 });
    expect(statusView(apiDone, idle, "auto").text).toBe("$(pulse) Cursor 模型 10% · 个人按需 2%");
    expect(statusView(apiDone, idle, "auto").level).toBe("ok");
    expect(statusView(apiDone, idle, "included").level).toBe("danger");
    expect(statusView(apiDone, idle, "both").text).toBe("$(pulse) Cursor 模型 10% · Other 模型 100% · 个人按需 2%");
    expect(statusView(apiDone, idle, "auto").tooltip).toContain("| 套餐内 · Other 模型（API） | 100% | 0% | — | — |");
    expect(statusView(apiDone, idle, "auto").tooltip).toContain("| 个人按需 | 2% | 98% | $12.34 | $600 |");
    expect(summaryText(apiDone)).toContain("套餐内 · Cursor 模型（Auto）：已用 10%");
    expect(summaryText(apiDone)).toContain("套餐内 · Other 模型（API）：已用 100%");
    expect(summaryText(apiDone)).toContain("个人按需：已用 2%（$12.34 / $600，剩余 $587.66）");

    const withCosts = summary({ autoPercentUsed: 10.4, apiPercentUsed: 100, autoCostCents: 125, apiCostCents: 9850 });
    expect(statusView(withCosts, idle, "auto").text).toBe("$(pulse) Cursor 模型 10% · 个人按需 2%");
    expect(statusView(withCosts, idle, "auto").tooltip).toContain("| 套餐内 · Cursor 模型（Auto） | 10% | 90% | $1.25 | ~$12 |");
    expect(statusView(withCosts, idle, "auto").tooltip).toContain("| 套餐内 · Other 模型（API） | 100% | 0% | $98.50 | ~$99 |");
    expect(summaryText(withCosts)).toContain("套餐内 · Cursor 模型（Auto）：已用 10%（API 价 $1.25 / ~$12）");
    expect(summaryText(withCosts)).toContain("套餐内 · Other 模型（API）：已用 100%（API 价 $98.50 / ~$99）");

    const tinyAuto = summary({ autoPercentUsed: 0, apiPercentUsed: 15.6, autoCostCents: 49, apiCostCents: 3104, apiLimitCents: 19800 });
    expect(statusView(tinyAuto, idle, "auto").tooltip).toContain("| 套餐内 · Cursor 模型（Auto） | 0% | 100% | $0.49 | — |");
    expect(statusView(tinyAuto, idle, "auto").tooltip).toContain("| 套餐内 · Other 模型（API） | 16% | 84% | $31.04 | ~$198 |");

    const autoDone = summary({ autoPercentUsed: 100, apiPercentUsed: 62 });
    expect(statusView(autoDone, idle, "auto").text).toBe("$(pulse) Other 模型 62% · 个人按需 2%");
    expect(statusView(autoDone, idle, "auto").level).toBe("ok");

    const bothDone = summary({ autoPercentUsed: 100, apiPercentUsed: 100 });
    expect(statusView(bothDone, idle, "auto").text).toBe("$(pulse) 个人按需 2%");
    expect(statusView(bothDone, idle, "auto").level).toBe("ok");
  });

  it("shows this cycle's tokens in the tooltip and summary", () => {
    const s = { ...summary(), tokens: { inputTokens: 12_000, outputTokens: 960_000, cacheReadTokens: 258_900_000, cacheWriteTokens: 4_000, total: 259_876_000 } };
    expect(statusView(s, idle, "auto").tooltip).toContain("本周期 Token：259.9M（输入 12.0K · 输出 960.0K · 缓存读取 258.9M · 缓存写入 4.0K）");
    expect(summaryText(s)).toContain("本周期 Token：259.9M");
    expect(summaryText(summary())).not.toContain("Token");
  });

  it("speaks English when the language is English", () => {
    setLang("en");
    try {
      const pools = summary({ autoPercentUsed: 10.4, apiPercentUsed: 100, autoCostCents: 125, apiCostCents: 9850 });
      expect(statusView(pools, idle, "included").text).toBe("$(pulse) Cursor models 10% · Other models 100%");
      expect(statusView(pools, idle, "auto").text).toBe("$(pulse) Cursor models 10% · On-demand 2%");
      expect(statusView(summary({ autoPercentUsed: 100, apiPercentUsed: 100 }), idle, "auto").text).toBe("$(pulse) On-demand 2%");
      expect(statusView(pools, idle, "auto").tooltip).toContain("| Included · Cursor models (Auto) | 10% | 90% | $1.25 | ~$12 |");
      expect(statusView(pools, idle, "auto").tooltip).toContain("| Included · Other models (API) | 100% | 0% | $98.50 | ~$99 |");
      expect(statusView(pools, idle, "auto").tooltip).toContain("| On-demand | 2% | 98% | $12.34 | $600 |");
      expect(summaryText(pools)).toContain("Included · Cursor models (Auto): 10% used ($1.25 / ~$12 API)");
      expect(summaryText(pools)).toContain("Included · Other models (API): 100% used ($98.50 / ~$99 API)");
      expect(summaryText(pools)).toContain("On-demand: 2% used ($12.34 / $600, $587.66 left)");
      expect(summaryText(null)).toBe("Cursor usage: not synced yet");
    } finally {
      setLang("zh");
    }
  });

  it("colors by threshold", () => {
    expect(levelOf(50, 100)).toBe("ok");
    expect(levelOf(85, 100)).toBe("warn");
    expect(levelOf(96, 100)).toBe("danger");
    expect(levelOf(60, 100, [50, 70])).toBe("warn");
    expect(statusView(summary(), idle, "included").level).toBe("danger");
  });

  it("placeholder before the first sync", () => {
    expect(statusView(null, idle, "auto").text).toContain("sync~spin");
    expect(summaryText(null)).toContain("尚未同步");
  });
});

describe("webview", () => {
  it("adds a CSP and nonces every script", () => {
    const html = dashboardHtml('<html><head><title>x</title></head><body><script type="module">1</script><script>2</script></body></html>', "N0NCE", "vscode-resource:");
    expect(html).toContain("Content-Security-Policy");
    expect(html).toContain("script-src 'nonce-N0NCE'");
    // The two page scripts plus the injected locale script.
    expect(html.match(/<script nonce="N0NCE"/g)).toHaveLength(3);
    expect(html).not.toContain("connect-src");
  });

  it("passes the editor locale to the page, escaped", () => {
    const html = dashboardHtml("<html><head></head><body></body></html>", "N", "x:", "en</script><b>");
    expect(html).toContain('window.__cursorUsageLocale="en\\u003c/script>\\u003cb>"');
    expect(html).not.toContain("</script><b>");
  });
});

describe("router", () => {
  const facade = {
    refresh: async (o: unknown) => ({ refreshed: o }),
    loadSettings: async () => ({ a: 1 }),
    saveSettings: async () => {
      throw new Error("nope");
    },
  } as unknown as ExtensionFacade;

  it("dispatches known methods and reports errors", async () => {
    expect(await route(facade, { id: 1, method: "refresh", args: [{ full: true }] })).toEqual({ type: "response", id: 1, ok: true, result: { refreshed: { full: true } } });
    expect(await route(facade, { id: 2, method: "saveSettings", args: [{}] })).toEqual({ type: "response", id: 2, ok: false, error: "nope" });
    expect(await route(facade, { id: 3, method: "constructor" })).toMatchObject({ ok: false, error: "unknown method: constructor" });
  });
});
