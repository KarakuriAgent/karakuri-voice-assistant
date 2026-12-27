// 設定（届ける Bot・自分で送った分の返信）と、設定タブの画面。読み上げる長さは、アプリの設定で決める

import type { PluginBotSummary, PluginKv, PluginPageHandler, UiBlock } from "@karakuri/plugin-sdk";

export interface Config {
  /** 届ける Bot の ID。空なら全部 */
  bots: string[];
  /** 自分で（画面から）送った分の返信も届ける */
  forwardPcReplies: boolean;
}

export const DEFAULT_CONFIG: Config = { bots: [], forwardPcReplies: false };
const KEY = "config";

export class ConfigStore {
  private cache: Config = DEFAULT_CONFIG;

  constructor(private readonly kv: PluginKv) {}

  async load(): Promise<Config> {
    const raw = (await this.kv.get<Partial<Config>>(KEY)) ?? {};
    this.cache = normalize(raw);
    return this.cache;
  }

  get current(): Config {
    return this.cache;
  }

  async update(patch: Partial<Config>): Promise<Config> {
    this.cache = normalize({ ...this.cache, ...patch });
    await this.kv.set(KEY, this.cache);
    return this.cache;
  }
}

function normalize(raw: Partial<Config>): Config {
  const bots = Array.isArray(raw.bots) ? [...new Set(raw.bots.filter((b): b is string => typeof b === "string" && !!b))] : [];
  return { bots, forwardPcReplies: raw.forwardPcReplies === true };
}

export function settingsPage(
  config: ConfigStore,
  deps: { bots(): Promise<PluginBotSummary[]>; connected(): number },
): PluginPageHandler {
  return {
    async render() {
      const c = config.current;
      const bots = await deps.bots();
      const all = c.bots.length === 0;
      const blocks: UiBlock[] = [
        {
          type: "text",
          style: "muted",
          text:
            deps.connected() > 0
              ? `アプリが ${deps.connected()} 台つながっています。`
              : "アプリはつながっていません。アプリの設定で、このサーバーを選んでください。",
        },
        { type: "card", title: "知らせる Bot", blocks: [
          { type: "text", style: "muted", text: "選んだ Bot の返信と承認待ちを、アプリへ届けて読み上げます。1 つも選ばなければ、すべての Bot が対象です。" },
          ...bots.map((b): UiBlock => ({ type: "toggle", label: b.name, value: !all && c.bots.includes(b.id), action: `bot:${b.id}` })),
        ] },
        { type: "card", title: "届けるもの", blocks: [
          { type: "toggle", label: "自分で送った分の返信も届ける（画面で見ているときは届けない）", value: c.forwardPcReplies, action: "forwardPcReplies" },
          { type: "text", style: "muted", text: "読み上げる長さ・イヤホンでの読み上げ・Even G2 への表示は、アプリの設定で決めます。" },
        ] },
      ];
      return { blocks };
    },

    async action(req) {
      const c = config.current;
      if (req.action.startsWith("bot:")) {
        const id = req.action.slice(4);
        const on = req.value === true;
        const next = new Set(c.bots);
        if (on) next.add(id);
        else next.delete(id);
        await config.update({ bots: [...next] });
        return;
      }
      if (req.action === "forwardPcReplies") {
        await config.update({ forwardPcReplies: req.value === true });
        return;
      }
    },
  };
}
