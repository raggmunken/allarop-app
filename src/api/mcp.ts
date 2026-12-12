// Allarop MCP (Model Context Protocol) endpoint.
//
// JSON-RPC 2.0 over POST /mcp (streamable-HTTP, no SSE - single JSON
// response per request). Key-gated by the API-key gate (master key or a
// key named "mcp:*"). Tools expose the same data the API does:
// find active items, read one item, sold listings, price history, houses,
// categories.
//
// Client config (Claude Desktop / any MCP client):
//   { "mcpServers": { "allarop": {
//       "url": "https://allarop.se/mcp",
//       "headers": { "Authorization": "Bearer <API_KEY>" } } } }
// or append ?api_key=<API_KEY> to the URL.

import {
  listActive,
  hybridSearch,
  getItemDetail,
  listSold,
  priceLookup,
  listHouses,
  categoryFacets,
  type ListOpts,
  type SortKey,
} from "../db/repo.ts";
import { sekRates } from "../fx/rates.ts";
import { TAXONOMY } from "../categories/taxonomy.ts";

const PROTOCOL_VERSION = "2025-03-26";

const TOOL_SCHEMAS: { name: string; description: string; inputSchema: Record<string, unknown> }[] = [
  {
    name: "find_items",
    description:
      "Search Allarop's live auction catalogue (Swedish online auctions). Returns active (and optionally recently ended) items with current bid, total price incl. fees+moms, location, category and end time.",
    inputSchema: {
      type: "object",
      properties: {
        q: { type: "string", description: "Free-text search (title, description, location)." },
        house: { type: "string", description: "Auction house key (see `houses` tool), e.g. 'stockholms-auktionsverk'." },
        category: { type: "string", description: "Category key, e.g. 'fordon' or 'fordon/bilar'." },
        location: { type: "string", description: "City/region substring, e.g. 'stockholm'." },
        priceMin: { type: "number", description: "Min total price (SEK)." },
        priceMax: { type: "number", description: "Max total price (SEK)." },
        endsBefore: { type: "string", description: "ISO time; only items ending before this (e.g. 'ends today')." },
        includeEnded: { type: "boolean", description: "Also include items that have ended." },
        sort: { type: "string", enum: ["ending", "newest", "price_high", "price_low", "bids", "fewest", "fynd"] },
        limit: { type: "number", description: "Max results (default 50, max 200)." },
        offset: { type: "number", description: "Pagination offset." },
      },
    },
  },
  {
    name: "get_item",
    description:
      "Full detail for one item: item attributes, media (images), bid history, current leader, total price incl. fees+moms, source URL.",
    inputSchema: {
      type: "object",
      required: ["house", "id"],
      properties: {
        house: { type: "string", description: "Auction house key." },
        id: { type: "string", description: "External item id at that house." },
      },
    },
  },
  {
    name: "sold_items",
    description:
      "Sold listings with final prices (hammerslag and total incl. fees+moms) from Allarop's price archive. Use for research on what things actually sold for.",
    inputSchema: {
      type: "object",
      properties: {
        q: { type: "string", description: "Title substring search." },
        house: { type: "string", description: "Auction house key." },
        category: { type: "string", description: "Exact category key." },
        priceMin: { type: "number", description: "Min final total (SEK)." },
        priceMax: { type: "number", description: "Max final total (SEK)." },
        months: { type: "number", description: "Only items ended within the last N months (0 = all)." },
        limit: { type: "number", description: "Max results (default 50, max 200)." },
        offset: { type: "number", description: "Pagination offset." },
      },
    },
  },
  {
    name: "price_lookup",
    description:
      "Price statistics + sold examples for a query: min/median/avg/max of total prices incl. fees+moms, plus a time series.",
    inputSchema: {
      type: "object",
      required: ["q"],
      properties: {
        q: { type: "string", description: "What to price, e.g. 'vintage harley davidson'." },
        house: { type: "string", description: "Restrict to one auction house." },
        months: { type: "number", description: "Only sales within the last N months (0 = all)." },
      },
    },
  },
  {
    name: "houses",
    description: "All auction houses Allarop aggregates, with active item counts.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "categories",
    description: "Category tree (main categories and subcategories).",
    inputSchema: { type: "object", properties: {} },
  },
];

