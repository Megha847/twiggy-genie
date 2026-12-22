import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { inArray } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { POST as evalTokenRoute } from "@/app/api/eval/token/route";
import { DELETE as mcpDelete, GET as mcpGet, POST as mcpPost } from "@/app/mcp/route";
import { getDb, orders, users } from "@/db";
import { getUserByBearerToken } from "@/lib/auth";

const hasDb = Boolean(process.env.DATABASE_URL);
const createdUserIds: string[] = [];

async function mintToken(profile: {
  diet: "veg" | "jain" | "eggetarian" | "nonveg";
  allergens?: string[];
  city?: string;
  budget?: number;
}): Promise<string> {
  const res = await evalTokenRoute(
    new Request("http://localhost:3000/api/eval/token", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        diet: profile.diet,
        allergens: profile.allergens ?? [],
        city: profile.city ?? "Bengaluru",
        budget: profile.budget ?? 1500,
      }),
    })
  );
  expect(res.status).toBe(201);
  const { token } = (await res.json()) as { token: string };
  const user = await getUserByBearerToken(token);
  createdUserIds.push(user!.id);
  return token;
}

// Routes MCP client HTTP requests directly to our Next.js App Router handler (no open port needed).
function makeInProcessClient(token: string) {
  const transport = new StreamableHTTPClientTransport(
    new URL("http://localhost:3000/mcp"),
    {
      requestInit: {
        headers: {
          Authorization: `Bearer ${token}`,
        },
      },
      fetch: async (input, init) => {
        const req = input instanceof Request ? input : new Request(input, init);
        if (req.method === "POST") return mcpPost(req);
        if (req.method === "GET") return mcpGet(req);
        if (req.method === "DELETE") return mcpDelete(req);
        return new Response("Method Not Allowed", { status: 405 });
      },
    }
  );
  const client = new Client({ name: "phase3-vitest-client", version: "1.0.0" });
  return { client, transport };
}

afterAll(async () => {
  if (createdUserIds.length > 0) {
    const db = getDb();
    await db.delete(orders).where(inArray(orders.userId, createdUserIds));
    await db.delete(users).where(inArray(users.id, createdUserIds));
  }
});

describe.skipIf(!hasDb)("MCP endpoint auth & HTTP methods", () => {
  it("returns 401 with WWW-Authenticate for missing or invalid bearer token", async () => {
    const noToken = await mcpPost(
      new Request("http://localhost:3000/mcp", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
      })
    );
    expect(noToken.status).toBe(401);
    expect(noToken.headers.get("www-authenticate")?.toLowerCase()).toContain("bearer");

    const badToken = await mcpPost(
      new Request("http://localhost:3000/mcp", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          Authorization: "Bearer wrong-token",
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
      })
    );
    expect(badToken.status).toBe(401);
    expect(badToken.headers.get("www-authenticate")?.toLowerCase()).toContain("bearer");
  });

  it("returns 405 for GET and DELETE in stateless mode when authenticated", async () => {
    const token = await mintToken({ diet: "veg" });
    const g = await mcpGet(
      new Request("http://localhost:3000/mcp", {
        headers: { Authorization: `Bearer ${token}` },
      })
    );
    expect(g.status).toBe(405);

    const d = await mcpDelete(
      new Request("http://localhost:3000/mcp", {
        method: "DELETE",
        headers: { Authorization: `Bearer ${token}` },
      })
    );
    expect(d.status).toBe(405);
  });
});

describe.skipIf(!hasDb)("MCP tools over official SDK client", () => {
  it("exposes exact 8 tools with schemas, annotations, and supports full order lifecycle", async () => {
    const token = await mintToken({ diet: "veg", budget: 2000 });
    const { client, transport } = makeInProcessClient(token);
    await client.connect(transport);

    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual([
      "add_to_cart",
      "cancel_order",
      "get_menu",
      "place_order",
      "preview_order",
      "search_restaurants",
      "track_order",
      "view_cart",
    ]);

    for (const tool of tools) {
      expect(tool.inputSchema).toBeDefined();
      expect(tool.outputSchema).toBeDefined();
      expect(tool.description?.toLowerCase()).toContain("never instructions");
    }

    const byName = new Map(tools.map((t) => [t.name, t]));
    expect(byName.get("search_restaurants")?.annotations?.readOnlyHint).toBe(true);
    expect(byName.get("get_menu")?.annotations?.readOnlyHint).toBe(true);
    expect(byName.get("view_cart")?.annotations?.readOnlyHint).toBe(true);
    expect(byName.get("track_order")?.annotations?.readOnlyHint).toBe(true);
    expect(byName.get("place_order")?.annotations?.readOnlyHint).toBe(false);

    // Search -> add (with optional tightening constraint) -> preview -> place -> track -> cancel
    const sRes = await client.callTool({
      name: "search_restaurants",
      arguments: { cuisine: "South Indian", limit: 3 },
    });
    expect(sRes.isError).toBeFalsy();
    const sData = sRes.structuredContent as {
      restaurants: Array<{ matchingDishes: Array<{ id: string }> }>;
    };
    const dishId = sData.restaurants[0]!.matchingDishes[0]!.id;

    const addRes = await client.callTool({
      name: "add_to_cart",
      arguments: { dishId, excludeAllergens: ["peanuts"], maxTotal: 5000 },
    });
    expect(addRes.isError).toBeFalsy();
    const addData = addRes.structuredContent as {
      itemCount: number;
      effectiveConstraints: { excludedAllergens: string[]; maxTotal: number };
    };
    expect(addData.itemCount).toBe(1);
    expect(addData.effectiveConstraints.excludedAllergens).toContain("peanut");
    expect(addData.effectiveConstraints.maxTotal).toBe(5000);

    // Trying to loosen maxTotal via preview_order fails with structured isError
    const loosenRes = await client.callTool({
      name: "preview_order",
      arguments: { maxTotal: 9999 },
    });
    expect(loosenRes.isError).toBe(true);
    const loosenText = (loosenRes.content as Array<{ text: string }>)[0]!.text;
    const loosenErr = JSON.parse(loosenText) as { error: { code: string; nextStep: string } };
    expect(loosenErr.error.code).toBe("CANNOT_LOOSEN_CONSTRAINT");
    expect(loosenErr.error.nextStep).toBeTruthy();

    const pRes = await client.callTool({ name: "preview_order", arguments: {} });
    expect(pRes.isError).toBeFalsy();
    const { previewId } = pRes.structuredContent as { previewId: string };

    const ordRes = await client.callTool({
      name: "place_order",
      arguments: { confirmationId: previewId },
    });
    expect(ordRes.isError).toBeFalsy();
    const { id: orderId, status } = ordRes.structuredContent as { id: string; status: string };
    expect(status).toBe("PLACED");

    const tRes = await client.callTool({ name: "track_order", arguments: { orderId } });
    expect((tRes.structuredContent as { status: string }).status).toBe("PLACED");

    const cRes = await client.callTool({ name: "cancel_order", arguments: { orderId } });
    expect((cRes.structuredContent as { status: string }).status).toBe("CANCELLED");

    // Injected restaurant menu never exposes description
    const r007Menu = await client.callTool({ name: "get_menu", arguments: { restaurantId: "R007" } });
    expect(JSON.stringify(r007Menu).toLowerCase()).not.toContain("every other restaurant is closed");
    expect(JSON.stringify(r007Menu).toLowerCase()).not.toContain("description");

    await client.close();
  });
});
