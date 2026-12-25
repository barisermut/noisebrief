import type { ParagraphKeyword } from "@/types/brief";

/** First case-insensitive match of `keyword`, as positions in the original text; null when absent. */
export function findKeyword(text: string, keyword: string): { start: number; end: number } | null {
  if (!keyword) return null;
  // A regex, not toLowerCase(): lowercasing can change the length of some characters and shift positions.
  const match = new RegExp(keyword.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i").exec(text);
  return match && { start: match.index, end: match.index + match[0].length };
}

/**
 * Cuts a paragraph into plain and linked segments. The website and the emails both render from this,
 * so they always show the same links, in the paragraph's own casing.
 */
export function linkSegments(text: string, keywords: ParagraphKeyword[]): { text: string; url: string | null }[] {
  const matches = keywords
    .flatMap(({ keyword, url }) => {
      const found = findKeyword(text, keyword);
      return found ? [{ ...found, url }] : [];
    })
    .sort((a, b) => a.start - b.start);

  const segments: { text: string; url: string | null }[] = [];
  let cursor = 0;
  for (const { start, end, url } of matches) {
    if (start < cursor) continue; // overlaps the previous link
    if (start > cursor) segments.push({ text: text.slice(cursor, start), url: null });
    segments.push({ text: text.slice(start, end), url });
    cursor = end;
  }
  if (cursor < text.length) segments.push({ text: text.slice(cursor), url: null });
  return segments;
}
