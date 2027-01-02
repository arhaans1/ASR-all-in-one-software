import { aiCredentials, type UserTx } from "@asr/db";
import { and, asc, eq, sql } from "drizzle-orm";
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { z } from "zod";
import { AI_PROVIDER_KEYS, AI_PROVIDERS, type AiProvider } from "./ai-providers";
import { isPermissionDenied, UserFacingError } from "./errors";

// ── Encrypting keys at rest ─────────────────────────────────────────────────────────

function encryptionKey(): Buffer {
  const raw = process.env.APP_ENCRYPTION_KEY;
  const key = raw ? Buffer.from(raw, "base64") : null;
  if (!key || key.length !== 32) {
    throw new Error("APP_ENCRYPTION_KEY must be 32 random bytes, base64-encoded (openssl rand -base64 32).");
  }
  return key;
}

/** AES-256-GCM. Output: "v1.<iv>.<tag>.<ciphertext>" (base64url). */
export function encryptSecret(plain: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", encryptionKey(), iv);
  const ct = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  return ["v1", iv.toString("base64url"), cipher.getAuthTag().toString("base64url"), ct.toString("base64url")].join(".");
}

export function decryptSecret(sealed: string): string {
  const [v, iv, tag, ct] = sealed.split(".");
  if (v !== "v1" || !iv || !tag || !ct) throw new Error("Unrecognised secret format");
  const decipher = createDecipheriv("aes-256-gcm", encryptionKey(), Buffer.from(iv, "base64url"));
  decipher.setAuthTag(Buffer.from(tag, "base64url"));
  return Buffer.concat([decipher.update(Buffer.from(ct, "base64url")), decipher.final()]).toString("utf8");
}

// ── Stored credentials ──────────────────────────────────────────────────────────────

export const aiCredentialInput = z.object({
  provider: z.enum(AI_PROVIDER_KEYS as [AiProvider, ...AiProvider[]]),
  model: z.string().trim().min(2).max(100).regex(/^[\w.:/-]+$/, "Model names use letters, numbers, dots and dashes"),
  apiKey: z.string().trim().min(20, "That doesn't look like an API key").max(400),
});

export async function listAiCredentials(tx: UserTx, subAccountId: string) {
  return tx
    .select({
      id: aiCredentials.id,
      provider: aiCredentials.provider,
      model: aiCredentials.model,
      keyHint: aiCredentials.keyHint,
      updatedAt: aiCredentials.updatedAt,
    })
    .from(aiCredentials)
    .where(eq(aiCredentials.subAccountId, subAccountId))
    .orderBy(asc(aiCredentials.provider));
}

/** Add or replace this client account's key for a provider (managers only, enforced by RLS). */
export async function saveAiCredential(
  tx: UserTx,
  scope: { agencyId: string; subAccountId: string; userId: string },
  input: z.input<typeof aiCredentialInput>,
) {
  const data = aiCredentialInput.parse(input);
  const values = {
    model: data.model,
    encryptedKey: encryptSecret(data.apiKey),
    keyHint: data.apiKey.slice(-4),
  };
  try {
    await tx
      .insert(aiCredentials)
      .values({ agencyId: scope.agencyId, subAccountId: scope.subAccountId, provider: data.provider, createdBy: scope.userId, ...values })
      .onConflictDoUpdate({ target: [aiCredentials.subAccountId, aiCredentials.provider], set: values });
  } catch (error) {
    if (isPermissionDenied(error)) throw new UserFacingError("Only admins can manage AI keys.");
    throw error;
  }
}

/** Changes the model of a saved key, keeping the key (it then counts as the most recently saved). */
export async function setAiModel(tx: UserTx, subAccountId: string, provider: string, model: string) {
  const m = aiCredentialInput.shape.model.parse(model);
  try {
    const rows = await tx
      .update(aiCredentials)
      .set({ model: m })
      .where(and(eq(aiCredentials.subAccountId, subAccountId), eq(aiCredentials.provider, provider)))
      .returning({ id: aiCredentials.id });
    if (!rows.length) throw new UserFacingError("Paste the API key first.");
  } catch (error) {
    if (isPermissionDenied(error)) throw new UserFacingError("Only admins can manage AI keys.");
    throw error;
  }
}

