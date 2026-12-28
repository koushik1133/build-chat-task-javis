import { z } from "zod";
import { ROUTE_LIST, TAGS, type RouteDef } from "./registry";
import { API_SCOPES } from "./scopes";
import { RATE_LIMIT_PER_MIN } from "./auth";

/**
 * OpenAPI 3.1 document generated from the route registry.
 *
 * Zod writes the JSON schemas. Anything it cannot express becomes `{}` (any) rather than throwing, so a new schema
 * feature can never break the docs endpoint.
 */

export type JsonSchema = Record<string, unknown>;

export function zodToJsonSchema(s: z.ZodType): JsonSchema {
  const { $schema: _dialect, ...schema } = z.toJSONSchema(s, {
    io: "input",
    unrepresentable: "any",
    override: ({ zodSchema, jsonSchema }) => {
      const def = zodSchema._zod.def;
      // `partialOf` puts "left out" in front of every field; the docs only show what may be sent.
      if (def.type === "union" && def.options[0]?._zod.def.type === "undefined") {
        const sent = jsonSchema.anyOf?.[1];
        delete jsonSchema.anyOf;
        Object.assign(jsonSchema, sent);
      }
      // "A string or nothing" reads better as one type than as two alternatives.
      const [some, none] = jsonSchema.anyOf ?? [];
      if (def.type === "nullable" && none && typeof some === "object" && typeof some.type === "string") {
        delete jsonSchema.anyOf;
        Object.assign(jsonSchema, some, { type: [some.type, "null"] });
      }
      // The format's name says it; the pattern behind it is noise.
      if (jsonSchema.format) delete jsonSchema.pattern;
      // The largest whole number JavaScript can hold is not a limit worth printing on every field.
      if (jsonSchema.maximum === Number.MAX_SAFE_INTEGER) delete jsonSchema.maximum;
      if (jsonSchema.minimum === Number.MIN_SAFE_INTEGER) delete jsonSchema.minimum;
    },
  });
  return schema;
}

/* ─── Document ─────────────────────────────────────────────────────────── */

const ERROR_SCHEMA: JsonSchema = {
  type: "object",
  required: ["error"],
  properties: {
    error: {
      type: "object",
      required: ["code", "message"],
      properties: { code: { type: "string" }, message: { type: "string" }, details: {} },
    },
  },
};

function errorResponse(description: string): JsonSchema {
  return { description, content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } } };
}

function envelope(data: JsonSchema, list: boolean): JsonSchema {
  return {
    type: "object",
    required: ["data", "meta"],
    properties: {
      data: list ? { type: "array", items: data } : data,
      meta: {
        type: "object",
        properties: list ? { next_cursor: { type: ["string", "null"], description: "Pass as `cursor` to fetch the next page" } } : {},
      },
    },
  };
}

function parameters(def: RouteDef): JsonSchema[] {
  const out: JsonSchema[] = [];
  const add = (where: "path" | "query", schema: z.ZodType) => {
    const js = zodToJsonSchema(schema);
    const props = (js.properties as Record<string, JsonSchema> | undefined) ?? {};
    const required = new Set((js.required as string[] | undefined) ?? []);
    for (const [name, prop] of Object.entries(props)) {
      const { description, ...rest } = prop;
      out.push({ name, in: where, required: where === "path" ? true : required.has(name), description, schema: rest });
    }
  };
  if (def.params) add("path", def.params);
  if (def.query) add("query", def.query);
  return out;
}

function operation(def: RouteDef): JsonSchema {
  const okStatus = String(def.status ?? 200);
  const op: JsonSchema = {
    operationId: def.id,
    summary: def.summary,
    tags: [def.tag],
    security: def.scope === null ? [] : [{ bearerAuth: [] }],
    "x-scope": def.scope,
    ...(def.tools?.length ? { "x-kernelhub-tools": [...def.tools] } : {}),
    responses: {
      [okStatus]: {
        description: def.list ? "A page of results" : "Success",
        content: { "application/json": { schema: envelope(zodToJsonSchema(def.response), Boolean(def.list)) } },
      },
      "400": errorResponse("Malformed request (bad JSON, bad cursor)"),
      "422": errorResponse("Validation failed"),
      "500": errorResponse("Internal error"),
    },
  };
  const description = [def.description, def.emits?.length ? `Emits: ${def.emits.map((e) => `\`${e}\``).join(", ")}.` : null].filter(Boolean).join("\n\n");
  if (description) op.description = description;
  const params = parameters(def);
  if (params.length) op.parameters = params;
  if (def.body) {
    op.requestBody = { required: true, content: { "application/json": { schema: zodToJsonSchema(def.body) } } };
  }
  const responses = op.responses as Record<string, JsonSchema>;
  if (def.scope !== null) {
    responses["401"] = errorResponse("Missing or invalid API key");
    responses["403"] = errorResponse(`API key lacks the \`${def.scope}\` scope`);
    responses["429"] = errorResponse(`Rate limited (${RATE_LIMIT_PER_MIN}/min per key); see Retry-After`);
    if (def.method !== "GET") responses["404"] = errorResponse("Not found");
    if (def.method === "GET" && def.params) responses["404"] = errorResponse("Not found");
  }
  if (def.method === "POST" && def.scope !== null) {
    const list = Array.isArray(op.parameters) ? (op.parameters as JsonSchema[]) : [];
    list.push({
      name: "Idempotency-Key",
      in: "header",
      required: false,
      description: "Unique token (≤255 chars). Replays within 24h return the stored response with `Idempotent-Replay: true`.",
      schema: { type: "string", maxLength: 255 },
    });
    op.parameters = list;
  }
  return op;
}

export interface BuildOptions {
  /** Absolute base URL including /api/v1, e.g. https://app.example.com/api/v1 */
  serverUrl: string;
  version?: string;
  title?: string;
}

export function buildOpenApiDocument(opts: BuildOptions, routes: readonly RouteDef[] = ROUTE_LIST): JsonSchema {
  const paths: Record<string, Record<string, JsonSchema>> = {};
  for (const def of routes) {
    const p = (paths[def.path] ??= {});
    p[def.method.toLowerCase()] = operation(def);
  }
  return {
    openapi: "3.1.0",
    info: {
      title: opts.title ?? "KernelHub API",
      version: opts.version ?? "1.0.0",
      description:
        "Public REST API. Authenticate with `Authorization: Bearer kh_…` (Settings → API keys). " +
        "Responses are wrapped as `{ data, meta }`; errors as `{ error: { code, message } }`. " +
        `Lists use opaque cursors (\`meta.next_cursor\`). ${RATE_LIMIT_PER_MIN} requests/min per key; ` +
        "`X-RateLimit-Limit`, `X-RateLimit-Remaining` and `X-RateLimit-Reset` are sent on every authenticated response.",
    },
    servers: [{ url: opts.serverUrl }],
    tags: [...TAGS],
    "x-kernelhub-tools": {
      description: "Operations carry `x-kernelhub-tools`: the agent/MCP tool names (see /api/mcp and docs/MCP.md) that perform the same action.",
      mcp_endpoint: opts.serverUrl.replace(/\/api\/v1$/, "/api/mcp"),
    },
    paths,
    components: {
      securitySchemes: {
        bearerAuth: {
          type: "http",
          scheme: "bearer",
          bearerFormat: "kh_…",
          description: `Scopes: ${API_SCOPES.join(", ")}. "mcp" is the legacy full-access scope.`,
        },
      },
      schemas: { Error: ERROR_SCHEMA },
    },
  };
}
