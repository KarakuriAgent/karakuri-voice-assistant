// アプリとつなぐ WebSocket。127.0.0.1 だけで待ち受け、karakuri の中継（/v1/plugins/voice-assistant/ws/node）から来た接続だけを通す。
// ログインの確認は karakuri の中継が済ませている。ここでは、中継が足す合言葉を確かめる

import { randomBytes, timingSafeEqual } from "node:crypto";
import type { AddressInfo } from "node:net";
import { WebSocketServer, type WebSocket } from "ws";
import type { NodeHub } from "./hub.js";

export const KEY_HEADER = "x-voice-assistant-key";
/** 画面を撮った画像（長い辺 1280 px の JPEG を base64 にしたもの）が入る大きさ */
const MAX_MESSAGE_BYTES = 8 * 1024 * 1024;
const PING_INTERVAL_MS = 30_000;

export interface Link {
  /** 中継先の URL と、足すヘッダ */
  target(): { url: string; headers: Record<string, string> };
  close(): Promise<void>;
}

export async function openLink(hub: NodeHub, logger: { info(m: string, d?: Record<string, unknown>): void; warn(m: string, d?: Record<string, unknown>): void }): Promise<Link> {
  const key = randomBytes(24).toString("hex");
  const keyBuf = Buffer.from(key);
  const wss = new WebSocketServer({
    host: "127.0.0.1",
    port: 0,
    path: "/node",
    maxPayload: MAX_MESSAGE_BYTES,
    verifyClient: (info: { req: { headers: Record<string, string | string[] | undefined> } }) => {
      const got = info.req.headers[KEY_HEADER];
      const buf = Buffer.from(typeof got === "string" ? got : "");
      return buf.length === keyBuf.length && timingSafeEqual(buf, keyBuf);
    },
  });
  await new Promise<void>((resolve, reject) => {
    wss.once("listening", resolve);
    wss.once("error", reject);
  });
  const port = (wss.address() as AddressInfo).port;

  const alive = new WeakMap<WebSocket, boolean>();
  wss.on("connection", (ws) => {
    alive.set(ws, true);
    const id = hub.attach((text) => {
      if (ws.readyState !== ws.OPEN) throw new Error("closed");
      ws.send(text);
    });
    logger.info("app connected", { conn: id });
    ws.on("pong", () => alive.set(ws, true));
    ws.on("message", (data, isBinary) => {
      if (isBinary) return;
      hub.handle(id, data.toString());
    });
    ws.on("close", () => {
      hub.detach(id);
      logger.info("app disconnected", { conn: id });
    });
    ws.on("error", (e) => logger.warn("app socket error", { conn: id, error: String(e) }));
  });

  // 途中で切れた接続を見つけて片付ける
  const timer = setInterval(() => {
    for (const ws of wss.clients) {
      if (alive.get(ws) === false) {
        ws.terminate();
        continue;
      }
      alive.set(ws, false);
      ws.ping();
    }
  }, PING_INTERVAL_MS);
  timer.unref();

  return {
    target: () => ({ url: `ws://127.0.0.1:${port}/node`, headers: { [KEY_HEADER]: key } }),
    close: () =>
      new Promise<void>((resolve) => {
        clearInterval(timer);
        for (const ws of wss.clients) ws.terminate();
        wss.close(() => resolve());
      }),
  };
}
