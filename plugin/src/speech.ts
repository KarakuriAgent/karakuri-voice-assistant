// 読み上げ用の文。Markdown の記号やコード、URL を外す（長さはアプリが切る）

const CODE_BLOCK_RE = /```[\s\S]*?```/g;
const MARKDOWN_LINK_RE = /\[([^\]]+)]\([^)]+\)/g;
const INLINE_CODE_RE = /`([^`]+)`/g;
const HEADING_RE = /^#{1,6}\s+/gm;
const BOLD_ITALIC_RE = /(\*\*|__|~~|\*)/g;
const URL_RE = /https?:\/\/\S+/g;
const END_TOKEN_RE = /\[\[?\s*END_SESSION\s*\]?\]/gi;
const MULTI_SPACE_RE = /[ \t]{2,}/g;
const MULTI_NEWLINE_RE = /\n{3,}/g;

export function cleanForSpeech(text: string): string {
  return (text ?? "")
    .replace(END_TOKEN_RE, "")
    .replace(CODE_BLOCK_RE, "（コード省略）")
    .replace(MARKDOWN_LINK_RE, "$1")
    .replace(INLINE_CODE_RE, "$1")
    .replace(HEADING_RE, "")
    .replace(BOLD_ITALIC_RE, "")
    .replace(URL_RE, "（URL省略）")
    .replace(MULTI_SPACE_RE, " ")
    .replace(MULTI_NEWLINE_RE, "\n\n")
    .trim();
}
