// つながっているアプリ（端末）の管理と、アプリとのやりとり（JSON-RPC。旧 Bridge と同じ決まり）
//
// アプリ → プラグイン
//   node.register   端末の状態・アプリの道具・最後に受け取った番号。残りの知らせを送り直す
//   node.ping       生きているか
//   node.event      notification.ack / device.state_changed
//   history.latest  最近の知らせ
// プラグイン → アプリ
//   device.notify   知らせ（読み上げ・Even G2・通知欄）
//   tool.invoke     アプリの道具を動かす（結果は同じ id で返る）
//   tool.cancel     道具を止める

import { randomUUID } from "node:crypto";
import type { NewNotification, NotificationEvent, NotificationQueue, Priority } from "./queue.js";
import { cleanForSpeech } from "./speech.js";

export interface DeviceCapabilities {
  even_g2_connected: boolean;
  earphone_connected: boolean;
  screen_unlocked: boolean;
  in_call: boolean;
  voice_mode_active: boolean;
  active_voice_profile: string;
  active_voice_session_id: string;
}

export interface AppToolSpec {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  risk_level: string;
}

interface Node {
  id: string;
  send: (text: string) => void;
  capabilities: DeviceCapabilities;
  tools: Map<string, AppToolSpec>;
  connectedAt: number;
  lastSeen: number;
}

export interface PublishInput {
  body: string;
  profile: string;
  profileLabel: string;
  sessionId?: string;
  source: string;
  title?: string;
  priority?: Priority;
  speak?: boolean;
  showG2?: boolean;
  expectReply?: boolean;
  replyWindowSec?: number;
  ttlSec?: number;
}

export interface HubOptions {
  queue: NotificationQueue;
  logger: { info(msg: string, data?: Record<string, unknown>): void; warn(msg: string, data?: Record<string, unknown>): void };
  now?: () => number;
  toolTimeoutMs?: number;
}

const DEFAULT_TTL_SEC = 600;
const DEFAULT_REPLY_WINDOW_SEC = 25;
const CACHED_TOOLS_KEY = "cached_tools";
/** mobile_notify を呼んだ直後は、同じ会話の返信を重ねて届けない */
const EXPLICIT_NOTIFY_WINDOW_MS = 15_000;

const emptyCapabilities = (): DeviceCapabilities => ({
  even_g2_connected: false,
  earphone_connected: false,
  screen_unlocked: false,
  in_call: false,
  voice_mode_active: false,
  active_voice_profile: "",
  active_voice_session_id: "",
});

function parseCapabilities(raw: unknown): DeviceCapabilities {
  const o = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  return {
    even_g2_connected: o.even_g2_connected === true,
    earphone_connected: o.earphone_connected === true,
    screen_unlocked: o.screen_unlocked === true,
    in_call: o.in_call === true,
    voice_mode_active: o.voice_mode_active === true,
    active_voice_profile: typeof o.active_voice_profile === "string" ? o.active_voice_profile : "",
    active_voice_session_id: typeof o.active_voice_session_id === "string" ? o.active_voice_session_id : "",
  };
}

function parseToolSpec(raw: unknown): AppToolSpec | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const o = raw as Record<string, unknown>;
  const name = typeof o.name === "string" ? o.name.trim() : "";
  if (!/^[a-zA-Z0-9_-]{1,64}$/.test(name) || name.startsWith("mobile_")) return undefined;
  const schema = o.inputSchema && typeof o.inputSchema === "object" ? (o.inputSchema as Record<string, unknown>) : { type: "object", properties: {} };
  return {
    name,
    description: typeof o.description === "string" ? o.description : "",
    inputSchema: schema,
    risk_level: typeof o.risk_level === "string" ? o.risk_level : "read_only",
  };
}

const rpcResult = (id: unknown, result: unknown) => JSON.stringify({ jsonrpc: "2.0", id, result });
const rpcError = (id: unknown, message: string) => JSON.stringify({ jsonrpc: "2.0", id, error: { code: -32000, message } });
const rpcRequest = (id: string, method: string, params: unknown) => JSON.stringify({ jsonrpc: "2.0", id, method, params });
const rpcNotify = (method: string, params: unknown) => JSON.stringify({ jsonrpc: "2.0", method, params });

export class NodeHub {
  private readonly nodes = new Map<string, Node>();
  private readonly pending = new Map<string, { resolve(v: unknown): void; reject(e: Error): void }>();
  private readonly explicitNotify = new Map<string, number>();
  private cachedTools = new Map<string, AppToolSpec>();
  private readonly now: () => number;

