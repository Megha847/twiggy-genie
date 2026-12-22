import { createGoogleGenerativeAI } from "@ai-sdk/google";
import { createGroq } from "@ai-sdk/groq";
import { getLlmConfig } from "./constants";
import { AppError } from "./errors";

export function getLanguageModel() {
  const { provider, model } = getLlmConfig();

  if (provider === "groq") {
    const apiKey = process.env.GROQ_API_KEY?.trim();
    if (!apiKey) {
      throw new AppError(
        "LLM_NOT_CONFIGURED",
        "GROQ_API_KEY is not set.",
        "Add GROQ_API_KEY to your environment variables or switch LLM_PROVIDER to gemini.",
        500
      );
    }
    const groq = createGroq({ apiKey });
    return { provider, modelName: model, model: groq(model) };
  }

  const apiKey = process.env.GOOGLE_GENERATIVE_AI_API_KEY?.trim();
  if (!apiKey) {
    throw new AppError(
      "LLM_NOT_CONFIGURED",
      "GOOGLE_GENERATIVE_AI_API_KEY is not set.",
      "Add GOOGLE_GENERATIVE_AI_API_KEY to your environment variables.",
      500
    );
  }
  const google = createGoogleGenerativeAI({ apiKey });
  return { provider, modelName: model, model: google(model) };
}

export function isRateLimitOrQuotaError(err: unknown): boolean {
  if (!err) return false;
  const anyErr = err as { status?: number; statusCode?: number; message?: string; cause?: unknown };
  const status = anyErr.status ?? anyErr.statusCode;
  if (status === 429 || status === 503) return true;
  const msg = String(anyErr.message ?? err).toLowerCase();
  return (
    msg.includes("429") ||
    msg.includes("rate limit") ||
    msg.includes("too many requests") ||
    msg.includes("quota") ||
    msg.includes("resource_exhausted") ||
    msg.includes("resource exhausted") ||
    msg.includes("overloaded")
  );
}

export function friendlyLlmErrorMessage(err: unknown): string {
  const msg = String((err as { message?: string })?.message ?? err).toLowerCase();
  if (isRateLimitOrQuotaError(err)) {
    if (msg.includes("quota") || msg.includes("resource_exhausted") || msg.includes("resource exhausted")) {
      return "Our AI model quota is temporarily exhausted. Please wait a minute and try again — your cart and saved limits are still safe!";
    }
    return "The AI service is rate-limiting requests right now. Please try again in a few seconds — your cart is still safe!";
  }
  if (err instanceof AppError) {
    return err.message;
  }
  return "Genie hit a temporary glitch while thinking. Please try again in a moment.";
}

export async function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
