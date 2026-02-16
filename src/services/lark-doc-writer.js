function splitParagraphs(text, maxLen = 1800) {
  const input = (text || "").toString().replace(/\r\n/g, "\n");
  const paras = input
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter(Boolean);

  const out = [];
  for (const p of paras) {
    if (p.length <= maxLen) {
      out.push(p);
      continue;
    }
    // Chunk long paragraphs to avoid API limits.
    for (let i = 0; i < p.length; i += maxLen) {
      out.push(p.slice(i, i + maxLen));
    }
  }
  return out;
}

export class LarkDocWriter {
  constructor(larkClient, config) {
    this.client = larkClient;
    this.config = config;
    this._lastWriteAtMs = 0;
  }

  async appendText(docId, text) {
    const throttleMs = this.config.write?.throttleMs ?? 3000;
    const now = Date.now();
    if (now - this._lastWriteAtMs < throttleMs) return { throttled: true };

    const maxChars = this.config.write?.maxAppendChars ?? 8000;
    const clipped = (text || "").toString().slice(0, maxChars);
    const paragraphs = splitParagraphs(clipped);

    const res = await this.client.appendParagraphs(docId, paragraphs);
    this._lastWriteAtMs = now;
    return res;
  }
}

