import crypto from "crypto";

export class ConversationExtractor {
  constructor(config) {
    this.config = config;
    this._writeHistory = new Set();
  }

  normalizeMessageContent(value) {
    if (typeof value === "string") return value;
    if (value == null) return "";
    if (typeof value === "number" || typeof value === "boolean" || typeof value === "bigint") {
      return String(value);
    }
    if (Array.isArray(value)) {
      return value
        .map((part) => {
          if (typeof part === "string") return part;
          if (!part || typeof part !== "object") return "";
          if (part.type === "text" && typeof part.text === "string") return part.text;
          if ((part.type === "output_text" || part.type === "input_text") && typeof part.text === "string") return part.text;
          if (typeof part.text === "string") return part.text;
          if (part.text && typeof part.text.value === "string") return part.text.value;
          if (typeof part.content === "string") return part.content;
          return "";
        })
        .join("");
    }
    if (typeof value === "object") {
      if (typeof value.text === "string") return value.text;
      if (value.text && typeof value.text.value === "string") return value.text.value;
      if (typeof value.content === "string") return value.content;
      try {
        const json = JSON.stringify(value);
        return json === "{}" ? "" : json;
      } catch {
        return "";
      }
    }
    return "";
  }

  extractContent(messages, strategy = "smart") {
    if (!Array.isArray(messages) || messages.length === 0) {
      return { userMessage: "", assistantMessage: "", fullConversation: [] };
    }

    if (strategy === "full_session") {
      const normalized = messages.map((m) => ({
        ...m,
        content: this.normalizeMessageContent(m?.content),
      }));
      return {
        fullConversation: normalized,
        userMessage: normalized.filter((m) => m.role === "user").map((m) => m.content).join("\n"),
        assistantMessage: normalized.filter((m) => m.role === "assistant").map((m) => m.content).join("\n"),
      };
    }

    if (strategy === "smart") {
      const substantive = messages.filter((m) => {
        const content = this.normalizeMessageContent(m?.content).trim();
        return content.length >= 10 && !this.isGreeting(content);
      });
      if (substantive.length === 0) return { userMessage: "", assistantMessage: "" };
      const lastUser = [...substantive].reverse().find((m) => m.role === "user");
      const lastAssistant = [...substantive].reverse().find((m) => m.role === "assistant");
      return {
        userMessage: this.normalizeMessageContent(lastUser?.content),
        assistantMessage: this.normalizeMessageContent(lastAssistant?.content),
      };
    }

    // last_turn
    const lastUser = [...messages].reverse().find((m) => m.role === "user");
    const lastAssistant = [...messages].reverse().find((m) => m.role === "assistant");
    return {
      userMessage: this.normalizeMessageContent(lastUser?.content),
      assistantMessage: this.normalizeMessageContent(lastAssistant?.content),
    };
  }

  isGreeting(content) {
    const greetings = [
      "你好",
      "hello",
      "hi",
      "嗨",
      "谢谢",
      "thanks",
      "thank you",
      "bye",
      "再见",
      "ok",
      "okay",
      "好的",
    ];
    const lower = (content || "").toLowerCase().trim();
    return greetings.some((g) => lower === g || lower === g + "!" || lower === g + "！");
  }

  shouldWrite(content) {
    const minLength = this.config.write?.minContentLength ?? 50;
    // Skip plugin control commands.
    if ((content?.userMessage || "").trim().toLowerCase().startsWith("/lark")) {
      return false;
    }
    if ((content?.assistantMessage || "").includes("```")) return true;
    if (this.isGreeting(content?.userMessage) || this.isGreeting(content?.assistantMessage)) return false;
    const total = (content?.userMessage?.length || 0) + (content?.assistantMessage?.length || 0);
    if (total < minLength) return false;

    const hash = crypto
      .createHash("sha256")
      .update(`${content?.userMessage || ""}\n---\n${content?.assistantMessage || ""}`)
      .digest("hex");
    if (this._writeHistory.has(hash)) return false;
    this._writeHistory.add(hash);
    return true;
  }

  formatAppendText(content, meta = {}) {
    const now = new Date();
    const ts = now.toISOString().replace("T", " ").slice(0, 19);
    const header = [
      `[OpenClaw] ${ts}`,
      meta.channel ? `Channel: ${meta.channel}` : null,
      meta.sessionId ? `Session: ${meta.sessionId}` : null,
      meta.docTitle ? `Doc: ${meta.docTitle}` : null,
      meta.docUrl ? `URL: ${meta.docUrl}` : null,
    ]
      .filter(Boolean)
      .join("\n");

    const body = [
      "",
      "User:",
      (content?.userMessage || "").trim(),
      "",
      "Assistant:",
      (content?.assistantMessage || "").trim(),
      "",
    ].join("\n");

    const text = `${header}${body}`.trim() + "\n";
    const max = this.config.write?.maxAppendChars ?? 8000;
    return text.length <= max ? text : text.slice(0, max) + "\n...[truncated]\n";
  }
}
