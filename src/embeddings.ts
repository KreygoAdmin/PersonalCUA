import { embedText, type Note } from "./gemini.js";
import { config } from "./config.js";

function cosineSimilarity(a: number[], b: number[]): number {
  let dot = 0, normA = 0, normB = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  return denom === 0 ? 0 : dot / denom;
}

// Returns the top N most relevant notes for the given query.
// Notes without embeddings are scored lower but not excluded.
export async function findRelevantNotes(
  query: string,
  notes: Note[],
  topN: number = config.relevantNotesTopN,
): Promise<Note[]> {
  if (notes.length <= topN) return notes;
  if (!config.embeddingsEnabled) return notes.slice(0, topN);

  let queryEmbedding: number[];
  try {
    queryEmbedding = await embedText(query);
  } catch (err) {
    console.warn("[Embeddings] Failed to embed query, falling back to recency:", err instanceof Error ? err.message : err);
    return notes.slice(-topN); // fallback: most recently created
  }

  const scored = notes.map((note) => {
    if (!note.embedding || note.embedding.length === 0) {
      return { note, score: -1 }; // no embedding → deprioritized but included
    }
    return { note, score: cosineSimilarity(queryEmbedding, note.embedding) };
  });

  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, topN).map((s) => s.note);
}
