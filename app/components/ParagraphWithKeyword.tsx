import { memo } from "react";
import { linkSegments } from "@/lib/keywords";
import type { BriefParagraph } from "@/types/brief";

interface ParagraphWithKeywordProps {
  paragraph: BriefParagraph;
}

function ParagraphWithKeywordComponent({ paragraph }: ParagraphWithKeywordProps) {
  return (
    <>
      {linkSegments(paragraph.text, paragraph.keywords ?? []).map((segment, i) =>
        segment.url === null ? (
          segment.text
        ) : (
          <a
            key={i}
            href={segment.url}
            target="_blank"
            rel="noopener noreferrer"
            className="text-link underline decoration-link/40 underline-offset-2 transition-colors hover:text-link-hover hover:decoration-link-hover"
          >
            {segment.text}
            <span className="sr-only"> (opens in a new tab)</span>
          </a>
        )
      )}
    </>
  );
}

export const ParagraphWithKeyword = memo(ParagraphWithKeywordComponent);
