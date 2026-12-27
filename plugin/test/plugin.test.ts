import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import WebSocket from "ws";
import type { ServerEvent } from "@karakuri/plugin-sdk";
import { BotEventFilter } from "../src/filter.js";
import { NodeHub } from "../src/hub.js";
import { KEY_HEADER, openLink } from "../src/link.js";
import { NotificationQueue } from "../src/queue.js";
import { ConfigStore, settingsPage } from "../src/settings.js";
import { cleanForSpeech } from "../src/speech.js";
import { appToolResult, createToolDriver } from "../src/tools.js";
import { Unseen } from "../src/unseen.js";

const silent = { info() {}, warn() {} };
const names = new Map([
  ["bot1", "ハル"],
  ["bot2", "ナツ"],
]);
const all = { bots: new Set<string>(), forwardPcReplies: false };

const ev = (agentId: string, event: Record<string, unknown>, sessionId = "s1") => ({ agentId, sessionId, event }) as unknown as ServerEvent;
const started = (runId: string, msg: Record<string, unknown> = {}) => ({ type: "run.started", runId, sessionId: "s1", userMessage: { role: "user", parts: [], meta: {}, ...msg } });
const said = (runId: string, text: string) => ({ type: "message.completed", runId, message: { role: "assistant", parts: [{ type: "text", text }], meta: {} } });
const completed = (runId: string) => ({ type: "run.completed", runId, usage: {} });

describe("speech", () => {
  it("removes markdown, code and URLs", () => {
    expect(cleanForSpeech("# 見出し\n**太字** と [リンク](https://x.y) `code` https://a.b/c\n```js\nx\n```")).toBe("見出し\n太字 と リンク code （URL省略）\n（コード省略）");
  });
});

describe("filter", () => {
  it("forwards a reply the Bot started on its own, once it completes", () => {
    const f = new BotEventFilter();
    expect(f.observe(ev("bot1", started("r1", { author: { type: "event", name: "予定" } })), names, all)).toBeUndefined();
    expect(f.observe(ev("bot1", said("r1", "途中")), names, all)).toBeUndefined();
    expect(f.observe(ev("bot1", said("r1", "終わりました")), names, all)).toBeUndefined();
    expect(f.observe(ev("bot1", completed("r1")), names, all)).toMatchObject({ id: "r1", botId: "bot1", botName: "ハル", text: "終わりました", priority: "normal" });
  });

  it("skips voice turns, and the user's own turns unless asked", () => {
    const f = new BotEventFilter();
    f.observe(ev("bot1", started("v", { meta: { voice: true } })), names, all);
    f.observe(ev("bot1", said("v", "声の返事")), names, all);
    expect(f.observe(ev("bot1", completed("v")), names, all)).toBeUndefined();

    f.observe(ev("bot1", started("u")), names, all);
    f.observe(ev("bot1", said("u", "画面の返事")), names, all);
    expect(f.observe(ev("bot1", completed("u")), names, all)).toBeUndefined();

    f.observe(ev("bot1", started("u2")), names, all);
    f.observe(ev("bot1", said("u2", "画面の返事")), names, all);
    expect(f.observe(ev("bot1", completed("u2")), names, { ...all, forwardPcReplies: true })).toMatchObject({ text: "画面の返事" });
  });

  it("forwards nothing from a run that ended in silence, not even what it said on the way", () => {
    const f = new BotEventFilter();
    const quiet = { type: "message.completed", runId: "q", message: { role: "assistant", parts: [{ type: "text", text: "[SILENT]" }], meta: { silent: true } } };
    f.observe(ev("bot1", started("q", { author: { type: "event", name: "予定" } })), names, all);
    f.observe(ev("bot1", said("q", "確かめます")), names, all);
    f.observe(ev("bot1", quiet), names, all);
    expect(f.observe(ev("bot1", completed("q")), names, all)).toBeUndefined();
    // 報告の後に一言添えて、黙って終えたとき
    f.observe(ev("bot1", { ...quiet, runId: "q1", message: { ...quiet.message, parts: [{ type: "text", text: "報告しました" }], meta: { quiet: true } } }), names, all);
    expect(f.observe(ev("bot1", completed("q1")), names, all)).toBeUndefined();
    // 途中からつないだとき
    f.observe(ev("bot1", { ...quiet, runId: "q2" }), names, all);
    expect(f.observe(ev("bot1", completed("q2")), names, all)).toBeUndefined();
  });

  it("only watches the chosen Bots, and Bots only", () => {
    const f = new BotEventFilter();
    const only2 = { bots: new Set(["bot2"]), forwardPcReplies: false };
    const approval = { type: "approval.requested", runId: "r", approval: { id: "ap1", tool: "command_run", sessionId: "s9" } };
    expect(f.observe(ev("bot1", approval), names, only2)).toBeUndefined();
    expect(f.observe(ev("chat", approval), names, all)).toBeUndefined();
    expect(f.observe(ev("bot2", approval), names, only2)).toMatchObject({ id: "ap1", priority: "urgent", sessionId: "s9", text: "「command_run」の実行承認を待っています。" });
  });
});

