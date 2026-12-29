// Finds the web addresses in a text, so that they can be opened.

export type TextPart = { text: string; href?: string };

// Punctuation after an address usually belongs to the sentence, and a closing
// bracket only belongs to the address if it was opened there.
function trimEnd(address: string) {
  for (;;) {
    const last = address.at(-1)!, opening = { ')': '(', ']': '[' }[last];
    if (opening ? address.split(last).length <= address.split(opening).length : !/[.,;:!?'*_]/.test(last)) return address;
    address = address.slice(0, -1);
  }
}

export function textParts(text: string): TextPart[] {
  const parts: TextPart[] = [];
  let end = 0;
  for (const match of text.matchAll(/\bhttps?:\/\/[^\s<>"“”]+/gi)) {
    const address = trimEnd(match[0]);
    if (!URL.canParse(address)) continue;
    if (match.index > end) parts.push({ text: text.slice(end, match.index) });
    parts.push({ text: address, href: address });
    end = match.index + address.length;
  }
  if (end < text.length) parts.push({ text: text.slice(end) });
  return parts;
}
