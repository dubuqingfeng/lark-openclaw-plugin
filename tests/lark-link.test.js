import { describe, expect, it } from "vitest";
import { extractLarkDocLinks, parseDocIdFromUrl } from "../src/services/lark-doc.js";

describe("lark-link", () => {
  it("parses docx token from feishu link", () => {
    expect(parseDocIdFromUrl("https://foo.feishu.cn/docx/AbCdEf123")).toBe("AbCdEf123");
  });

  it("parses docs token from older link", () => {
    expect(parseDocIdFromUrl("https://foo.larksuite.com/docs/XYZ987")).toBe("XYZ987");
  });

  it("extracts multiple links", () => {
    const text = "see https://a.feishu.cn/docx/AAA and https://b.larksuite.com/docx/BBB";
    const links = extractLarkDocLinks(text);
    expect(links.map((l) => l.docId)).toEqual(["AAA", "BBB"]);
  });
});
