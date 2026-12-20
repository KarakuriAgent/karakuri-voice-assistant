// アプリへ届ける知らせの置き場。アプリが受け取ったら（ack）消し込み、つなぎ直したら残りを送り直す

import { DatabaseSync } from "node:sqlite";

export type Priority = "low" | "normal" | "urgent";

/** アプリへ送る形（旧 Bridge と同じ項目名） */
export interface NotificationEvent {
  event_id: number;
  profile: string;
  profile_label: string;
  session_id: string;
  source: string;
  title: string;
  body: string;
  spoken_text: string;
  truncated: boolean;
  priority: Priority;
  channels: string[];
  reply_window_sec: number;
  expect_reply: boolean;
  created_at_ms: number;
  expires_at_ms: number;
  is_replay_batch?: boolean;
}

export type NewNotification = Omit<NotificationEvent, "event_id" | "created_at_ms" | "expires_at_ms" | "is_replay_batch"> & {
  ttl_sec: number;
};

const KEEP_LATEST = 200;

export class NotificationQueue {
  private readonly db: DatabaseSync;

  constructor(path: string, private readonly now: () => number = Date.now) {
    this.db = new DatabaseSync(path);
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS notifications (
        event_id INTEGER PRIMARY KEY AUTOINCREMENT,
        profile TEXT NOT NULL,
        doc TEXT NOT NULL,
        created_at_ms INTEGER NOT NULL,
        expires_at_ms INTEGER NOT NULL,
        acked INTEGER NOT NULL DEFAULT 0
      );
      CREATE INDEX IF NOT EXISTS idx_notifications_acked ON notifications(acked, expires_at_ms);
      CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    `);
  }

  enqueue(n: NewNotification): NotificationEvent {
    const { ttl_sec, ...rest } = n;
    const created = this.now();
    const expires = created + Math.max(1, ttl_sec) * 1000;
    const doc = { ...rest };
    const r = this.db
      .prepare("INSERT INTO notifications (profile, doc, created_at_ms, expires_at_ms) VALUES (?, ?, ?, ?)")
      .run(n.profile, JSON.stringify(doc), created, expires);
    const id = Number(r.lastInsertRowid);
    this.db.prepare("DELETE FROM notifications WHERE event_id NOT IN (SELECT event_id FROM notifications ORDER BY event_id DESC LIMIT ?)").run(KEEP_LATEST);
    return { ...doc, event_id: id, created_at_ms: created, expires_at_ms: expires };
  }

  /** after より後で、まだ受け取っていない、期限内のもの（古い順） */
  unacked(after: number, profiles?: ReadonlySet<string>, limit = 50): NotificationEvent[] {
    const rows = this.db
      .prepare("SELECT * FROM notifications WHERE event_id > ? AND acked = 0 AND expires_at_ms > ? ORDER BY event_id ASC LIMIT ?")
      .all(after, this.now(), limit) as unknown as Row[];
    return rows.map(toEvent).filter((e) => !profiles || profiles.size === 0 || profiles.has(e.profile));
  }

  /** その番号までを受け取った */
  ack(eventId: number): void {
    this.db.prepare("UPDATE notifications SET acked = 1 WHERE event_id <= ?").run(eventId);
  }

  /** 新しい順 */
  recent(profile: string | undefined, limit: number): NotificationEvent[] {
    const rows = (
      profile !== undefined
        ? this.db.prepare("SELECT * FROM notifications WHERE profile = ? ORDER BY event_id DESC LIMIT ?").all(profile, limit)
        : this.db.prepare("SELECT * FROM notifications ORDER BY event_id DESC LIMIT ?").all(limit)
    ) as unknown as Row[];
    return rows.map(toEvent);
  }

  getMeta(key: string): string | undefined {
    const row = this.db.prepare("SELECT value FROM meta WHERE key = ?").get(key) as { value: string } | undefined;
    return row?.value;
  }

  setMeta(key: string, value: string): void {
    this.db.prepare("INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(key, value);
  }

  close(): void {
    this.db.close();
  }
}

interface Row {
  event_id: number;
  doc: string;
  created_at_ms: number;
  expires_at_ms: number;
}

const toEvent = (r: Row): NotificationEvent => ({
  ...(JSON.parse(r.doc) as Omit<NotificationEvent, "event_id" | "created_at_ms" | "expires_at_ms">),
  event_id: Number(r.event_id),
  created_at_ms: Number(r.created_at_ms),
  expires_at_ms: Number(r.expires_at_ms),
});
