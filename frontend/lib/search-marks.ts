import type { InferredName, SearchSegment } from "@/lib/api/types";

/**
 * Carry the marks of the last text we had read onto the text as it stands now, so the
 * underlines keep up with typing instead of vanishing until the next answer arrives.
 */
export function carryMarks(segments: readonly SearchSegment[], text: string): SearchSegment[] {
  const read = segments.map((segment) => segment.text).join("");
  if (read === text) return [...segments];

  const shortest = Math.min(read.length, text.length);
  let head = 0;
  while (head < shortest && read[head] === text[head]) head += 1;
  let tail = 0;
  while (
    tail < shortest - head &&
    read[read.length - 1 - tail] === text[text.length - 1 - tail]
  ) {
    tail += 1;
  }

  const marks: Array<{ start: number; end: number; names: InferredName[] }> = [];
  const shift = text.length - read.length;
  const typed = text.slice(head, text.length - tail);
  const grows = /^\S*/.exec(typed)?.[0].length ?? 0;

  let at = 0;
  for (const segment of segments) {
    const start = at;
    const end = at + segment.text.length;
    at = end;
    if (segment.names.length === 0) continue;
    if (end < head) marks.push({ start, end, names: segment.names });
    else if (start < head) {
      const kept = end === head ? head + grows : head;
      marks.push({ start, end: kept, names: segment.names });
    } else if (start >= read.length - tail) {
      marks.push({ start: start + shift, end: end + shift, names: segment.names });
    }
  }

  const carried: SearchSegment[] = [];
  let cursor = 0;
  for (const mark of marks) {
    if (mark.start > cursor) {
      carried.push({ text: text.slice(cursor, mark.start), names: [] });
    }
    carried.push({ text: text.slice(mark.start, mark.end), names: mark.names });
    cursor = mark.end;
  }
  if (cursor < text.length) carried.push({ text: text.slice(cursor), names: [] });
  return carried;
}
