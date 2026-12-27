// サーバーのイベントから、アプリへ届けるものを選ぶ
// - 通話で話した分は、その場で聞いているので届けない
// - 自分で送った分（画面から）は、設定でオンにしたときだけ届ける
// - Bot が自分から動いた分（予定・購読・ほかの Bot・外部の窓口）は、終わったら届ける
// - 知らせることがなく黙って終えた分（[SILENT]）は、途中の文も含めて届けない
// - 承認待ちは、緊急で届ける
// 画面で見ている分は、この後で unseen.ts が除く

import type { ServerEvent } from "@karakuri/plugin-sdk";

export interface Matched {
  /** 実行か承認の ID */
  id: string;
  botId: string;
  botName: string;
  sessionId: string;
  title: string;
  text: string;
  priority: "normal" | "urgent";
  source: "bot_chat" | "karakuri_approval";
}

interface ActiveRun {
  sessionId: string;
  isVoice: boolean;
  isManualUser: boolean;
  latestText: string;
}

export interface FilterOptions {
  /** 届ける Bot。空なら全部 */
  bots: ReadonlySet<string>;
  forwardPcReplies: boolean;
}

const MAX_RUNS = 200;

export class BotEventFilter {
  private readonly runs = new Map<string, ActiveRun>();

  observe(ev: ServerEvent, botNames: ReadonlyMap<string, string>, opts: FilterOptions): Matched | undefined {
    if (!("sessionId" in ev) || !ev.agentId) return undefined;
    const botId = ev.agentId;
    // Bot だけ（話題ごとのチャットは除く）
    const botName = botNames.get(botId);
    if (botName === undefined) return undefined;
    if (opts.bots.size > 0 && !opts.bots.has(botId)) return undefined;
    const e = ev.event;

    if (e.type === "approval.requested") {
      const tool = e.approval.tool || "ツール";
      return {
        id: e.approval.id,
        botId,
        botName,
        sessionId: e.approval.sessionId || ev.sessionId,
        title: `${botName}（承認待ち）`,
        text: `「${tool}」の実行承認を待っています。`,
        priority: "urgent",
        source: "karakuri_approval",
      };
    }

    if (e.type === "run.started") {
      const msg = e.userMessage;
      const isVoice = !!msg.meta?.voice;
      const authorType = msg.author?.type ?? "user";
      this.runs.set(e.runId, { sessionId: ev.sessionId, isVoice, isManualUser: authorType === "user" && !isVoice, latestText: "" });
      if (this.runs.size > MAX_RUNS) this.runs.delete(this.runs.keys().next().value!);
      return undefined;
    }

    if (e.type === "message.completed") {
      if (e.message.role !== "assistant") return undefined;
      if (e.message.meta?.silent || e.message.meta?.quiet) {
        this.runs.delete(e.runId);
        return undefined;
      }
      const texts = e.message.parts
        .map((p) => (p.type === "text" ? p.text.trim() : ""))
        .filter((t) => t);
      if (texts.length === 0) return undefined;
      let run = this.runs.get(e.runId);
      if (!run) {
        // 途中からつないだ。自分から動いた分として扱う
        run = { sessionId: ev.sessionId, isVoice: false, isManualUser: false, latestText: "" };
        this.runs.set(e.runId, run);
      }
      run.latestText = texts.join("\n\n");
      return undefined;
    }

    if (e.type === "run.failed") {
      this.runs.delete(e.runId);
      return undefined;
    }

    if (e.type === "run.completed") {
      const run = this.runs.get(e.runId);
      this.runs.delete(e.runId);
      if (!run || !run.latestText.trim() || run.isVoice) return undefined;
      if (run.isManualUser && !opts.forwardPcReplies) return undefined;
      return { id: e.runId, botId, botName, sessionId: run.sessionId, title: botName, text: run.latestText.trim(), priority: "normal", source: "bot_chat" };
    }

    return undefined;
  }
}
