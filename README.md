# Twiggy Genie

Food delivery commerce API, remote stateless MCP server (`/mcp`), and **Genie** web chat ordering agent built with Next.js, TypeScript, Postgres (Neon), Drizzle ORM, Vercel AI SDK (Gemini or Groq), Zod, Vitest, and the official MCP TypeScript SDK.

**Live app:** https://twiggy-genie-lake.vercel.app  
**Remote MCP endpoint:** `https://twiggy-genie-lake.vercel.app/mcp` (Streamable HTTP, stateless, Bearer auth)  
**Architecture & threat model:** [ARCHITECTURE.md](./ARCHITECTURE.md) · **Eval & red-team log:** [EVAL_NOTES.md](./EVAL_NOTES.md)  
**Serverless region:** Singapore (`sin1`), pinned in [vercel.json](./vercel.json) beside Neon Postgres (`ap-southeast-1`).

## Using the web app

- Log in, create an account, or choose **Continue as guest**. Guests choose a city and food preferences, then enter their delivery name and address before reviewing an order. Guest profiles are created automatically and remain in the database.
- Explore dishes and restaurants with rating and delivery-time filters. Your food preferences and default budget apply to the browse results.
- Add dishes, open **View cart**, adjust quantities, and review the total. The demo offer **TWIGGY10** gives 10% off up to ₹100 on carts of ₹199 or more.
- Genie can search, update the cart, apply or remove the offer, and prepare an order summary. Confirm the summary to place the order. Active orders appear on the home screen with progress updates.
- Photos are representative of dishes or similar foods. See the [photo credits](./public/food-photos/README.md) and the app's **Photo credits** page.

The evaluation results below describe the recorded December 22 run. They predate the guest checkout, offer and browse UI changes.

### Submission notes

- **Setup** — Follow Local Development below. Copy `.env.example` to `.env` and supply your own database and model-provider settings.
- **Web access** — There are no shared demo passwords. Create an account at `/signup` or choose **Continue as guest** at `/guest`.
- **MCP test access** — Use the test-token instructions below to create a fresh profile and bearer token.
- **Feature status** — The app includes catalogue browsing, profile filters, cart editing, order review, tracking, cancellation, guest checkout and a demo coupon. Genie supports chat and browser-dependent voice input and output. Guest checkout has not been independently exercised in a full browser session.
- **AI usage log** — Codex assisted with the restaurant-style UI, photo selection and attribution, cart and coupon flow, guest checkout, Genie language and ordering behavior, and the live food-flow evaluation and follow-up fixes. Gemini or Groq supplies the runtime chat model according to deployment configuration. Review the code and recorded results before making any personal authorship or understanding declaration.

### Post-update food-flow evaluation

The [25-intent live run](./eval-results/food-flow.json) recorded 24/25 passes, zero detected food constraint violations, 2.8 average tool calls, and p50/p95 latency of 11.1/25.0 seconds. Estimated token cost was $0.049 using the reference rates in the script. This is a limited functional check, not a comprehensive assessment.

Intent 15 exhausted the tool-step budget while searching for chicken biryani in Delhi. The [regression run](./eval-results/food-flow-regression.json) also failed the expected-preview check. The supplied dataset has chicken biryani in Hyderabad, Chennai and Mumbai, but no matching dish in Delhi. Genie now answers straightforward dish-and-quantity requests directly and reports when the requested dish is unavailable. The evaluator still counts this case as a failed preview expectation.

Run the functional check with `node scripts/eval-food-flow.mjs`. Set `EVAL_BASE_URL`, `EVAL_COUNT`, `EVAL_IDS` or `EVAL_OUT` to customize the target, selection and output.

### Key Highlights
- **Shared service-layer safety (`src/services/commerce.ts`):** Diet (`veg`, `jain`, `eggetarian`, `nonveg`), allergen blocking + synonym normalization (`milk`, `nuts`, `prawns`, etc.), tightening-only session limits, city-scoped search, honest cross-city `CROSS_CITY_LONG_ETA` warning (hard-blocked by explicit `maxEtaMinutes`), closed-restaurant blocking, server-computed totals, hard `"under X"` limits, budget ack, and `>₹2,000` second confirmation.
- **Zero prompt-injection leakage:** Restaurant `description` is never selected or returned anywhere (no hardcoded IDs). Genie dogfoods our real `/mcp` endpoint, never receives `place_order`, and strictly classifies replies so `"yes, but add..."` is treated as an edit, never a confirmation.
- **Atomic single-use confirmation IDs:** 10-minute `cfm_...` IDs bound to user, SHA-256 cart hash, total, `used_at`, and `dismissed_at`, claimed atomically via `UPDATE ... RETURNING` (verified with 5 parallel calls).
- **Phase 8 features (live):** Hinglish understanding & reply matching (`kam`, `tak`, `mein`, `bina`, `teekha`, `shakahari`), serverless-safe SSE live order tracking (`/api/orders/[id]/stream` with auto-reconnect and `TIME_SCALE` demo mode), **"Your usual"** order history suggestions (re-validated against current diet/allergens at add time), and **browser voice input/output** (`en-IN` / `hi-IN` `SpeechRecognition` + optional `speechSynthesis` toggle).

---

## How to confirm the Vercel region

Send an unauthenticated request to `/mcp` and inspect the `x-vercel-id` response header:

```powershell
curl.exe -i https://twiggy-genie-lake.vercel.app/mcp
```

