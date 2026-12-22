import { invoke } from "@tauri-apps/api/core";
import { settings } from "./settings";

/**
 * One door to a language model. Every call asks for JSON that matches a schema, so the
 * callers never parse free text. Two providers today:
 * - "claude": the Claude Code CLI on this computer (Rust command `ai_claude`), no tools, no session;
 * - "local": any OpenAI-compatible server (llama-server, Ollama, LM Studio) at `settings.ai.localUrl`.
 */

export type Tier = "fast" | "strong";

export type AiTask = {
  system: string;
  prompt: string;
  schema: Record<string, unknown>;
  /** "fast" runs on every save; "strong" is for maps and reviews, where being right matters. */
  tier: Tier;
};

export class AiOffError extends Error {
  constructor() {
    super("AI is off. Turn it on in Settings, Learning.");
  }
}

/** Whether an AI may read notes: the learning features are on and have a provider. */
export const aiEnabled = () => settings.learning && settings.ai.provider !== "off";

export async function askJson<T>(task: AiTask): Promise<T> {
  const ai = settings.ai;
  if (!aiEnabled()) throw new AiOffError();
  if (ai.provider === "claude") {
    return invoke<T>("ai_claude", {
      req: {
        system: task.system,
        prompt: task.prompt,
        schema: JSON.stringify(task.schema),
        model: task.tier === "fast" ? ai.claudeFast : ai.claudeStrong,
        cli: ai.claudeCli || null,
      },
    });
  }
  return askLocal<T>(task);
}

const LOCAL_TIMEOUT_MS = 180_000;

async function askLocal<T>(task: AiTask): Promise<T> {
  const ai = settings.ai;
  const url = `${ai.localUrl.replace(/\/+$/, "")}/chat/completions`;
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    signal: AbortSignal.timeout(LOCAL_TIMEOUT_MS),
    body: JSON.stringify({
      model: ai.localModel || "local",
      temperature: 0.2,
      messages: [
        { role: "system", content: `${task.system}\nReply with JSON only.` },
        { role: "user", content: task.prompt },
      ],
      response_format: { type: "json_schema", json_schema: { name: "answer", strict: true, schema: task.schema } },
    }),
  }).catch((e) => {
    throw new Error(`Could not reach the local model at ${ai.localUrl}: ${String(e)}`);
  });
  if (!res.ok) throw new Error(`The local model answered ${res.status}: ${(await res.text()).slice(0, 200)}`);
  const data = (await res.json()) as { choices?: { message?: { content?: string } }[] };
  const text = data.choices?.[0]?.message?.content ?? "";
  // Some small models wrap the JSON in a code fence even when asked not to.
  const json = text.replace(/^\s*```(?:json)?\s*|\s*```\s*$/g, "");
  try {
    return JSON.parse(json) as T;
  } catch {
    throw new Error(`The local model did not answer in JSON: ${text.slice(0, 200)}`);
  }
}

/** A tiny round trip, for the "Test" button in Settings. */
export async function testAi(): Promise<string> {
  const started = performance.now();
  try {
    const r = await askJson<{ ok: boolean }>({
      system: "You are a health check.",
      prompt: 'Answer {"ok": true}.',
      schema: { type: "object", properties: { ok: { type: "boolean" } }, required: ["ok"], additionalProperties: false },
      tier: "fast",
    });
    const secs = ((performance.now() - started) / 1000).toFixed(1);
    return r.ok ? `Working, answered in ${secs}s.` : `Answered in ${secs}s, but not as expected.`;
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }
}
