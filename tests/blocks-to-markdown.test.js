import { describe, expect, it } from "vitest";
import { convertBlocksToMarkdown, extractText } from "../src/services/lark-doc.js";

describe("blocks-to-markdown", () => {
  it("extracts styled text runs", () => {
    const elements = [
      { text_run: { content: "A", text_element_style: { bold: true } } },
      { text_run: { content: "B", text_element_style: { italic: true } } },
      { text_run: { content: "C", text_element_style: { inline_code: true } } },
    ];
    expect(extractText(elements)).toBe("**A***B*`C`");
  });

  it("converts basic blocks to markdown", async () => {
    const blocks = [
      { block_type: 1, page: { elements: [{ text_run: { content: "Doc Title" } }] } },
      { block_type: 4, heading2: { elements: [{ text_run: { content: "Section" } }] } },
      { block_type: 2, text: { elements: [{ text_run: { content: "Hello world" } }] } },
      { block_type: 12, bullet: { elements: [{ text_run: { content: "Item" } }] } },
      { block_type: 14, code: { elements: [{ text_run: { content: "console.log(1)" } }], style: { language: "js" } } },
      { block_type: 22 },
    ];

    const md = await convertBlocksToMarkdown(blocks);
    expect(md).toContain("# Doc Title");
    expect(md).toContain("## Section");
    expect(md).toContain("Hello world");
    expect(md).toContain("- Item");
    expect(md).toContain("```js");
    expect(md).toContain("console.log(1)");
    expect(md).toContain("---");
  });
});