  constructor(private readonly o: HubOptions) {
    this.now = o.now ?? Date.now;
    try {
      const saved = JSON.parse(o.queue.getMeta(CACHED_TOOLS_KEY) ?? "[]") as unknown[];
      for (const raw of saved) {
        const spec = parseToolSpec(raw);
        if (spec) this.cachedTools.set(spec.name, spec);
      }
    } catch {
      // 壊れていたら使わない
    }
  }

  get connectedCount(): number {
    return this.nodes.size;
  }

  /** つながった。戻り値の ID で、届いた文と切断を知らせる */
  attach(send: (text: string) => void): string {
    const id = `conn-${randomUUID().slice(0, 8)}`;
    const t = this.now();
    this.nodes.set(id, { id, send, capabilities: emptyCapabilities(), tools: new Map(), connectedAt: t, lastSeen: t });
    return id;
  }

  detach(id: string): void {
    this.nodes.delete(id);
  }

  /** アプリから届いた文 */
  handle(id: string, raw: string): void {
    const node = this.nodes.get(id);
    if (!node) return;
    let msg: Record<string, unknown>;
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (!parsed || typeof parsed !== "object") return;
      msg = parsed as Record<string, unknown>;
    } catch {
      return;
    }
    node.lastSeen = this.now();
    const method = typeof msg.method === "string" ? msg.method : undefined;
    const reqId = msg.id;

    // こちらから頼んだもの（tool.invoke）の答え
    if (method === undefined && reqId !== undefined && reqId !== null) {
      const p = this.pending.get(String(reqId));
      if (!p) return;
      this.pending.delete(String(reqId));
      const err = msg.error as { message?: unknown } | undefined;
      if (err) p.reject(new Error(typeof err.message === "string" ? err.message : "アプリの道具が失敗しました"));
      else p.resolve(msg.result);
      return;
    }

    const params = (msg.params && typeof msg.params === "object" ? msg.params : {}) as Record<string, unknown>;
    const reply = (text: string) => this.safeSend(node, text);

