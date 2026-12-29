export interface CodeChunk {
  readonly path: string;
  readonly startLine: number;
  readonly endLine: number;
  readonly section: string;
  readonly text: string;
}
export interface SearchHit extends Omit<CodeChunk, "text"> {
  readonly line: number;
  readonly snippet: string;
  readonly score: number;
  readonly matchedTerms: number;
}
const STOP = new Set(
  "the and for with this that where how what from into does are can где как что это для при или найти найди покажи нужно который чтобы из по на в и с".split(
    " ",
  ),
);

function stem(word: string): string {
  if (/^[а-я]+$/.test(word) && word.length >= 5)
    return word.replace(
      /(?:иями|ями|ами|ого|ему|ому|ыми|ими|иях|ах|ях|ов|ев|ей|ий|ый|ой|ая|яя|ое|ее|ые|ие|ую|юю|ом|ем|ам|ям|а|я|ы|и|у|ю|е|о)$/,
      "",
    );
  return /^[a-z]+$/.test(word) && word.length > 4 ? word.replace(/s$/, "") : word;
}

/** Keep full identifiers as well as camelCase/snake_case components. No regex from user input. */
export function searchTerms(text: string): string[] {
  const identifiers = text.normalize("NFKC").match(/[\p{L}\p{N}_]+/gu) ?? [];
  const parts = identifiers.flatMap((word) => [
    ...new Set([
      word,
      ...word
        .replace(/([a-z\d])([A-Z])/g, "$1 $2")
        .replace(/([A-Z])([A-Z][a-z])/g, "$1 $2")
        .split(/[\s_]+/),
    ]),
  ]);
  return parts
    .map((word) => word.toLowerCase().replaceAll("ё", "е"))
    .filter((word) => word.length >= 2 && word.length <= 100 && !STOP.has(word))
    .map(stem);
}

const HEADER =
  /^\s*(?:(?:export|default|pub(?:\([^)]*\))?|async|unsafe|static|public|private|protected)\s+)*(?:(?:function|class|interface|type|enum|struct|trait|impl|fn|def)\b|(?:const|let|var)\s+\w+\s*=\s*(?:async\s*)?(?:\([^)]*\)|\w+)\s*=>)|^#{1,6}\s/;

/** Line-aligned chunks. Labels are heuristics, not an AST-derived call graph. */
export function codeChunks(path: string, text: string, maxChunks = 10001): CodeChunk[] {
  const lines = text.split(/\r?\n/);
  const chunks: CodeChunk[] = [];
  let section = "";
  let start = 0;
  let size = 0;
  const flush = (end: number) => {
    const body = lines.slice(start, end).join("\n");
    if (body.trim()) chunks.push({ path, startLine: start + 1, endLine: end, section, text: body });
  };
  for (let i = 0; i < lines.length; i++) {
    if (chunks.length >= maxChunks) return chunks;
    const line = lines[i]!;
    if (HEADER.test(line)) {
      if (i > start) {
        flush(i);
        start = i;
        size = 0;
      }
      section = line.trim().slice(0, 120);
    }
    if (i > start && (size + line.length > 1600 || i - start >= 80)) {
      flush(i);
      let overlap = 0;
      let next = i;
      while (next > start && i - next < 3 && overlap + lines[next - 1]!.length < 180) {
        next--;
        overlap += lines[next]!.length + 1;
      }
      start = next;
      size = overlap;
    }
    size += line.length + 1;
  }
  flush(lines.length);
  return chunks;
}

function counts(text: string): Map<string, number> {
  const result = new Map<string, number>();
  for (const term of searchTerms(text)) result.set(term, (result.get(term) ?? 0) + 1);
  return result;
}

function termPosition(ids: Uint32Array, id: number | undefined): number {
  if (id === undefined) return -1;
  let low = 0;
  let high = ids.length - 1;
  while (low <= high) {
    const middle = (low + high) >>> 1;
    if (ids[middle] === id) return middle;
    if (ids[middle]! < id) low = middle + 1;
    else high = middle - 1;
  }
  return -1;
}