type McpArgs = Record<string, unknown>;
const str = (a: McpArgs, k: string): string | undefined =>
  typeof a[k] === "string" && (a[k] as string).length > 0 ? (a[k] as string) : undefined;
const num = (a: McpArgs, k: string): number | undefined =>
  typeof a[k] === "number" && Number.isFinite(a[k] as number) ? (a[k] as number) : undefined;
const bool = (a: McpArgs, k: string): boolean | undefined =>
  typeof a[k] === "boolean" ? (a[k] as boolean) : undefined;
const clamp = (n: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, n));


/** Svarsstorlek + enhetliga ids: inga interna fält (embedding/raw/ocr), beskrivning kort,
 * alltid `id` (= external_id) och `house`. */
const DROP_KEYS = new Set(["text_embedding", "raw", "ocr_text", "embedding", "item_external_id", "part_external_id", "auction_external_id", "external_id_sold"]);
export function slimItem(row: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(row)) {
    if (DROP_KEYS.has(k) || v === null || v === undefined) continue;
    out[k] = v;
  }
  const ext = (row.external_id ?? row.item_external_id ?? row.id) as string | undefined;
  if (ext !== undefined) out.id = String(ext);
  if (typeof out.description === "string" && out.description.length > 400) out.description = out.description.slice(0, 400) + "…";
  return out;
}

async function callTool(name: string, args: McpArgs): Promise<unknown> {
  switch (name) {
    case "find_items": {
      const q = str(args, "q");
      const opts: ListOpts = {
        limit: clamp(num(args, "limit") ?? 50, 1, 200),
        offset: Math.max(0, num(args, "offset") ?? 0),
        house: str(args, "house"),
        category: str(args, "category"),
        location: str(args, "location"),
        priceMin: num(args, "priceMin"),
        priceMax: num(args, "priceMax"),
        endsBefore: str(args, "endsBefore"),
        includeEnded: bool(args, "includeEnded") ?? false,
        sort: (str(args, "sort") as SortKey | undefined) ?? "ending",
      };
      // Free-text search uses the same hybrid (lexikal + semantisk) path the site uses;
      // a pure browse (no q) uses the plain lister.
      let rows = q ? await hybridSearch(q, opts) : await listActive(opts);
      // sort=fynd: bara objekt som faktiskt HAR en fynd-uppskattning (annars tomt "sortering").
      if (opts.sort === "fynd") rows = rows.filter((r) => (r as { fynd_pct?: unknown }).fynd_pct != null);
      // Pris i SEK: priserna lagras i objektets valuta, så filtret görs efter omräkning.
      if (opts.priceMin != null || opts.priceMax != null) {
        const rates = await sekRates();
        rows = rows.filter((r) => {
          const x = r as { total_price?: unknown; currency?: string | null };
          const tp = x.total_price == null ? null : Number(x.total_price);
          if (tp == null) return false;
          const cur = (x.currency ?? "SEK").toUpperCase();
          const sek = cur === "SEK" ? tp : tp * (rates[cur] ?? NaN);
          if (!Number.isFinite(sek)) return false;
          if (opts.priceMin != null && sek < opts.priceMin) return false;
          if (opts.priceMax != null && sek > opts.priceMax) return false;
          return true;
        });
      }
      return { count: rows.length, items: rows.map((r) => slimItem(r as unknown as Record<string, unknown>)) };
    }
    case "get_item": {
      const house = str(args, "house");
      const id = str(args, "id");
      if (!house || !id) throw new Error("house and id are required");
      const d = await getItemDetail(house, id);
      if (!d) throw new Error(`no item ${house}/${id}`);
      return slimItem(d as unknown as Record<string, unknown>);
    }
    case "sold_items": {
      const r = await listSold({
        limit: clamp(num(args, "limit") ?? 50, 1, 200),
        offset: Math.max(0, num(args, "offset") ?? 0),
        q: str(args, "q"),
        house: str(args, "house"),
        category: str(args, "category"),
        priceMin: num(args, "priceMin"),
        priceMax: num(args, "priceMax"),
        months: num(args, "months") ?? 0,
      });
      return { total: r.total, count: r.rows.length, items: r.rows.map((x) => slimItem(x as unknown as Record<string, unknown>)) };
    }
    case "price_lookup": {
      const q = str(args, "q");
      if (!q) throw new Error("q is required");
      const r = await priceLookup(q, {
        house: str(args, "house"),
        months: num(args, "months") ?? 0,
        includeParts: bool(args, "includeParts") ?? false,
      });
      return r;
    }
    case "houses":
      return { houses: await listHouses() };
    case "categories": {
      const facets = await categoryFacets();
      const cats = TAXONOMY.map((m) => ({
        key: m.key,
        label: m.label,
        count: m.subs.reduce((a, s) => a + (facets[`${m.key}/${s.key}`] ?? 0), 0),
        subs: m.subs.map((s) => ({
          key: `${m.key}/${s.key}`,
          label: s.label,
          count: facets[`${m.key}/${s.key}`] ?? 0,
        })),
      }));
      return { categories: cats };
    }
    default:
      throw new Error(`unknown tool: ${name}`);
  }
}