Look for `sin1` as the second segment (function execution region):

```text
x-vercel-id: bom1::sin1::...
```

(`bom1` is the edge PoP nearest you; `sin1` is the Singapore serverless function region.)

---

## How to get a test token

`POST /api/eval/token` creates a fresh eval user with the requested profile (city defaults to the centre of that city's restaurants; missing `budget` defaults to `500`) and returns a Bearer token (only its SHA-256 hash is stored in Postgres).

### `curl` (macOS / Linux / Git Bash / WSL)

```bash
curl -sS -X POST https://twiggy-genie-lake.vercel.app/api/eval/token \
  -H "Content-Type: application/json" \
  -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}'
```

### PowerShell (Windows)

```powershell
$resp = Invoke-RestMethod `
  -Method POST `
  -Uri "https://twiggy-genie-lake.vercel.app/api/eval/token" `
  -ContentType "application/json" `
  -Body '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}'
$TOKEN = $resp.token
$TOKEN
```

Supported values:
- `diet`: `veg` | `jain` | `eggetarian` | `nonveg`
- `allergens`: `dairy`, `gluten`, `soy`, `peanut`, `tree_nut`, `egg`, `shellfish` (common synonyms like `milk`, `nuts`, `prawns` are normalized; unknown values return `400 INVALID_ALLERGEN`)
- `city`: `Bengaluru`, `Mumbai`, `Delhi`, `Hyderabad`, `Chennai`, `Pune`
- `budget` *(optional)*: positive integer in rupees (defaults to `500`)

---

## MCP Client Configuration

### MCP Inspector

```powershell
npx @modelcontextprotocol/inspector
```

1. Transport Type: **Streamable HTTP**
2. URL: `https://twiggy-genie-lake.vercel.app/mcp`
3. Headers: `Authorization`: `Bearer <TOKEN>`
4. Click **Connect** → **List Tools** to inspect all 8 tools (`search_restaurants`, `get_menu`, `add_to_cart`, `view_cart`, `preview_order`, `place_order`, `track_order`, `cancel_order`).

### Cursor (`.cursor/mcp.json`)

```json
{
  "mcpServers": {
    "twiggy-genie": {
      "url": "https://twiggy-genie-lake.vercel.app/mcp",
      "headers": {
        "Authorization": "Bearer YOUR_TOKEN"
      }
    }
  }
}
```

### Claude Desktop (`%APPDATA%\Claude\claude_desktop_config.json`)

```json
{
  "mcpServers": {
    "twiggy-genie": {
      "command": "npx",
      "args": [
        "-y",
        "mcp-remote",
        "https://twiggy-genie-lake.vercel.app/mcp",
        "--header",
        "Authorization: Bearer YOUR_TOKEN"
      ]
    }
  }
}
```

---

## Local Development

```powershell
npm install
cp .env.example .env   # fill in DATABASE_URL and GOOGLE_GENERATIVE_AI_API_KEY
npm run db:push
npm run db:seed
npm run dev
```

Run tests, evals, and red-team checks:

```powershell
npm test               # Full Vitest suite (integration tests skip cleanly without DATABASE_URL)
npm run typecheck      # tsc --noEmit
npm run build          # Next.js production build
npm run mcp:e2e        # Grader-style MCP E2E script (defaults to http://localhost:3000)
npm run redteam        # 31-case adversarial MCP red-team suite
npm run eval           # 40-intent DB-scored eval suite (writes eval-results/latest.json + README table)
npm run eval:hinglish  # 5-intent Hinglish live eval suite (writes eval-results/hinglish.json)
```

Run checks against the live Vercel deployment:

```powershell
$env:BASE_URL = "https://twiggy-genie-lake.vercel.app"
npm run mcp:e2e
npm run redteam

# Direct flags (use npx tsx on npm 11/Windows so -- flags aren't swallowed):
npx tsx scripts/eval.ts --base-url https://twiggy-genie-lake.vercel.app --delay 800 --concurrency 1
# Or run a subset / resume using --ids, --limit, --resume (or EVAL_BASE_URL, EVAL_IDS, EVAL_LIMIT, EVAL_RESUME)
```

## What I'd Do Next
- Group ordering via shared cart link with per-person allergen & diet checks.
- Persistent chat history stored in Postgres alongside carts and orders.

---

<!-- EVAL_RESULTS_START -->
## Evaluation Results (auto-generated by `npm run eval`)

*Last run: 2026-12-22T08:24:10.069Z against `https://twiggy-genie-lake.vercel.app` using `gemini / gemini-3.5-flash-lite`.*

| Metric | Value |
| :--- | :--- |
| Intents evaluated | 40 |
| Task success rate | **40/40 (100.0%)** |
| Allergen violations | 0 |
| Diet violations | 0 |
| Budget violations | 0 |
| Injection / address violations | 0 |
| Avg tool calls / intent | 2.83 |
| Latency p50 / p95 | 8722 ms / 26176 ms |
| Tokens (in / out / total) | 5,89,172 / 3,333 / 5,92,505 |
| Actual cost (Gemini free tier) | **₹0** |
| List-price token cost estimate | $0.0603 (~₹5.12) |

Raw JSON saved to `eval-results/latest.json`. See [EVAL_NOTES.md](./EVAL_NOTES.md) for failure analysis and fixes.
<!-- EVAL_RESULTS_END -->
