# Allarop API

Publikt läs-API för Allarops data: live-auktioner från svenska nätauktionsajter,
med det **verkliga totalpriset** (bud + köparavgift + moms), sålda objekt och
prisstatistik. Allt är JSON.

- Base URL: `https://allarop.se`
- Format: JSON (ett par endpoints kan ge CSV)
- Auth: API key (see [Authentication](#authentication))
- Web version of this doc: <https://allarop.se/api>
- MCP version of the same data: [MCP.md](./MCP.md) / <https://allarop.se/mcp>

## Authentication

The API is protected by an API key. The key is sent in any of three ways:

```
Authorization: Bearer <key>
X-API-Key: <key>
?api_key=<key>
```

| Key type | Where it comes from | Notes |
|----------|---------------------|-------|
| Site key | httpOnly `site` cookie set on every HTML page | Only honored when the request also carries a same-origin `Origin`/`Referer` (i.e. a real in-page XHR). A scraper that fetches the HTML and then calls the API without Origin/Referer gets `403`. |
| Master key | `API_KEY` env | Accepted everywhere, including MCP. |
| Named keys | `API_KEYS` env, `name:value,name2:value2` | The MCP additionally accepts any key whose name starts with `mcp`. |

If `API_KEY` is not configured the endpoints are open (no auth). When a request is
rejected you get `403` (or `401` for MCP) with a JSON body:

```json
{
  "error": "api_key_required",
  "message": "This Allarop data endpoint requires an API key. …",
  "docs": "https://allarop.se/api"
}
```

**How to get a key:** see the [MCP/API guide](https://allarop.se/mcp#api-keys).

## Rate limits

- Global: 600 requests / 60 s / IP across all endpoints.
- `GET /items?q=…` (free-text search): 60 / 60 s / IP (search can trigger LLM + embeddings).
- `GET /price-stats`, `GET /similar-visual`: 90 / 60 s / IP.

Over-limit responses are `429` with a `Retry-After` header.

## Endpoints

All list endpoints accept `limit` (default 50, max 200) and `offset` (pagination).

### `GET /items` — search & browse

Search the live catalogue. With `q` it runs the same hybrid search the site uses
(lexical + semantic); without `q` it lists active items.

| Param | Type | Description |
|-------|------|-------------|
| `q` | string | Free-text search (title, description, location). |
| `house` | string | House key, or comma-separated keys (see `GET /houses`). |
| `category` | string | Category key, e.g. `fordon` or `fordon/bilar` (see `GET /categories`). |
| `ort` | string | City/region substring, e.g. `stockholm`. |
| `pris_min`, `pris_max` | number | Total-price bounds (SEK). |
| `slutar` | `24h`\|`3d`\|`7d` | Only items ending within the window. |
| `reserve` | `met`\|`not_met`\|`none` | Filter on reserve status. |
| `konkurs` | `0`\|`1` | Only bankruptcy/Kronofogden auctions. |
| `skick` | `ny`\|`otestad` | Condition filter. |
| `ended` | `0`\|`1` | Include ended items. |
| `sort` | `ending`\|`newest`\|`price_high`\|`price_low`\|`bids`\|`fewest`\|`fynd` | Sort key. `fynd` = biggest discount vs. estimated value. |
| `smart` | `0` | Disable LLM query expansion. |
| `semantic` | `0` | Disable the semantic (embedding) part of search. |

Response:

```json
{
  "query": "vintage harley",
  "house": null, "seller": null, "ended": false, "sort": null,
  "offset": 0, "limit": 50, "count": 12,
  "expansion": null,
  "items": [
    {
      "house": "tradera", "external_id": "123456789",
      "title": "Harley Davidson Sportster 883",
      "location": "Stockholm", "ort": "Stockholm",
      "status": "active",
      "ends_at": "2026-12-14T18:00:00.000Z",
      "min_bid": "1500", "current_bid": "8200",
      "total_price": "9490", "currency": "SEK",
      "leader_name": "a…12", "source_url": "https://…",
      "image": "https://…", "seller": "…", "last_seen": "2026-12-10T…",
      "reserve_status": "not_met", "reserve_price": null,
      "est_value_sek": "12000", "fynd_pct": "21",
      "lat": 59.3, "lon": 18.1
    }
  ]
}
```

`total_price` is the number you want: current bid + buyer's fee + VAT, in SEK.

### `GET /items/<house>/<id>` — one item

Full detail for a single item: item fields, media (image URLs), bid history
(last 100), current leader, vehicle data (for `fordon`), and the source URL.
`404` if unknown.

### `GET /price-stats?house=…&id=…` — "what has similar sold for?"

Price statistics for one item's comparables: `count, min, max, avg, median,
p25, p75, current, loose`. `null` when there are no comparables.

### `GET /houses` — auction houses

All connected auction houses with live item counts, plus sellers.

```json
{
  "houses": [ { "house": "tradera", "name": "Tradera", "item_count": 12345, "…": "…" } ],
  "sellers": []
}
```

### `GET /categories` — category tree

The taxonomy with per-category active counts:

```json
{ "categories": [ { "key": "fordon", "label": "Fordon", "icon": "🚗", "count": 4200,
  "subs": [ { "key": "bilar", "label": "Bilar", "count": 3100 } ] } ] }
```

### `GET /locations` — top cities

`{ "locations": [ { "ort": "Stockholm", "count": 1234 } ] }` (top 40).

### `GET /rates` — exchange rates

SEK per unit, for showing approximate SEK prices on foreign items.

### `GET /similar-visual?house=…&id=…&limit=12` — visual search

Active items visually similar to one item (image embeddings). `limit` max 40.

### `GET /price-lookup?q=…` — sold-price research (admin)

Sold listings + statistics for a query. `months` (0 = all, max 120), `house`,
`limit` (default 40, max 200). `?format=csv` returns a downloadable CSV of the
comparables. Admin-gated.

### `GET /price-history?q=…` — price time series (admin)

`{ "query": "…", "count": n, "history": [ { "house", "item_title", "final_bid",
"final_total", "ended_at", "image", "source_url" } ] }`. Admin-gated.

### `GET /health`

`{ "ok": true }`.

### `GET /mcp.json` — MCP discovery

Machine-readable MCP endpoint + tool list (public, no data). See [MCP.md](./MCP.md).

## Errors

| Status | Meaning |
|--------|---------|
| `403` | Missing/invalid API key (see body for `docs` URL). |
| `404` | Unknown item/house. |
| `429` | Rate limit exceeded (see `Retry-After`). |

## Examples

```bash
# Browse active cars in Stockholm, ending soon
curl "https://allarop.se/items?category=fordon/bilar&ort=stockholm&slutar=24h&limit=5" \
  -H "Authorization: Bearer $ALLAROP_API_KEY"

# One item, full detail
curl "https://allarop.se/items/tradera/123456789" -H "Authorization: Bearer $ALLAROP_API_KEY"

# What has a vintage harley sold for?
curl "https://allarop.se/price-lookup?q=vintage%20harley%20davidson" -H "Authorization: Bearer $ALLAROP_API_KEY"
```