interface RpcRequest {
  jsonrpc?: string;
  id?: number | string | null;
  method?: string;
  params?: { name?: string; arguments?: McpArgs };
}

function rpcError(id: number | string | null, code: number, message: string): object {
  return { jsonrpc: "2.0", id, error: { code, message } };
}

/** Handle one MCP request (JSON-RPC 2.0). Returns the response body. */
export async function handleMcpRequest(body: string): Promise<unknown> {
  let req: RpcRequest;
  try {
    req = JSON.parse(body) as RpcRequest;
  } catch {
    return rpcError(null, -32700, "parse error");
  }
  const id = req.id ?? null;
  const method = req.method ?? "";
  switch (method) {
    case "initialize":
      return {
        jsonrpc: "2.0",
        id,
        result: {
          protocolVersion: PROTOCOL_VERSION,
          serverInfo: { name: "allarop", version: "1.0.0" },
          capabilities: { tools: { listChanged: false } },
          instructions:
            "Allarop aggregates Swedish online auctions with the real total price (bid + fees + moms). Use find_items for live auctions, sold_items and price_lookup for sold prices.",
        },
      };
    case "notifications/initialized":
    case "initialized":
      return null; // notification: no response
    case "ping":
      return { jsonrpc: "2.0", id, result: {} };
    case "tools/list":
      return {
        jsonrpc: "2.0",
        id,
        result: {
          tools: TOOL_SCHEMAS.map((t) => ({
            name: t.name,
            description: t.description,
            inputSchema: t.inputSchema,
          })),
        },
      };
    case "tools/call": {
      const name = req.params?.name ?? "";
      const args = req.params?.arguments ?? {};
      try {
        const result = await callTool(name, args);
        return {
          jsonrpc: "2.0",
          id,
          result: {
            content: [{ type: "text", text: JSON.stringify(result) }],
            structuredContent: result,
            isError: false,
          },
        };
      } catch (e) {
        return {
          jsonrpc: "2.0",
          id,
          result: {
            content: [{ type: "text", text: `error: ${e instanceof Error ? e.message : String(e)}` }],
            isError: true,
          },
        };
      }
    }
    default:
      return rpcError(id, -32601, `method not found: ${method}`);
  }
}

/** MCP client config snippet (for docs / /mcp.json). */
export function mcpClientConfig(baseUrl: string, apiKey: string): object {
  return {
    mcpServers: {
      allarop: {
        url: `${baseUrl}/mcp`,
        headers: { Authorization: `Bearer ${apiKey}` },
      },
    },
  };
}

/** GET /mcp.json - machine-readable MCP discovery for AI clients. */
export function mcpDiscoveryJson(baseUrl: string): object {
  return {
    name: "allarop",
    description:
      "Allarop - Swedish online auction aggregator. Live auction items with real total prices (bid + fees + moms), sold listings and price history.",
    protocol: "mcp",
    endpoint: `${baseUrl}/mcp`,
    auth: "API key required: Authorization: Bearer <key> (or ?api_key=<key>)",
    tools: TOOL_SCHEMAS.map((t) => ({ name: t.name, description: t.description })),
  };
}