describe("unseen", () => {
  afterEach(() => void vi.useRealTimers());

  it("waits, then leaves out what was seen on a screen or already decided", () => {
    vi.useFakeTimers();
    const seen = new Set<string>();
    const sent: string[] = [];
    const u = new Unseen({ seen: (id) => seen.has(id), publish: (m) => void sent.push(m.id) });
    const add = (id: string) => u.add({ id, botId: "bot1", botName: "ハル", sessionId: "s1", title: "ハル", text: "返事", priority: "normal", source: "bot_chat" });
    for (const id of ["a", "b", "c"]) add(id);
    vi.advanceTimersByTime(4_000);
    expect(sent).toEqual([]);
    seen.add("a");
    u.drop("c");
    vi.advanceTimersByTime(2_000);
    expect(sent).toEqual(["b"]);
    // 止まるときは、見ていない分だけをすぐに置く
    for (const id of ["a", "d"]) add(id);
    u.flush();
    vi.advanceTimersByTime(10_000);
    expect(sent).toEqual(["b", "d"]);
  });
});

describe("hub and link", () => {
  let dir: string;
  let queue: NotificationQueue;
  let hub: NodeHub;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "va-"));
    queue = new NotificationQueue(join(dir, "n.db"));
    hub = new NodeHub({ queue, logger: silent, toolTimeoutMs: 2000 });
  });

  afterEach(() => {
    queue.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("keeps notifications until the app acks them, and batches a backlog", () => {
    for (const body of ["一", "二", "三"]) hub.publish({ body, profile: "bot1", profileLabel: "ハル", source: "bot_chat" });
    const sent: Record<string, any>[] = [];
    const id = hub.attach((t) => sent.push(JSON.parse(t)));
    hub.handle(id, JSON.stringify({ jsonrpc: "2.0", id: 1, method: "node.register", params: { last_ack_event_id: 0, capabilities: { earphone_connected: true }, tools: [] } }));
    expect(sent[0]).toMatchObject({ id: 1, result: { ok: true } });
    const notes = sent.slice(1).map((m) => m.params);
    expect(notes.map((n) => n.body)).toEqual(["一", "二", "三"]);
    expect(notes[0].channels).toEqual(["android_notification"]);
    expect(notes[2].spoken_text).toBe("ハルから3件の未読があります。最新は、三");

    hub.handle(id, JSON.stringify({ jsonrpc: "2.0", method: "node.event", params: { type: "notification.ack", event_id: notes[2].event_id } }));
    expect(queue.unacked(0)).toEqual([]);
    expect(hub.describe()[0]).toMatchObject({ capabilities: { earphone_connected: true } });
  });

  it("talks to the app over the local socket only with the relay's key", async () => {
    const link = await openLink(hub, silent);
    try {
      const { url, headers } = link.target();
      await expect(
        new Promise((resolve, reject) => {
          const bad = new WebSocket(url, { headers: { [KEY_HEADER]: "wrong" } });
          bad.on("open", () => resolve("opened"));
          bad.on("error", reject);
        }),
      ).rejects.toThrow("401");

      const ws = new WebSocket(url, { headers });
      const inbox: Record<string, any>[] = [];
      const waitFor = (pred: (m: Record<string, any>) => boolean) =>
        new Promise<Record<string, any>>((resolve) => {
          const hit = inbox.find(pred);
          if (hit) return resolve(hit);
          const on = (d: WebSocket.RawData) => {
            const m = JSON.parse(d.toString());
            if (pred(m)) {
              ws.off("message", on);
              resolve(m);
            }
          };
          ws.on("message", on);
        });
      ws.on("message", (d) => inbox.push(JSON.parse(d.toString())));
      await new Promise((r) => ws.once("open", r));

      const tool = { name: "android_battery", description: "電池", inputSchema: { type: "object" }, risk_level: "read_only" };
      ws.send(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "node.register", params: { tools: [tool] } }));
      await waitFor((m) => m.id === 1);

      hub.publish({ body: "こんにちは", profile: "bot1", profileLabel: "ハル", source: "bot_chat" });
      expect((await waitFor((m) => m.method === "device.notify")).params).toMatchObject({ body: "こんにちは", spoken_text: "こんにちは" });

      // アプリの道具を Bot から呼ぶ
      ws.on("message", (d) => {
        const m = JSON.parse(d.toString());
        if (m.method === "tool.invoke") ws.send(JSON.stringify({ jsonrpc: "2.0", id: m.id, result: { ok: true, level: 80, args: m.params.arguments } }));
      });
      const driver = createToolDriver({ hub: () => hub, queue: () => queue, botName: async () => "ハル" });
      const defs = await driver.discover({} as never, new AbortController().signal);
      expect(defs.map((d) => d.name)).toEqual(["mobile_notify", "mobile_device_state", "mobile_recent_history", "android_battery"]);
      const ctx = { agentId: "bot1", sessionId: "s1", runId: "r", callId: "c", settings: {}, agentSecret: async () => undefined } as never;
      const r = await driver.execute({} as never, "android_battery", { detail: true }, ctx);
      expect(JSON.parse((r.content[0] as { text: string }).text)).toEqual({ ok: true, level: 80, args: { detail: true } });

      // 画面を撮った画像くらいの大きさでも切れない
      const data = "A".repeat(2 * 1024 * 1024);
      ws.removeAllListeners("message");
      ws.on("message", (d) => {
        const m = JSON.parse(d.toString());
        if (m.method === "tool.invoke") ws.send(JSON.stringify({ jsonrpc: "2.0", id: m.id, result: { ok: true, image: { mimeType: "image/jpeg", data } } }));
      });
      const shot = await driver.execute({} as never, "android_battery", {}, ctx);
      expect(shot.content).toEqual([{ type: "image", mimeType: "image/jpeg", data }]);

      const n = await driver.execute({} as never, "mobile_notify", { message: "買い物" }, ctx);
      expect(JSON.parse((n.content[0] as { text: string }).text)).toMatchObject({ ok: true, delivered: 1 });
      expect(hub.recentlyNotified("bot1", "s1")).toBe(true);
      ws.close();
    } finally {
      await link.close();
    }
  });

  it("replaces the app's tools when it registers again, and keeps them while it is away", () => {
    const appNames = (h = hub) => h.appTools().map((t) => t.name);
    const register = (params: object) => {
      const id = hub.attach(() => {});
      hub.handle(id, JSON.stringify({ jsonrpc: "2.0", id: 1, method: "node.register", params }));
      hub.detach(id);
    };
    register({ tools: [{ name: "android_old" }, { name: "android_keep" }] });
    expect(appNames()).toEqual(["android_old", "android_keep"]);
    register({ tools: [{ name: "android_keep" }] });
    expect(appNames()).toEqual(["android_keep"]);
    expect(appNames(new NodeHub({ queue, logger: silent }))).toEqual(["android_keep"]);
    register({});
    expect(appNames()).toEqual(["android_keep"]);
    register({ tools: [] });
    expect(appNames()).toEqual([]);
  });

  it("passes text and images from the app through, and failures as errors", () => {
    const screen = '画面 s1｜LINE\n[s1-1] ボタン「送信」';
    expect(appToolResult({ ok: true, text: screen, summary: "x" })).toEqual({ content: [{ type: "text", text: screen }] });
    expect(appToolResult({ ok: false, text: "だめ" })).toEqual({ content: [{ type: "text", text: "だめ" }], isError: true });
    expect(appToolResult({ ok: false, error: "x" })).toEqual({ content: [{ type: "text", text: "x" }], isError: true });
    expect(appToolResult({ ok: true, text: "s2", image: { mimeType: "image/jpeg", data: "QUJD" } }).content[1]).toEqual({ type: "image", mimeType: "image/jpeg", data: "QUJD" });
    const plain = appToolResult({ ok: true, battery: 88 });
    expect(JSON.parse((plain.content[0] as { text: string }).text)).toEqual({ ok: true, battery: 88 });
  });

  it("fails a tool when no app offers it", async () => {
    await expect(hub.invokeTool("android_x", {}, "bot1")).rejects.toThrow("つながっていません");
  });
});

describe("settings", () => {
  it("saves the chosen Bots", async () => {
    const data = new Map<string, unknown>();
    const kv = { get: async (k: string) => data.get(k), set: async (k: string, v: unknown) => void data.set(k, v), delete: async () => true, list: async () => [] } as never;
    const cfg = new ConfigStore(kv);
    await cfg.load();
    const page = settingsPage(cfg, { bots: async () => [{ id: "bot1", name: "ハル", allowed: true }], connected: () => 0 });
    await page.action!({ action: "bot:bot1", value: true });
    await page.action!({ action: "forwardPcReplies", value: true });
    expect(data.get("config")).toEqual({ bots: ["bot1"], forwardPcReplies: true });
    await page.action!({ action: "bot:bot1", value: false });
    expect(data.get("config")).toEqual({ bots: [], forwardPcReplies: true });
    const view = await page.render();
    expect(JSON.stringify(view)).toContain("ハル");
  });
});
