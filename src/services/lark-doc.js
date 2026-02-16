/**
 * Lark/Feishu doc helpers:
 * - Link extraction + docId parsing
 * - docx blocks -> markdown-ish conversion
 * - Build prependContext for OpenClaw
 */

/**
 * Extract Lark/Feishu doc links from text.
 *
 * Supported examples:
 * - https://xxx.feishu.cn/docx/AbCdEfGhIjKlMnOp
 * - https://xxx.larksuite.com/docx/AbCdEfGhIjKlMnOp
 * - https://xxx.feishu.cn/docs/AbCdEfGhIjKlMnOp (older)
 */
export function extractLarkDocLinks(text) {
  const input = (text || "").toString();
  if (!input) return [];

  // Keep it permissive: any http(s) URL that looks like a doc/docx path.
  const urlRe = /\bhttps?:\/\/[^\s)]+/gi;
  const urls = input.match(urlRe) || [];

  const results = [];
  for (const url of urls) {
    const docId = parseDocIdFromUrl(url);
    if (!docId) continue;
    results.push({ url, docId });
  }
  return results;
}

export function parseDocIdFromUrl(url) {
  try {
    const u = new URL(url);
    const host = (u.hostname || "").toLowerCase();
    if (
      !host.includes("feishu") &&
      !host.includes("larksuite") &&
      !host.includes("larkoffice")
    ) {
      return null;
    }

    // Typical: /docx/<token>
    // Older:   /docs/<token>
    const m = u.pathname.match(/\/(docx|docs)\/([a-zA-Z0-9]+)\b/);
    if (m?.[2]) return m[2];

    // Some share links embed token in query: ?docToken=xxxx
    const q = u.searchParams.get("docToken") || u.searchParams.get("doc_token");
    if (q) return q;

    return null;
  } catch {
    return null;
  }
}

export function extractText(elements) {
  if (!Array.isArray(elements) || elements.length === 0) return "";

  const parts = [];
  for (const el of elements) {
    if (!el || typeof el !== "object") continue;

    if (el.text_run) {
      let text = el.text_run.content || "";
      const style = el.text_run.text_element_style || el.text_run.style;
      if (style) {
        if (style.bold) text = `**${text}**`;
        if (style.italic) text = `*${text}*`;
        if (style.strikethrough) text = `~~${text}~~`;
        if (style.inline_code) text = `\`${text}\``;
      }
      parts.push(text);
      continue;
    }

    if (el.mention_doc) {
      const title = el.mention_doc.title || "Untitled Document";
      const docUrl = el.mention_doc.url || "";
      parts.push(docUrl ? `[${title}](${docUrl})` : `【${title}】`);
      continue;
    }

    if (el.mention_user) {
      parts.push("@user");
      continue;
    }

    if (el.equation) {
      parts.push(el.equation.content || "");
      continue;
    }
  }

  return parts.join("");
}

