import type { Mark } from "@/lib/search-reading";

/** The shopper's own words, underlined where the search understood them. */
export function MarkedText({ marks }: { marks: readonly Mark[] }) {
  return marks.map((mark, index) => {
    if (mark.state === "on") {
      return (
        <span key={index} className="marked">
          {mark.text}
        </span>
      );
    }
    if (mark.state === "replaced") {
      return (
        <s key={index} className="struck">
          {mark.text}
        </s>
      );
    }
    return <span key={index}>{mark.text}</span>;
  });
}
