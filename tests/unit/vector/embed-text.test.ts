import { describe, expect, it } from "vitest";
import { embeddingText, MAX_EMBED_CHARS } from "@/lib/vector/embed-text";

const doc = (texts: string[]) => ({
  nodeType: "document",
  data: {},
  content: texts.map((value) => ({
    nodeType: "paragraph",
    data: {},
    content: [{ nodeType: "text", value, marks: [{ type: "bold" }], data: {} }],
  })),
});

describe("embeddingText", () => {
  it("keeps only the words of a rich-text document", () => {
    const out = embeddingText(JSON.stringify(doc(["How many drinks", "for 100 guests?"])));
    expect(out).toBe("How many drinks for 100 guests?");
    expect(out).not.toContain("nodeType");
  });

  it("accepts the document as an object too", () => {
    expect(embeddingText(doc(["Hi", "there"]))).toBe("Hi there");
  });

  it("leaves markdown and plain text alone, apart from spaces", () => {
    expect(embeddingText("## Title\n\nSome   body")).toBe("## Title Some body");
  });

  it("caps a very long post under the model limit", () => {
    const long = embeddingText(JSON.stringify(doc(Array.from({ length: 4000 }, () => "thirty percent water and soft drinks"))));
    expect(long.length).toBe(MAX_EMBED_CHARS);
  });

  it("treats broken JSON as plain text", () => {
    expect(embeddingText("{not json")).toBe("{not json");
  });
});
