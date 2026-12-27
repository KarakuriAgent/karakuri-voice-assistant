// 音声アシスタントのプラグイン。旧 Companion Bridge の役目を karakuri の中で受け持つ
// - Bot の返信・承認待ちを選んで、アプリへ知らせる（読み上げの音声は、アプリがサーバーの音声合成で作る）
// - アプリとは、karakuri の WebSocket の中継（/v1/plugins/voice-assistant/ws/node）でつなぐ
// - Bot に、スマホへの知らせとアプリの道具を渡す

import type { KarakuriPlugin, PluginBotSummary, PluginRuntime } from "@karakuri/plugin-sdk";
import { BotEventFilter } from "./filter.js";
import { NodeHub } from "./hub.js";
import { openLink, type Link } from "./link.js";
import { NotificationQueue } from "./queue.js";
import { ConfigStore, settingsPage } from "./settings.js";
import { createToolDriver } from "./tools.js";
import { Unseen } from "./unseen.js";

const BOTS_TTL_MS = 60_000;
/** 部品で作る設定タブのページ ID（SDK の SETTINGS_PAGE_ID）。SDK は型だけを使い、依存に入れない */
const SETTINGS_PAGE_ID = "settings";

let queue: NotificationQueue | undefined;
let hub: NodeHub | undefined;
let link: Link | undefined;
let unsubscribe: (() => void) | undefined;
let unseen: Unseen | undefined;
let runtime: PluginRuntime | undefined;
let bots: { at: number; list: PluginBotSummary[] } | undefined;
let config: ConfigStore | undefined;
let logger: PluginRuntime["logger"] | undefined;

async function listBots(force = false): Promise<PluginBotSummary[]> {
  if (!runtime) return [];
  if (!force && bots && Date.now() - bots.at < BOTS_TTL_MS) return bots.list;
  const list = await runtime.bots.list();
  bots = { at: Date.now(), list };
  return list;
}

const botName = async (id: string) => (await listBots()).find((b) => b.id === id)?.name ?? id;

const plugin: KarakuriPlugin = {
  setup(ctx) {
    const cfg = new ConfigStore(ctx.storage.kv);
    config = cfg;
    logger = ctx.logger;
    queue = new NotificationQueue(ctx.storage.resolvePath("notifications.db"));
    const h = new NodeHub({ queue, logger: ctx.logger });
    hub = h;

    ctx.registerToolDriver(createToolDriver({ hub: () => hub, queue: () => queue, botName }));

    ctx.registerWebSocketProxy((req) => {
      if (req.path !== "/node" || !link) return undefined;
      return link.target();
    });

    ctx.registerPage(
      SETTINGS_PAGE_ID,
      settingsPage(cfg, { bots: () => listBots(true), connected: () => h.connectedCount }),
    );
  },

  async start(rt) {
    const h = hub;
    const cfg = config;
    if (!h || !cfg) return;
    runtime = rt;
    await cfg.load();
    link = await openLink(h, rt.logger);
    const filter = new BotEventFilter();
    const waiting = new Unseen({
      seen: (id) => rt.events.seen?.(id) ?? false, // 古い karakuri にはない
      publish: (m) => {
        try {
          h.publish({ body: m.text, profile: m.botId, profileLabel: m.botName, sessionId: m.sessionId, source: m.source, title: m.title, priority: m.priority });
        } catch (e) {
          rt.logger.warn("notify failed", { error: String(e) });
        }
      },
    });
    unseen = waiting;
    unsubscribe = rt.events.subscribe(async (ev) => {
      if (!("sessionId" in ev) || !ev.agentId) return;
      if (ev.event.type === "approval.resolved") return waiting.drop(ev.event.approval.id);
      try {
        let names = new Map((await listBots()).map((b) => [b.id, b.name] as const));
        // 新しくできた Bot
        if (!names.has(ev.agentId) && ev.event.type === "run.started") names = new Map((await listBots(true)).map((b) => [b.id, b.name] as const));
        const c = cfg.current;
        const m = filter.observe(ev, names, { bots: new Set(c.bots), forwardPcReplies: c.forwardPcReplies });
        if (!m) return;
        // Bot が mobile_notify で知らせたばかりなら、同じ返信を重ねない
        if (m.source === "bot_chat" && h.recentlyNotified(m.botId, m.sessionId)) return;
        waiting.add(m);
      } catch (e) {
        logger?.warn("notify failed", { error: String(e) });
      }
    });
    rt.logger.info("voice assistant plugin started");
  },

  async stop() {
    unsubscribe?.();
    unsubscribe = undefined;
    unseen?.flush();
    unseen = undefined;
    await link?.close();
    link = undefined;
    queue?.close();
    queue = undefined;
    hub = undefined;
    config = undefined;
    runtime = undefined;
    bots = undefined;
  },
};

export default plugin;