export async function deleteAiCredential(tx: UserTx, subAccountId: string, provider: string) {
  await tx.delete(aiCredentials).where(and(eq(aiCredentials.subAccountId, subAccountId), eq(aiCredentials.provider, provider)));
}

export type AiCredential = { provider: AiProvider; model: string; apiKey: string };

/**
 * The decrypted key to use: the account's own (Settings → AI; the named provider's, else the most recently saved), else
 * its agency's. An agency key saved without a model uses the provider's default.
 */
export async function getAiCredential(tx: UserTx, subAccountId: string, provider?: AiProvider): Promise<AiCredential | null> {
  const rows = await tx.execute<{ provider: AiProvider; model: string | null; encrypted_key: string }>(
    sql`select * from app.get_ai_credential(${subAccountId}, ${provider ?? null})`,
  );
  const r = rows[0];
  if (!r) return null;
  return { provider: r.provider, model: modelOrDefault(r.provider, r.model), apiKey: decryptSecret(r.encrypted_key) };
}

/** A saved model, or the provider's default when none was chosen (agency keys). */
export function modelOrDefault(provider: AiProvider, model: string | null | undefined): string {
  return model?.trim() || AI_PROVIDERS[provider]?.defaultModel || "";
}

// ── Calling a model ─────────────────────────────────────────────────────────────────

export type AiResult<T> = { data: T; inputTokens: number; outputTokens: number };

/** One structured-output request. Implemented per provider; tests pass a fake. */
export type AiClient = {
  provider: AiProvider;
  model: string;
  /** `quick`: answer with as little thinking as the model allows (forms' AI answer check has seconds). */
  generate<T>(request: { system: string; prompt: string; schema: z.ZodType<T>; name: string; quick?: boolean }): Promise<AiResult<T>>;
};

/** Claude models with server-side refusal fallback ("default" routing). */
export const CLAUDE_WITH_FALLBACK = new Set(["claude-opus-5-5", "claude-opus-5", "claude-sonnet-5-5", "claude-fable-5-2", "claude-fable-5-1"]);

function providerName(p: AiProvider) {
  return AI_PROVIDERS[p].label;
}

export function rethrowProviderError(provider: AiProvider, error: unknown): never {
  const status = (error as { status?: number }).status;
  const name = providerName(provider);
  if (status === 401 || status === 403) throw new UserFacingError(`${name} rejected the API key. Check it in Settings → AI.`);
  if (status === 404) throw new UserFacingError(`${name} doesn't recognise that model. Pick another in Settings → AI.`);
  if (status === 429) throw new UserFacingError(`${name} says you've hit a rate or credit limit on your key. Try again shortly or check your billing there.`);
  if (status === 400) throw new UserFacingError(`${name} couldn't handle that request: ${(error as Error).message.slice(0, 200)}`);
  if (status && status >= 500) throw new UserFacingError(`${name} is having trouble right now. Try again in a minute.`);
  throw error;
}

