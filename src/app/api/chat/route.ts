import { stepCountIs, streamText } from "ai";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { getDb, sessionConstraints } from "@/db";
import { requireUser } from "@/lib/auth";
import { classifyConfirmationReply } from "@/lib/confirmation";
import { AppError, errorResponse } from "@/lib/errors";
import {
  dismissPreview,
  executeUserConfirmation,
  getLatestActivePreview,
} from "@/lib/genie-confirm";
import {
  buildGenieToolsFromMcp,
  connectGenieMcp,
  resolveMcpBaseUrl,
  type McpToolTraceEvent,
} from "@/lib/genie-mcp";
import { buildGenieSystemPrompt } from "@/lib/genie-prompt";
import {
  extractConstraintsFromMessage,
  getClarifyingQuestionIfNeeded,
  isHinglishMessage,
} from "@/lib/intent-constraints";
import {
  friendlyLlmErrorMessage,
  getLanguageModel,
  isRateLimitOrQuotaError,
  sleep,
} from "@/lib/llm";
import {
  cancelOrder,
  getSessionConstraints,
  getYourUsual,
  listOrders,
  tightenSessionConstraints,
  viewCart,
} from "@/services/commerce";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 60;

const MAX_TOOL_STEPS = 8;

const ChatMessageSchema = z.object({
  role: z.enum(["user", "assistant"]),
  content: z.string().max(4000),
});

const ChatRequestSchema = z.object({
  messages: z.array(ChatMessageSchema).min(1).max(60),
  resetConstraints: z.boolean().optional(),
  coupon: z.literal("TWIGGY10").optional(),
});

function formatStreamEvent(event: Record<string, unknown>): Uint8Array {
  return new TextEncoder().encode(JSON.stringify(event) + "\n");
}