    switch (method) {
      case "node.register": {
        node.capabilities = parseCapabilities(params.capabilities);
        const tools = new Map<string, AppToolSpec>();
        for (const raw of Array.isArray(params.tools) ? params.tools : []) {
          const spec = parseToolSpec(raw);
          if (spec) tools.set(spec.name, spec);
        }
        node.tools = tools;
        // 足すのではなく置き換える。アプリからなくなった道具を残さないため。tools がなければ、前の一覧のまま
        if (Array.isArray(params.tools)) {
          this.cachedTools = new Map(tools);
          this.o.queue.setMeta(CACHED_TOOLS_KEY, JSON.stringify([...tools.values()]));
        }
        const lastAck = Number(params.last_ack_event_id ?? 0) || 0;
        this.o.logger.info("app registered", { conn: id, tools: tools.size, lastAck });
        if (reqId !== undefined) {
          reply(rpcResult(reqId, { ok: true, device_id: id, registered_tools: [...tools.keys()].sort(), server_time_ms: this.now() }));
        }
        this.replayUnacked(node, lastAck);
        return;
      }
      case "node.ping":
        if (reqId !== undefined) reply(rpcResult(reqId, { pong: true, ts_ms: this.now() }));
        return;
      case "node.event": {
        const type = params.type;
        if (type === "notification.ack") {
          const ev = Number(params.event_id ?? 0) || 0;
          if (ev > 0) this.o.queue.ack(ev);
        } else if (type === "device.state_changed") {
          node.capabilities = parseCapabilities(params.capabilities);
        }
        return;
      }
      case "history.latest": {
        const limit = Math.max(1, Math.min(20, Number(params.limit ?? 5) || 5));
        const profile = typeof params.profile === "string" ? params.profile : undefined;
        if (reqId !== undefined) reply(rpcResult(reqId, { items: this.o.queue.recent(profile || undefined, limit) }));
        return;
      }
      default:
        if (reqId !== undefined && method) reply(rpcError(reqId, `未対応の要求です: ${method}`));
    }
  }

  /** 知らせを置いて、つながっている端末へ送る。つながっていなければ、次につないだときに送る */
  publish(input: PublishInput, explicit = false): { event: NotificationEvent; delivered: number } {
    const body = input.body.trim();
    if (!body) throw new Error("知らせの本文が空です");
    if (explicit) this.explicitNotify.set(`${input.profile}\n${input.sessionId ?? ""}`, this.now());
    // 読み上げる長さは、アプリの設定で切る
    const spoken = cleanForSpeech(body);
    const channels = ["android_notification"];
    if (input.showG2 !== false) channels.push("even_g2");
    if (input.speak !== false) channels.push("earphone_tts");
    const label = input.profileLabel || "Karakuri";
    const n: NewNotification = {
      profile: input.profile,
      profile_label: label,
      session_id: input.sessionId ?? "",
      source: input.source,
      title: input.title || label,
      body,
      spoken_text: spoken,
      truncated: false,
      priority: input.priority ?? "normal",
      channels,
      reply_window_sec: input.replyWindowSec ?? DEFAULT_REPLY_WINDOW_SEC,
      expect_reply: input.expectReply ?? false,
      ttl_sec: input.ttlSec ?? DEFAULT_TTL_SEC,
    };
    const event = this.o.queue.enqueue(n);
    const frame = rpcNotify("device.notify", event);
    let delivered = 0;
    for (const node of this.nodes.values()) if (this.safeSend(node, frame)) delivered++;
    return { event, delivered };
  }

  /** mobile_notify で、同じ会話について少し前に知らせたか */
  recentlyNotified(profile: string, sessionId: string): boolean {
    const t = this.now();
    for (const [k, at] of this.explicitNotify) if (t - at > EXPLICIT_NOTIFY_WINDOW_MS) this.explicitNotify.delete(k);
    return this.explicitNotify.has(`${profile}\n${sessionId}`) || this.explicitNotify.has(`${profile}\n`);
  }

  /** アプリの道具（つながっている間の分と、前につないだときの分） */
  appTools(): AppToolSpec[] {
    const out = new Map(this.cachedTools);
    for (const node of this.nodes.values()) for (const spec of node.tools.values()) out.set(spec.name, spec);
    return [...out.values()];
  }

  async invokeTool(tool: string, args: unknown, callerProfile: string, signal?: AbortSignal): Promise<unknown> {
    const node = [...this.nodes.values()].find((n) => n.tools.has(tool));
    if (!node) throw new Error(`アプリの道具「${tool}」を使える端末がつながっていません`);
    const timeoutMs = this.o.toolTimeoutMs ?? 20_000;
    const callId = `tool-${randomUUID().slice(0, 12)}`;
    const cancel = () => this.safeSend(node, rpcNotify("tool.cancel", { call_id: callId, tool }));
    return new Promise<unknown>((resolve, reject) => {
      const done = () => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
        this.pending.delete(callId);
      };
      const timer = setTimeout(() => {
        done();
        cancel();
        reject(new Error(`アプリの道具「${tool}」が時間内に終わりませんでした（${Math.round(timeoutMs / 1000)} 秒）。操作された可能性があります。画面を確かめずに、やり直さないでください`));
      }, timeoutMs + 1000);
      const onAbort = () => {
        done();
        cancel();
        reject(new Error("止めました"));
      };
      signal?.addEventListener("abort", onAbort, { once: true });
      this.pending.set(callId, {
        resolve: (v) => {
          done();
          resolve(v);
        },
        reject: (e) => {
          done();
          reject(e);
        },
      });
      const sent = this.safeSend(node, rpcRequest(callId, "tool.invoke", { tool, arguments: args ?? {}, caller_profile: callerProfile, reason: "", timeout_ms: timeoutMs }));
      if (!sent) {
        done();
        reject(new Error("アプリへ道具の要求を送れませんでした"));
      }
    });
  }

  describe(): Record<string, unknown>[] {
    return [...this.nodes.values()].map((n) => ({
      device_id: n.id,
      capabilities: n.capabilities,
      tools: [...n.tools.keys()].sort(),
      connected_at_ms: n.connectedAt,
      last_seen_ms: n.lastSeen,
    }));
  }

  /** つなぎ直したときに、受け取っていない分を送る。3 件以上たまっていたら、古いものは通知欄だけにして、最新でまとめて読む */
  private replayUnacked(node: Node, after: number): void {
    const pending = this.o.queue.unacked(after);
    if (pending.length === 0) return;
    if (pending.length >= 3) {
      for (const older of pending.slice(0, -1)) {
        this.safeSend(node, rpcNotify("device.notify", { ...older, channels: ["android_notification"], is_replay_batch: true }));
      }
      const latest = pending[pending.length - 1]!;
      this.safeSend(
        node,
        rpcNotify("device.notify", { ...latest, spoken_text: `${latest.profile_label}から${pending.length}件の未読があります。最新は、${latest.spoken_text}`, is_replay_batch: true }),
      );
      return;
    }
    for (const ev of pending) this.safeSend(node, rpcNotify("device.notify", ev));
  }

  private safeSend(node: Node, text: string): boolean {
    try {
      node.send(text);
      return true;
    } catch (e) {
      this.o.logger.warn("send to app failed", { conn: node.id, error: String(e) });
      return false;
    }
  }
}