export async function convertBlocksToMarkdown(blocks, { onSheet } = {}) {
  if (!Array.isArray(blocks) || blocks.length === 0) return "";

  const lines = [];

  for (const block of blocks) {
    const t = block?.block_type;
    switch (t) {
      case 1: // Page (title)
        if (block?.page?.elements) {
          const title = extractText(block.page.elements);
          if (title.trim()) {
            lines.push(`# ${title}`);
            lines.push("");
          }
        }
        break;

      case 2: // Text
        if (block?.text?.elements) {
          const text = extractText(block.text.elements);
          if (text.trim()) {
            lines.push(text);
            lines.push("");
          }
        }
        break;

      case 3:
        if (block?.heading1?.elements) {
          lines.push(`# ${extractText(block.heading1.elements)}`);
          lines.push("");
        }
        break;
      case 4:
        if (block?.heading2?.elements) {
          lines.push(`## ${extractText(block.heading2.elements)}`);
          lines.push("");
        }
        break;
      case 5:
        if (block?.heading3?.elements) {
          lines.push(`### ${extractText(block.heading3.elements)}`);
          lines.push("");
        }
        break;
      case 6:
        if (block?.heading4?.elements) {
          lines.push(`#### ${extractText(block.heading4.elements)}`);
          lines.push("");
        }
        break;
      case 7:
        if (block?.heading5?.elements) {
          lines.push(`##### ${extractText(block.heading5.elements)}`);
          lines.push("");
        }
        break;
      case 8:
        if (block?.heading6?.elements) {
          lines.push(`###### ${extractText(block.heading6.elements)}`);
          lines.push("");
        }
        break;

      case 12: // Bullet
        if (block?.bullet?.elements) {
          const text = extractText(block.bullet.elements);
          if (text.trim()) lines.push(`- ${text}`);
        }
        break;

      case 13: // Ordered
        if (block?.ordered?.elements) {
          const text = extractText(block.ordered.elements);
          if (text.trim()) lines.push(`1. ${text}`);
        }
        break;

      case 14: // Code
        if (block?.code?.elements) {
          const text = extractText(block.code.elements);
          const lang = block?.code?.style?.language || "";
          lines.push("```" + lang);
          lines.push(text);
          lines.push("```");
          lines.push("");
        }
        break;

      case 15: // Quote
        if (block?.quote?.elements) {
          const text = extractText(block.quote.elements);
          if (text.trim()) {
            lines.push(`> ${text}`);
            lines.push("");
          }
        }
        break;

      case 17: // Todo
        if (block?.todo?.elements) {
          const text = extractText(block.todo.elements);
          const checked = block?.todo?.style?.done ? "x" : " ";
          if (text.trim()) lines.push(`- [${checked}] ${text}`);
        }
        break;

      case 22: // Divider
        lines.push("---");
        lines.push("");
        break;

      case 27: // Image
        if (block?.image) {
          const token = block.image.token || "";
          lines.push(token ? `![image](${token})` : "![image]()");
          lines.push("");
        }
        break;

      case 30: // Sheet/Table
        if (typeof onSheet === "function" && block?.sheet?.token) {
          try {
            const md = await onSheet(block.sheet.token);
            if (md && md.trim()) {
              lines.push(md);
              lines.push("");
            } else {
              lines.push("| Empty Table |");
              lines.push("|------------|");
              lines.push("");
            }
          } catch {
            lines.push("| Table (Error loading content) |");
            lines.push("|-------------------------------|");
            lines.push("");
          }
        } else {
          // Keep a non-crashing placeholder.
          lines.push("| Table |");
          lines.push("|-------|");
          lines.push("");
        }
        break;

      case 40: // add_ons (e.g. mermaid)
        if (block?.add_ons?.record) {
          try {
            const recordData = JSON.parse(block.add_ons.record);
            if (recordData?.data && recordData?.view === "chart") {
              lines.push("```mermaid");
              lines.push(String(recordData.data));
              lines.push("```");
              lines.push("");
            } else {
              lines.push("*[Add-on content]*");
              lines.push("");
            }
          } catch {
            lines.push("*[Add-on content - parse error]*");
            lines.push("");
          }
        }
        break;

      default: {
        // Last resort: try to find a field with {elements:[...]} and extract text.
        for (const key of Object.keys(block || {})) {
          const v = block?.[key];
          if (v?.elements) {
            const text = extractText(v.elements);
            if (text.trim()) {
              lines.push(text);
              lines.push("");
            }
            break;
          }
        }
        break;
      }
    }
  }

  return lines.join("\n").trim();
}

function clampText(s, maxChars) {
  const text = (s || "").toString();
  const limit = Number(maxChars) > 0 ? Number(maxChars) : 0;
  if (!limit || text.length <= limit) return text;
  return text.slice(0, limit) + "\n...[truncated]";
}

export async function buildDocContext(larkClient, docId, { url, maxChars } = {}) {
  const { blocks } = await larkClient.getDocumentBlocks(docId);

  // Prefer deriving title from the first page block to avoid an extra API call.
  let title = "";
  if (Array.isArray(blocks) && blocks.length > 0) {
    const first = blocks[0];
    if (first?.block_type === 1 && first?.page?.elements) {
      title = extractText(first.page.elements).trim();
    }
  }

  const markdown = await convertBlocksToMarkdown(blocks);
  const snippet = clampText(markdown, maxChars || 8000);
  const safeUrl = url || "";

  const header = [
    "# Lark Document Context",
    title ? `Title: ${title}` : null,
    safeUrl ? `URL: ${safeUrl}` : null,
    `DocID: ${docId}`,
    "",
  ]
    .filter(Boolean)
    .join("\n");

  const body = snippet ? `---\n${snippet}\n---\n` : "";

  return {
    title,
    markdown,
    prependContext: `${header}${body}`.trim() + "\n",
  };
}

