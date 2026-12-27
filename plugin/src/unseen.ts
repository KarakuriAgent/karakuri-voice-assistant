// 画面で見ている人には知らせない。少し待ち、その間に画面で見ていたら送らない（karakuri の通知と同じ決まり）

import type { Matched } from "./filter.js";

/** 画面が「見た」と送ってくるまで待つ時間。karakuri の通知に合わせる */
const DELAY_MS = 5_000;

export interface UnseenOptions {
  /** 画面で見たか */
  seen(id: string): boolean;
  publish(m: Matched): void;
  delayMs?: number;
}

export class Unseen {
  private readonly waiting = new Map<string, { m: Matched; timer: NodeJS.Timeout }>();

  constructor(private readonly o: UnseenOptions) {}

  add(m: Matched): void {
    this.drop(m.id);
    this.waiting.set(m.id, { m, timer: setTimeout(() => this.send(m.id), this.o.delayMs ?? DELAY_MS) });
  }

  /** 待っている間に、要らなくなった（承認が済んだ） */
  drop(id: string): void {
    clearTimeout(this.waiting.get(id)?.timer);
    this.waiting.delete(id);
  }

  /** 止まるときは、待っている分をなくさないよう、今の時点で決める */
  flush(): void {
    for (const id of [...this.waiting.keys()]) this.send(id);
  }

  private send(id: string): void {
    const m = this.waiting.get(id)?.m;
    this.drop(id);
    if (m && !this.o.seen(id)) this.o.publish(m);
  }
}