/** Built only when source chunks change; reused for every subsequent search. */
export class RankedCodeIndex {
  private readonly documents;
  private readonly vocabulary = new Map<string, number>();
  private readonly frequency: number[] = [];
  private readonly averageLength: number;
  private wordId(word: string): number {
    let id = this.vocabulary.get(word);
    if (id === undefined) {
      id = this.vocabulary.size;
      this.vocabulary.set(word, id);
      this.frequency.push(0);
    }
    return id;
  }
  constructor(chunks: readonly CodeChunk[]) {
    this.documents = chunks.map((chunk) => {
      const terms = counts(chunk.text);
      const entries = [...terms]
        .map(([word, count]) => [this.wordId(word), count] as const)
        .sort(([a], [b]) => a - b);
      for (const [id] of entries) this.frequency[id] = (this.frequency[id] ?? 0) + 1;
      const ids = (text: string) =>
        Uint32Array.from(
          [...new Set(searchTerms(text))].map((word) => this.wordId(word)).sort((a, b) => a - b),
        );
      return {
        chunk,
        terms: Uint32Array.from(entries.map(([id]) => id)),
        counts: Uint16Array.from(entries.map(([, count]) => count)),
        pathTerms: ids(chunk.path),
        sectionTerms: ids(chunk.section),
        length: [...terms.values()].reduce((a, b) => a + b, 0),
      };
    });
    this.averageLength =
      this.documents.reduce((sum, item) => sum + item.length, 0) / Math.max(1, chunks.length) || 1;
  }
  search(query: string, detailed = false): SearchHit[] {
    const terms = [...new Set(searchTerms(query))].slice(0, 16);
    if (!terms.length) return [];
    const normalize = (value: string) =>
      value.normalize("NFKC").toLowerCase().replaceAll("\\", "/").replaceAll("ё", "е");
    const literal = normalize(query.trim());
    const queryTerms = terms.map((term) => {
      const id = this.vocabulary.get(term);
      const df = id === undefined ? 0 : (this.frequency[id] ?? 0);
      return { id, idf: Math.log(1 + (this.documents.length - df + 0.5) / (df + 0.5)) };
    });
    const identifier = /^[\p{L}\p{N}_./\\:-]+$/u.test(literal);
    const escaped = literal.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const literalPattern = new RegExp(
      `(?:^|[^\\p{L}\\p{N}_])${escaped}(?=$|[^\\p{L}\\p{N}_])`,
      "u",
    );
    const hasLiteral = (value: string) => identifier && literalPattern.test(normalize(value));
    const strictIdentifier = identifier && /[a-z\d][A-Z]|_|[/\\]|\.[a-z]/.test(query.trim());
    const ranked = this.documents
      .flatMap(({ chunk, terms: tf, counts: frequencies, length, pathTerms, sectionTerms }) => {
        const exact = hasLiteral(chunk.text) || hasLiteral(chunk.path);
        if (strictIdentifier && !exact) return [];
        let score = 0;
        let matchedTerms = 0;
        for (const { id, idf } of queryTerms) {
          const position = termPosition(tf, id);
          const frequency = position < 0 ? 0 : frequencies[position]!;
          const pathMatch = termPosition(pathTerms, id) >= 0;
          const sectionMatch = termPosition(sectionTerms, id) >= 0;
          if (frequency || pathMatch || sectionMatch) matchedTerms++;
          score +=
            idf *
            ((frequency * 2.5) / (frequency + 1.5 * (0.25 + (0.75 * length) / this.averageLength)) +
              (pathMatch ? 1.5 : 0) +
              (sectionMatch ? 0.5 : 0));
        }
        if (!matchedTerms) return [];
        score *= 0.5 + matchedTerms / terms.length;
        if (exact) score += 12;
        return [{ chunk, score, matchedTerms }];
      })
      .sort(
        (a, b) =>
          b.score - a.score ||
          a.chunk.path.localeCompare(b.chunk.path) ||
          a.chunk.startLine - b.chunk.startLine,
      );
    const perFile = new Map<string, number>();
    const hits: SearchHit[] = [];
    for (const row of ranked) {
      const { chunk, score, matchedTerms } = row;
      const count = perFile.get(chunk.path) ?? 0;
      if (count >= (detailed ? 2 : 1)) continue;
      let line = chunk.startLine;
      let snippet = "";
      let best = -1;
      chunk.text.split("\n").forEach((text, offset) => {
        const words = new Set(searchTerms(text));
        const matches = terms.filter((term) => words.has(term)).length + (hasLiteral(text) ? 4 : 0);
        if (text.trim() && matches > best) {
          best = matches;
          line = chunk.startLine + offset;
          snippet = text.trim();
        }
      });
      if (hits.some((prior) => prior.path === chunk.path && prior.line === line)) continue;
      perFile.set(chunk.path, count + 1);
      hits.push({
        path: chunk.path,
        startLine: chunk.startLine,
        endLine: chunk.endLine,
        section: chunk.section,
        line,
        snippet,
        score,
        matchedTerms,
      });
      if (hits.length >= (detailed ? 10 : 3)) break;
    }
    return hits;
  }
}

export function renderSearchHits(
  hits: readonly SearchHit[],
  detailed = false,
  budgetTokens = detailed ? 1536 : 512,
): string[] {
  if (!Number.isInteger(budgetTokens) || budgetTokens < 64 || budgetTokens > 2048)
    throw new Error("budget_tokens must be an integer from 64 to 2048.");
  let used = 0;
  return hits.flatMap((hit) => {
    const snippet = hit.snippet.replace(/[\r\n\t]/g, " ").slice(0, detailed ? 400 : 160);
    const context = hit.section
      ? `; ${hit.section.replace(/[\r\n\t]/g, " ").slice(0, detailed ? 120 : 70)}`
      : "";
    const result = `${hit.path}:${hit.line}: ${snippet} [read ${hit.startLine}-${hit.endLine}${context}]`;
    const bytes = Buffer.byteLength(result, "utf8") + 1;
    if (used + bytes > budgetTokens * 3) return [];
    used += bytes;
    return [result];
  });
}
