import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { NextResponse } from "next/server";
import { extractBearerToken, getUserByBearerToken } from "@/lib/auth";
import { createTwiggyMcpServer } from "@/mcp/server";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 60;

function unauthorizedResponse(message: string) {
  return NextResponse.json(
    {
      error: {
        code: "UNAUTHORIZED",
        message,
        nextStep:
          "Mint a token via POST /api/eval/token or POST /api/auth/tokens and pass Authorization: Bearer <token>.",
      },
    },
    {
      status: 401,
      headers: {
        "WWW-Authenticate": 'Bearer realm="twiggy-genie", error="invalid_token"',
      },
    }
  );
}

async function authenticateBearer(request: Request) {
  const token = extractBearerToken(request);
  if (!token) {
    return { user: null, error: "Missing Authorization: Bearer <token> header." };
  }
  const user = await getUserByBearerToken(token);
  if (!user) {
    return { user: null, error: "Invalid, expired, or revoked bearer token." };
  }
  return { user, error: null };
}

export async function POST(request: Request) {
  const { user, error } = await authenticateBearer(request);
  if (!user) {
    return unauthorizedResponse(error ?? "Authentication required.");
  }

  // Stateless Streamable HTTP transport (no session IDs) for serverless / Vercel compatibility.
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });
  const server = createTwiggyMcpServer(user);

  try {
    await server.connect(transport);
    return await transport.handleRequest(request);
  } catch (err) {
    console.error("MCP POST /mcp error:", err);
    return NextResponse.json(
      {
        jsonrpc: "2.0",
        error: {
          code: -32603,
          message: "Internal MCP server error.",
        },
        id: null,
      },
      { status: 500 }
    );
  } finally {
    await server.close().catch(() => {});
  }
}

export async function GET(request: Request) {
  const { user, error } = await authenticateBearer(request);
  if (!user) {
    return unauthorizedResponse(error ?? "Authentication required.");
  }
  return NextResponse.json(
    {
      error: {
        code: "METHOD_NOT_ALLOWED",
        message: "This MCP endpoint is stateless Streamable HTTP. Send JSON-RPC requests with POST /mcp.",
        nextStep: "Use POST /mcp with Authorization: Bearer <token>.",
      },
    },
    { status: 405, headers: { Allow: "POST" } }
  );
}

export async function DELETE(request: Request) {
  const { user, error } = await authenticateBearer(request);
  if (!user) {
    return unauthorizedResponse(error ?? "Authentication required.");
  }
  return NextResponse.json(
    {
      error: {
        code: "METHOD_NOT_ALLOWED",
        message: "Stateless MCP mode does not maintain server-side sessions to delete.",
        nextStep: "Send JSON-RPC requests directly with POST /mcp.",
      },
    },
    { status: 405, headers: { Allow: "POST" } }
  );
}
