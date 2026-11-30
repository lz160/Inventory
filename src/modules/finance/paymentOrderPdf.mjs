import { readFileSync } from 'node:fs';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';

const maxPages = 24;
const maxTokens = 16_000;
const maxTextLength = 256_000;

async function extractTokens(data) {
  const task = getDocument({ data, verbosity: 0, stopAtErrors: true });
  try {
    const doc = await task.promise;
    if (doc.numPages > maxPages) return { error: 'pages' };
    const pages = [];
    let tokenCount = 0;
    let textLength = 0;

    for (let pageNumber = 1; pageNumber <= doc.numPages; pageNumber++) {
      const page = await doc.getPage(pageNumber);
      const reader = page.streamTextContent().getReader();
      const tokens = [];
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          for (const item of value.items) {
            if (typeof item.str !== 'string' || !Array.isArray(item.transform)) continue;
            textLength += item.str.length;
            if (textLength > maxTextLength) return { error: 'text' };
            if (!item.str.trim()) continue;
            if (++tokenCount > maxTokens) return { error: 'text' };
            tokens.push({
              page: pageNumber,
              x: Number(item.transform[4]) || 0,
              y: Number(item.transform[5]) || 0,
              str: item.str,
            });
          }
        }
      } finally {
        reader.releaseLock();
      }
      pages.push(tokens);
    }
    return { pages };
  } finally {
    await task.destroy();
  }
}

try {
  const data = new Uint8Array(readFileSync(0));
  const result = await extractTokens(data);
  process.stdout.write(JSON.stringify(result));
} catch {
  process.stdout.write(JSON.stringify({ error: 'invalid' }));
}
