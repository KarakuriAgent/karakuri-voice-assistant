// Bot が使う道具。スマホへの知らせ・端末の状態・最近の知らせと、アプリが出す道具

import type { ToolDefinition, ToolDriver, ToolResult } from "@karakuri/plugin-sdk";
import type { NodeHub } from "./hub.js";
import type { NotificationQueue, Priority } from "./queue.js";

export const BUILTIN_TOOLS: ToolDefinition[] = [
  {
    name: "mobile_notify",
    label: "スマホに知らせる",
    description:
      "ユーザーのスマホ（音声アシスタントのアプリ）に知らせを送ります。通知欄に出し、イヤホンがつながっていれば読み上げ、Even G2 にも表示します。つながっていなければ、次につないだときに届けます。",
    defaultAction: "allow",
    inputSchema: {
      type: "object",
      properties: {
        message: { type: "string", description: "知らせの本文" },
        title: { type: "string", description: "短い見出し（省略すると Bot の名前）" },
        priority: { type: "string", enum: ["low", "normal", "urgent"], description: "既定は normal" },
        speak: { type: "boolean", description: "読み上げるか（既定 true）" },
        show_g2: { type: "boolean", description: "Even G2 に出すか（既定 true）" },
        ttl_sec: { type: "integer", minimum: 30, maximum: 86400, description: "届けるのを諦めるまでの秒数（既定 600）" },
      },
      required: ["message"],
    },
  },
  {
    name: "mobile_device_state",
    label: "スマホの状態",
    description: "つながっているスマホの状態（イヤホン・Even G2・通話中か・画面のロック・アプリの道具）を返します。",
    defaultAction: "allow",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "mobile_recent_history",
    label: "スマホへの最近の知らせ",
    description: "スマホへ届けた最近の知らせを、新しい順に返します。",
    defaultAction: "allow",
    inputSchema: {
      type: "object",
      properties: { limit: { type: "integer", minimum: 1, maximum: 30, description: "件数（既定 10）" } },
    },
  },
];

const text = (v: unknown, isError = false): ToolResult => ({
  content: [{ type: "text", text: typeof v === "string" ? v : JSON.stringify(v, null, 2) }],
  ...(isError ? { isError: true } : {}),
});

/**
 * アプリの道具の結果 `{ ok, text, summary, image: { mimeType, data } }` を、Bot に渡す形にする。
 * text はそのまま渡す（JSON にすると、改行や引用符の分だけ長くなる）。summary は端末の記録用なので渡さない。
 * ok: false は失敗として返す（同じ失敗の繰り返しを、karakuri が止められるように）
 */
export function appToolResult(raw: unknown): ToolResult {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return text(raw ?? null);
  const r = raw as { ok?: unknown; text?: unknown; error?: unknown; image?: { mimeType?: unknown; data?: unknown } | null };
  const failed = r.ok === false;
  const content: ToolResult["content"] = [];
  if (typeof r.text === "string" && r.text) content.push({ type: "text", text: r.text });
  const { mimeType, data } = r.image ?? {};
  if (typeof mimeType === "string" && mimeType && typeof data === "string" && data) content.push({ type: "image", mimeType, data });
  if (!content.length) return text(failed && typeof r.error === "string" && r.error ? r.error : raw, failed);
  return { content, ...(failed ? { isError: true } : {}) };
}

export function createToolDriver(deps: {
  hub: () => NodeHub | undefined;
  queue: () => NotificationQueue | undefined;
  botName: (id: string) => Promise<string>;
}): ToolDriver {
  return {
    kind: "voice-assistant",
    label: "音声アシスタント",
    description: "スマホの音声アシスタントのアプリへの知らせと、アプリの道具",
    multiple: false,
    fields: [],
    parseConfig: () => ({}),
    remoteTools: true,

    async discover() {
      const hub = deps.hub();
      const app = (hub?.appTools() ?? []).map(
        (t): ToolDefinition => ({
          name: t.name,
          description: t.description,
          inputSchema: t.inputSchema,
          ...(t.risk_level === "read_only" ? { defaultAction: "allow" as const } : {}),
        }),
      );
      return [...BUILTIN_TOOLS, ...app];
    },

    async execute(_p, tool, rawArgs, ctx) {
      const hub = deps.hub();
      if (!hub) return text("音声アシスタントのプラグインがまだ起動していません", true);
      const a = (rawArgs && typeof rawArgs === "object" ? rawArgs : {}) as Record<string, unknown>;
      try {
        switch (tool) {
          case "mobile_notify": {
            const message = typeof a.message === "string" ? a.message : "";
            if (!message.trim()) return text("message を入れてください", true);
            const label = await deps.botName(ctx.agentId);
            const priority = (["low", "normal", "urgent"] as const).includes(a.priority as Priority) ? (a.priority as Priority) : "normal";
            const r = hub.publish(
              {
                body: message,
                title: typeof a.title === "string" ? a.title : "",
                profile: ctx.agentId,
                profileLabel: label,
                sessionId: ctx.sessionId,
                source: "mobile_notify",
                priority,
                speak: a.speak !== false,
                showG2: a.show_g2 !== false,
                ...(typeof a.ttl_sec === "number" ? { ttlSec: Math.max(30, Math.min(86400, a.ttl_sec)) } : {}),
              },
              true,
            );
            return text({ ok: true, event_id: r.event.event_id, delivered: r.delivered, queued_for_reconnect: r.delivered === 0 });
          }
          case "mobile_device_state":
            return text({ ok: true, devices: hub.describe() });
          case "mobile_recent_history": {
            const limit = typeof a.limit === "number" ? Math.max(1, Math.min(30, Math.round(a.limit))) : 10;
            const items = deps.queue()?.recent(undefined, limit) ?? [];
            return text({
              ok: true,
              items: items.map((i) => ({ event_id: i.event_id, bot: i.profile_label, title: i.title, body: i.body, priority: i.priority, at: new Date(i.created_at_ms).toISOString() })),
            });
          }
          default:
            return appToolResult(await hub.invokeTool(tool, a, ctx.agentId, ctx.signal));
        }
      } catch (e) {
        return text(e instanceof Error ? e.message : String(e), true);
      }
    },
  };
}
