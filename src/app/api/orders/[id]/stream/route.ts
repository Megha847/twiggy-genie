import { requireUser } from "@/lib/auth";
import { errorResponse } from "@/lib/errors";
import { getTimeScale } from "@/lib/order-lifecycle";
import { trackOrder } from "@/services/commerce";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 30;

const STREAM_WINDOW_MS = 22_000; // Stay comfortably under Vercel's function timeout; client reconnects cleanly.
const TERMINAL_STATUSES = new Set(["DELIVERED", "CANCELLED"]);

function sseChunk(event: string, data: unknown, retryMs?: number): Uint8Array {
  const lines: string[] = [];
  if (retryMs != null) {
    lines.push(`retry: ${retryMs}`);
  }
  lines.push(`event: ${event}`);
  lines.push(`data: ${JSON.stringify(data)}`);
  return new TextEncoder().encode(lines.join("\n") + "\n\n");
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> }
) {
  let user;
  try {
    user = await requireUser(request);
  } catch (err) {
    return errorResponse(err);
  }

  const { id } = await context.params;
  let initialOrder;
  try {
    // Scope-check and validate order exists BEFORE opening SSE stream (cross-user returns 404).
    initialOrder = await trackOrder(user, id);
  } catch (err) {
    return errorResponse(err);
  }

  const timeScale = getTimeScale();
  const pollIntervalMs = timeScale > 1 ? 750 : 2000;
  const url = new URL(request.url);
  const once = url.searchParams.get("once") === "true";

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const send = (event: string, data: unknown, retryMs?: number) => {
        try {
          controller.enqueue(sseChunk(event, data, retryMs));
        } catch {
          // stream already closed
        }
      };

      const startedAt = Date.now();
      let lastStatus = initialOrder.status;

      send(
        "status",
        {
          id: initialOrder.id,
          restaurantName: initialOrder.restaurantName,
          status: initialOrder.status,
          canCancel: initialOrder.canCancel,
          etaMinutes: initialOrder.etaMinutes,
          totalAmount: initialOrder.totalAmount,
          timeline: initialOrder.timeline,
          timeScale,
          ts: new Date().toISOString(),
        },
        1500
      );

      if (TERMINAL_STATUSES.has(initialOrder.status) || once) {
        send("end", {
          id: initialOrder.id,
          status: initialOrder.status,
          done: TERMINAL_STATUSES.has(initialOrder.status),
        });
        controller.close();
        return;
      }

      while (!request.signal.aborted) {
        if (Date.now() - startedAt >= STREAM_WINDOW_MS) {
          // Ask the client to reconnect cleanly on serverless hosts.
          send("reconnect", { id: initialOrder.id, lastStatus, reason: "window_complete" }, 1000);
          controller.close();
          return;
        }

        await sleep(pollIntervalMs, request.signal);
        if (request.signal.aborted) break;

        try {
          const latest = await trackOrder(user, id);
          if (latest.status !== lastStatus) {
            lastStatus = latest.status;
            send("status", {
              id: latest.id,
              restaurantName: latest.restaurantName,
              status: latest.status,
              canCancel: latest.canCancel,
              etaMinutes: latest.etaMinutes,
              totalAmount: latest.totalAmount,
              timeline: latest.timeline,
              timeScale,
              ts: new Date().toISOString(),
            });
          } else {
            // Keep-alive comment frame so proxies don't buffer/drop the connection.
            controller.enqueue(new TextEncoder().encode(": ping\n\n"));
          }

          if (TERMINAL_STATUSES.has(latest.status)) {
            send("end", { id: latest.id, status: latest.status, done: true });
            controller.close();
            return;
          }
        } catch {
          send("reconnect", { id: initialOrder.id, lastStatus, reason: "poll_error" }, 2000);
          controller.close();
          return;
        }
      }

      try {
        controller.close();
      } catch {
        // already closed
      }
    },
  });

  return new Response(stream, {
    status: 200,
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
}