export function createAiClient(credential: AiCredential): AiClient {
  const { provider, model, apiKey } = credential;
  // The provider SDKs are large: they load on first use, not with every page (faster cold starts).
  if (provider === "anthropic") {
    return {
      provider,
      model,
      async generate({ system, prompt, schema, quick }) {
        try {
          const [{ default: Anthropic }, { betaZodOutputFormat }] = await Promise.all([import("@anthropic-ai/sdk"), import("@anthropic-ai/sdk/helpers/beta/zod")]);
          const client = new Anthropic({ apiKey, timeout: 240_000, maxRetries: 1 });
          const fallback = CLAUDE_WITH_FALLBACK.has(model);
          const response = await client.beta.messages.parse({
            model,
            max_tokens: 16000,
            ...(fallback ? { betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" as const } : {}),
            output_config: { effort: quick ? "low" : "medium", format: betaZodOutputFormat(schema) },
            system,
            messages: [{ role: "user", content: prompt }],
          });
          if (response.stop_reason === "refusal") throw new UserFacingError("Claude declined this request. Try rephrasing it.");
          if (response.stop_reason === "max_tokens") throw new UserFacingError("The page was too long for one go. Ask for fewer sections.");
          if (!response.parsed_output) throw new UserFacingError("Claude's answer didn't match the page format. Try again.");
          return {
            data: response.parsed_output as z.infer<typeof schema>,
            inputTokens: response.usage.input_tokens,
            outputTokens: response.usage.output_tokens,
          };
        } catch (error) {
          if (error instanceof UserFacingError) throw error;
          rethrowProviderError(provider, error);
        }
      },
    };
  }

  return {
    provider,
    model,
    async generate({ system, prompt, schema, name, quick }) {
      try {
        const [{ default: OpenAI }, { zodResponseFormat }] = await Promise.all([import("openai"), import("openai/helpers/zod")]);
        const client = new OpenAI({
          apiKey,
          timeout: 240_000,
          maxRetries: 1,
          ...(provider === "xai" ? { baseURL: "https://api.x.ai/v1" } : {}),
          // OpenRouter speaks the OpenAI API; usage is billed to the client's OpenRouter credits.
          ...(provider === "openrouter" ? { baseURL: "https://openrouter.ai/api/v1", defaultHeaders: { "X-Title": "ASR All-in-One" } } : {}),
        });
        const completion = await client.chat.completions.parse({
          model,
          messages: [
            { role: "system", content: system },
            { role: "user", content: prompt },
          ],
          response_format: zodResponseFormat(schema, name),
          ...(quick && provider === "openai" ? { reasoning_effort: "minimal" as const } : {}),
        });
        const message = completion.choices[0]?.message;
        if (message?.refusal) throw new UserFacingError(`${providerName(provider)} declined this request. Try rephrasing it.`);
        if (!message?.parsed) throw new UserFacingError(`${providerName(provider)}'s answer didn't match the page format. Try again.`);
        return {
          data: message.parsed as z.infer<typeof schema>,
          inputTokens: completion.usage?.prompt_tokens ?? 0,
          outputTokens: completion.usage?.completion_tokens ?? 0,
        };
      } catch (error) {
        if (error instanceof UserFacingError) throw error;
        rethrowProviderError(provider, error);
      }
    },
  };
}

// ── OpenRouter one-click connect (OAuth PKCE; free, no app registration) ──────────────────

/** Where to send the person to approve: OpenRouter then returns to callbackUrl with ?code=. */
export function openRouterAuthUrl(callbackUrl: string, codeChallenge: string) {
  return `https://openrouter.ai/auth?${new URLSearchParams({ callback_url: callbackUrl, code_challenge: codeChallenge, code_challenge_method: "S256" })}`;
}

/** Exchanges the code for a key the person controls (their own OpenRouter credits pay for usage). */
export async function exchangeOpenRouterCode(code: string, codeVerifier: string, f: typeof fetch = fetch): Promise<string> {
  let res: Response;
  try {
    res = await f("https://openrouter.ai/api/v1/auth/keys", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code, code_verifier: codeVerifier, code_challenge_method: "S256" }),
      signal: AbortSignal.timeout(20_000),
    });
  } catch {
    throw new UserFacingError("Couldn't reach OpenRouter. Try again in a minute.");
  }
  const json = (await res.json().catch(() => ({}))) as { key?: string; error?: { message?: string } | string };
  if (!res.ok || !json.key) throw new UserFacingError(`OpenRouter didn't give a key: ${typeof json.error === "string" ? json.error : (json.error?.message ?? res.status)}`);
  return json.key;
}
