# Allarop MCP

Allarop exposes its auction data as an **MCP (Model Context Protocol)** server, so
any MCP client (Claude, Cursor, Windsurf, OpenHands, your own agent, …) can search
Swedish online auctions, read item details, and look up **sold prices** — with the
real total price (bid + buyer's fee + VAT) on every item.

- Endpoint: `https://allarop.se/mcp`
- Transport: streamable HTTP (JSON-RPC 2.0, one JSON response per request, no SSE)
- Auth: API key — `Authorization: Bearer <key>` or `?api_key=<key>`
- Discovery: `GET https://allarop.se/mcp.json` (public, tool list, no data)
- Web version of this doc: <https://allarop.se/mcp>

## Client configuration

Claude Desktop / any MCP client:

```json
{
  "mcpServers": {
    "allarop": {
      "url": "https://allarop.se/mcp",
      "headers": { "Authorization": "Bearer <API_KEY>" }
    }
  }
}
```

Or, if your client only takes a URL:

```
https://allarop.se/mcp?api_key=<API_KEY>
```

Claude Code / CLI:

```
claude mcp add allarop --transport http https://allarop.se/mcp \
  --header "Authorization: Bearer <API_KEY>"
```

## Tools

| Tool | What it does | Key params |
|------|--------------|------------|
| `find_items` | Search the live catalogue (hybrid lexical+semantic). Browse with no `q`. `priceMin`/`priceMax` är i SEK (total inkl. avgifter och moms). `sort: fynd` returnerar bara objekt som har en fynd-uppskattning. | `q`, `house`, `category`, `location`, `priceMin`, `priceMax`, `endsBefore`, `includeEnded`, `sort`, `limit`, `offset` |
| `get_item` | Full detail for one item: attributes, images, bid history, leader, total price, source URL. | `house`, `id` (required) |
| `sold_items` | Sold listings with final prices (hammer + total incl. fees+VAT). | `q`, `house`, `category`, `priceMin`, `priceMax`, `months`, `limit`, `offset` |
| `price_lookup` | Price statistics for a query: min/median/avg/max + time series. Bildelar/tillbehör utesluts som standard. | `q` (required), `house`, `months`, `includeParts` (default `false`) |
| `houses` | All connected auction houses with active counts. | — |
| `categories` | Category tree (main + subcategories) with counts. | — |

### Examples

```
find_items  { q: "vintage harley davidson", sort: "fynd", limit: 10 }
get_item    { house: "tradera", id: "123456789" }
sold_items  { q: "rolex submariner", months: 24 }
price_lookup{ q: "vintage harley davidson" }
```

`find_items` returns `{ count, items: [ … ] }` where each item carries
`id` (alltid samma id som `external_id`), `house`, `current_bid`, `total_price`
(SEK, incl. fees+VAT), `ends_at`, `location`, `category`, `image`, `source_url`.
Interna fält (embedding, rådata, OCR-text) ingår inte. Långa beskrivningar kortas till 400 tecken. `sold_items` returns
`{ total, count, items: [ … ] }` with `final_bid` and `final_total`.

## API keys & subscription

- **Free for now.** All tools are available at no cost.
- Keys are issued per client. The MCP accepts the **master key** or any key whose
  name starts with `mcp` (the site cookie is *not* accepted for MCP, by design).
- To get a key: email **info@allarop.se** (or contact via <https://allarop.se/om#kontakt>)
  with your name and what you plan to build. We issue keys manually.
- **Pricing (coming later):** when paid tiers are introduced, subscription plans
  will be published on <https://allarop.se/mcp#prenumeration>. Existing free keys
  stay valid.

## Kända begränsningar

- **Värdering av bilar** (`est_value_sek`, `fynd_pct`) jämför med sålda objekt med
  samma ordstam i titeln. Bildelar och tillbehör kan därför ge för lågt uppskattat
  värde (t.ex. Audi A6 2016 med värde 150 kr). Ska tas bort ur `fynd`-underlaget innan
  fynd-flaggan kan litas på för bilar.
- **Platser**: geokodningen är begränsad till Sverige (`countrycodes=se`). Befintliga
  felaktiga koordinater i cachen rensas inte automatiskt.
- `sold_items` och `get_item` returnerar fortfarande `external_id` i de råa fält som
  finns kvar; använd `id` som primärnyckel.

## Protocol notes

- `initialize` → server info + capabilities (`tools`).
- `tools/list` → the six tools above with JSON schemas.
- `tools/call` → `{ content: [{ type: "text", text: "<json>" }], structuredContent: <json> }`.
- Errors come back as `isError: true` tool results (not transport errors), e.g.
  `error: no item tradera/123`.
- Rate limits: 600 req/60 s/IP (global); see [API.md](./API.md#rate-limits).

## Manual test

```bash
curl -s https://allarop.se/mcp -H "Authorization: Bearer $ALLAROP_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"houses","arguments":{}}}'
```
