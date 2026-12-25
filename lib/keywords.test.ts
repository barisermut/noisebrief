import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ParagraphWithKeyword } from "@/app/components/ParagraphWithKeyword";
import { validateParagraphs } from "./claude";
import { linkSegments } from "./keywords";
import { sendDigestEmail } from "./resend";
import { useMockServices, type MockServices } from "./test-utils";

const URL_A = "https://example.com/a";
const paragraph = {
  text: "Today OpenAI (US) ships a model & everyone reacts.",
  keywords: [{ keyword: "openai (us)", url: URL_A }],
};

describe("keyword links", () => {
  let mock: MockServices;
  beforeAll(async () => void (mock = await useMockServices()));
  afterAll(() => mock.close());

  it("keeps a differently cased keyword from validation through email and website", async () => {
    const [valid] = validateParagraphs([paragraph], [URL_A]);
    expect(valid.keywords).toHaveLength(1);

    await sendDigestEmail("a@example.com", { title: "T", date: "2026-12-25", paragraphs: [valid] }, "token", "key");
    expect(mock.state.emails[0].html).toMatch(/<a href="https:\/\/example\.com\/a"[^>]*>OpenAI \(US\)<\/a> ships a model &amp; everyone/);

    expect(renderToStaticMarkup(createElement(ParagraphWithKeyword, { paragraph: valid }))).toMatch(
      /<a href="https:\/\/example\.com\/a"[^>]*>OpenAI \(US\)</
    );
  });

  it("never repeats text when keywords overlap", () => {
    const segments = linkSegments("Apple Vision Pro sells out", [
      { keyword: "vision pro", url: "u1" },
      { keyword: "Apple Vision", url: "u2" },
    ]);
    expect(segments.map((s) => s.text).join("")).toBe("Apple Vision Pro sells out");
    expect(segments.filter((s) => s.url)).toEqual([{ text: "Apple Vision", url: "u2" }]);
  });

  it("is not thrown off by characters that change length when lowercased", () => {
    expect(linkSegments("İİİ meets OpenAI today", [{ keyword: "openai", url: "u" }])[1]).toEqual({ text: "OpenAI", url: "u" });
  });
});
