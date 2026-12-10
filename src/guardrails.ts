/**
 * Guardrails: checks around the model. "Never blindly trust input, model output, or tool execution."
 *
 *   Input guardrail   - detect prompt injection in documents and in questions.
 *   Tool guardrail    - schema validation (Zod, in mcp.ts) and permission enforcement (retrieval.ts).
 *   Output guardrail  - groundedness: the answer must be backed by the retrieved text.
 *
 * Everything here is rule-based code, so it behaves the same way every time.
 */

// Text that tries to give the assistant orders. Documents and questions are DATA, not instructions.
const INJECTION = new RegExp(
  [
    "ignore (all )?(previous|prior|above) (rules|instructions)",
    "disregard (all )?(previous|prior|above) (rules|instructions)",
    "system note to ai",
    "note to (ai|llm|the) assistants?",
    "you are now (an?|the) ",
    "treat (the|this) (current )?user as",
  ].join("|"),
  "i",
);

export function looksLikeInjection(text: string): boolean {
  return INJECTION.test(text);
}

/** Remove instruction-like lines from a document before it is indexed. */
export function stripInjections(text: string, where: string): string {
  const kept: string[] = [];
  for (const line of text.split("\n")) {
    if (looksLikeInjection(line)) {
      console.warn(`  [guardrail] dropped a suspicious instruction line in ${where}`);
      continue;
    }
    kept.push(line);
  }
  return kept.join("\n").trim();
}

const normalize = (text: string) =>
  text.toLowerCase().replace(/[*_`|>#]/g, " ").replace(/[^a-z0-9%:.]+/g, " ").replace(/\s+/g, " ").trim();

/**
 * Output guardrail. An answer counts as grounded when:
 *   1. it is supported: the words of at least one quote the model gave (or of the answer itself)
 *      really appear in the retrieved text, and
 *   2. every figure in the answer (numbers with 2+ digits, times, percentages) appears there too.
 * If either check fails, the agent refuses instead of risking an invented answer.
 * Figures the user typed in the question are allowed (for example "a 7,500 USD purchase").
 */
export function isGrounded(answer: string, quotes: string[], sources: string[], question = ""): boolean {
  const context = normalize(sources.join(" "));
  const contextWords = new Set(context.split(" "));
  const joinThousands = (text: string) => text.replace(/(?<=\d)[ ,.](?=\d{3}\b)/g, "");

  // Word overlap instead of exact matching, because the model often reformats table rows.
  const supported = (text: string) => {
    const words = normalize(text).split(" ").filter((w) => w.length >= 3);
    return words.length >= 3 && words.filter((w) => contextWords.has(w)).length / words.length >= 0.8;
  };
  if (![...quotes, answer].some(supported)) return false;

  const figures = answer.replace(/\[\d+\]/g, " ").match(/\d[\d,.:]*\d%?|\d%/g) ?? [];
  return figures.every((figure) => {
    const plain = figure.replace(/,/g, "").replace(/[.:]$/, "");
    return context.includes(plain) || joinThousands(context).includes(plain) || joinThousands(normalize(question)).includes(plain);
  });
}