export async function POST(request: Request) {
  let user;
  try {
    user = await requireUser(request);
  } catch (err) {
    return errorResponse(err);
  }

  let parsed;
  try {
    const body = await request.json();
    parsed = ChatRequestSchema.parse(body);
  } catch (err) {
    return errorResponse(err);
  }

  if (parsed.resetConstraints) {
    const db = getDb();
    await db
      .delete(sessionConstraints)
      .where(eq(sessionConstraints.userId, user.id));
  }

  const lastMessage = parsed.messages[parsed.messages.length - 1];
  if (!lastMessage || lastMessage.role !== "user") {
    return errorResponse(
      new AppError(
        "INVALID_MESSAGE",
        "Last message must be from the user.",
        "Send a user message and retry.",
        400
      )
    );
  }

  const userText = lastMessage.content.trim();
  const baseUrl = resolveMcpBaseUrl(request);

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const send = (payload: Record<string, unknown>) => {
        try {
          controller.enqueue(formatStreamEvent(payload));
        } catch {
          // client disconnected
        }
      };

      const mcp = await connectGenieMcp(user, baseUrl).catch((err) => {
        send({
          type: "error",
          message: "Genie is unavailable right now. Please try again shortly.",
        });
        return null;
      });

      if (!mcp) {
        send({ type: "done" });
        controller.close();
        return;
      }

      try {
        // 1. Check if the user is replying to an active order preview.
        const activePreview = await getLatestActivePreview(user);
        const cancelRequest = /^(?:please\s+)?cancel(?:\s+(?:(?:my|the|that)\s+)?(?:order|it))?(?:\s+ORD-[a-f0-9]+)?[\s.!]*$/i.test(userText);
        const requestedOrderId = userText.match(/\bORD-[a-f0-9]+\b/i)?.[0].toUpperCase();
        if (cancelRequest && (!activePreview || requestedOrderId || /cancel\s+(my|the|that)\s+order/i.test(userText))) {
          const recent = await listOrders(user, { limit: 50 });
          const active = recent.filter(o => !["DELIVERED", "CANCELLED"].includes(o.status));
          if (requestedOrderId || active.length > 0 || !activePreview) {
            let message: string;
            if (!requestedOrderId && active.length > 1) {
              message = `Which order should I cancel? ${active.map(o => `${o.restaurantName} (${o.id})`).join(", ")}.`;
            } else if (!requestedOrderId && active.length === 0) {
              message = "You have no active orders to cancel.";
            } else {
              try {
                const order = await cancelOrder(user, requestedOrderId ?? active[0]!.id);
                message = `Your order from ${order.restaurantName} has been cancelled.`;
              } catch {
                message = "I couldn’t cancel that order. Orders can only be cancelled before preparation starts. Please check its current status.";
              }
            }
            const [cart, preview, orders] = await Promise.all([
              viewCart(user), getLatestActivePreview(user), listOrders(user, { limit: 10 }),
            ]);
            send({ type: "text-delta", text: message });
            send({ type: "state", cart, preview, orders });
            send({ type: "done" });
            return;
          }
        }
        const replyKind = activePreview
          ? classifyConfirmationReply(userText)
          : "edit_or_other";

        if (activePreview && replyKind === "confirm") {
          const outcome = await executeUserConfirmation(user, mcp, {
            previewId: activePreview.previewId,
          });
          if ("trace" in outcome && outcome.trace) {
            send({ type: "tool", trace: outcome.trace });
          }
          send({ type: "text-delta", text: outcome.message });
          const [cart, preview, orders] = await Promise.all([
            viewCart(user),
            getLatestActivePreview(user),
            listOrders(user, { limit: 10 }),
          ]);
          send({ type: "state", cart, preview, orders });
          send({ type: "done" });
          return;
        }

        if (activePreview && replyKind === "cancel") {
          await dismissPreview(user, activePreview.previewId);
          send({
            type: "text-delta",
            text: "Okay, I cancelled that order preview. Your items are still in your cart — tell me if you'd like to change or remove anything.",
          });
          const [cart, orders] = await Promise.all([
            viewCart(user),
            listOrders(user, { limit: 10 }),
          ]);
          send({ type: "state", cart, preview: null, orders });
          send({ type: "done" });
          return;
        }

        // 2. Ask ONE clarifying question for genuinely ambiguous requests (never add to cart blindly).
        const currentCart = await viewCart(user);
        const clarifyingQuestion = getClarifyingQuestionIfNeeded(
          userText,
          currentCart.itemCount
        );
        if (clarifyingQuestion) {
          send({ type: "text-delta", text: clarifyingQuestion });
          const [preview, orders] = await Promise.all([
            getLatestActivePreview(user),
            listOrders(user, { limit: 10 }),
          ]);
          send({ type: "state", cart: currentCart, preview, orders });
          send({ type: "done" });
          return;
        }

        // 3. Persist any tightening constraints stated in the user's message BEFORE calling LLM.
        const extracted = extractConstraintsFromMessage(userText);
        const hasConstraints =
          extracted.diet !== undefined ||
          extracted.excludeAllergens.length > 0 ||
          extracted.maxTotal !== undefined ||
          extracted.maxEtaMinutes !== undefined ||
          extracted.maxSpice !== undefined;

        if (hasConstraints) {
          try {
            await tightenSessionConstraints(user, extracted);
          } catch (err) {
            if (err instanceof AppError && err.code === "CANNOT_LOOSEN_CONSTRAINT") {
              send({ type: "text-delta", text: `${err.message} ${err.nextStep}\n\n` });
            }
          }
        }

        const effectiveConstraints = await getSessionConstraints(user);
        const [recentOrders, usual] = await Promise.all([
          listOrders(user, { limit: 3 }),
          getYourUsual(user),
        ]);
        const latestOrderId = recentOrders[0]?.id ?? null;
        const usualSummary = usual
          ? `${usual.items.map((i) => `${i.quantity}x ${i.dishName} (${i.dishId})`).join(", ")} from ${usual.restaurantName} (${usual.restaurantId}) — ₹${usual.totalAmount}, ordered ${usual.orderCount}x, allSafe=${usual.allSafe}`
          : null;

        // 3. Build AI SDK tools from real `/mcp` endpoint (EXCLUDING place_order).
        const toolSet = await buildGenieToolsFromMcp(
          mcp,
          user,
          (trace: McpToolTraceEvent) => {
            send({ type: "tool", trace });
          },
          () => {
            // preview created; refreshed in final state event
          },
          () => {
            // order cancelled; refreshed in final state event
          },
          parsed.coupon
        );

        const { model } = getLanguageModel();
        const system = buildGenieSystemPrompt(user, effectiveConstraints, {
          latestOrderId,
          usualSummary,
          replyLanguage: isHinglishMessage(userText) ? "Hinglish" : "English",
        });

        // 4. Stream with retry + exponential backoff on 429 / rate limit errors.
        const maxAttempts = 3;
        let streamedAnyText = false;

        for (let attempt = 1; attempt <= maxAttempts; attempt++) {
          try {
            const result = streamText({
              model,
              system,
              messages: parsed.messages.map((m) => ({
                role: m.role,
                content: m.content,
              })),
              tools: toolSet,
              stopWhen: stepCountIs(MAX_TOOL_STEPS),
              temperature: 0.2,
            });

            for await (const part of result.fullStream) {
              if (part.type === "text-delta") {
                const delta =
                  "text" in part && typeof part.text === "string"
                    ? part.text
                    : "textDelta" in part && typeof part.textDelta === "string"
                      ? part.textDelta
                      : "";
                if (delta) {
                  streamedAnyText = true;
                  send({ type: "text-delta", text: delta });
                }
              } else if (part.type === "error") {
                throw part.error;
              }
            }
            try {
              const usage = await result.totalUsage;
              if (usage && typeof usage === "object") {
                const u = usage as {
                  inputTokens?: number;
                  outputTokens?: number;
                  totalTokens?: number;
                };
                const inTok = Number(u.inputTokens ?? 0);
                const outTok = Number(u.outputTokens ?? 0);
                const totTok = Number(u.totalTokens ?? inTok + outTok);
                send({
                  type: "usage",
                  inputTokens: inTok,
                  outputTokens: outTok,
                  totalTokens: totTok,
                });
              }
            } catch {
              // ignore unavailable usage metadata
            }
            break;
          } catch (err) {
            if (
              isRateLimitOrQuotaError(err) &&
              attempt < maxAttempts &&
              !streamedAnyText
            ) {
              const delayMs = 700 * 2 ** (attempt - 1);
              send({
                type: "status",
                text: `Rate limited — retrying in ${(delayMs / 1000).toFixed(1)}s...`,
              });
              await sleep(delayMs);
              continue;
            }
            throw err;
          }
        }

        // 6. Refresh live cart, active preview, and orders after the turn finishes.
        const [cart, preview, orders] = await Promise.all([
          viewCart(user),
          getLatestActivePreview(user),
          listOrders(user, { limit: 10 }),
        ]);

        // Safety fallback if the model hit MAX_TOOL_STEPS without emitting reply text.
        if (!streamedAnyText) {
          const fallbackText = preview
            ? "I've updated your cart and prepared a preview above. Would you like to confirm this order?"
            : "I couldn't find an exact match within your limits right now — tell me a dish or cuisine to try instead.";
          send({ type: "text-delta", text: fallbackText });
        }

        send({ type: "state", cart, preview, orders });
      } catch (err) {
        send({
          type: "error",
          message: friendlyLlmErrorMessage(err),
        });
      } finally {
        await mcp.close();
        send({ type: "done" });
        controller.close();
      }
    },
  });

  return new Response(stream, {
    status: 200,
    headers: {
      "Content-Type": "application/x-ndjson; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
    },
  });
}
