import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import {
  DynamoDBDocumentClient,
  PutCommand,
  QueryCommand,
  DeleteCommand,
} from "@aws-sdk/lib-dynamodb";
import { query } from "@/lib/dsql";

// With DATABASE_URL set (Supabase or another Postgres), everything here lives in the main database, in chat_messages
// and site_page_views, and no AWS account is needed. Without it, DynamoDB is used for two high-throughput workloads:
//   1. Chat messages  — append-only, read by chat, ideal NoSQL pattern
//   2. Site analytics — time-series page-view events
//
// All structured metadata (chats, tasks, sites, files, users) remains in
// Supabase Postgres (relational consistency, RLS).
// Vector embeddings stay in Pinecone.
//
// Table: javis-messages
//   PK  = chatId          (partition key – all messages for a chat co-located)
//   SK  = createdAt#msgId (sort key – millisecond ISO string + random suffix)
//   Attributes: msgId, userId, role, content, createdAt
//
// Table: javis-analytics
//   PK  = siteId          (partition key)
//   SK  = createdAt#evtId (sort key)
//   Attributes: evtId, siteId, path, userAgent, createdAt

function makeDdbClient() {
  const region = process.env.AWS_REGION ?? "us-east-1";
  const cfg: ConstructorParameters<typeof DynamoDBClient>[0] = { region };

  const key = process.env.AWS_ACCESS_KEY_ID;
  const secret = process.env.AWS_SECRET_ACCESS_KEY;
  if (key && secret) {
    cfg.credentials = { accessKeyId: key, secretAccessKey: secret };
  }
  // If running in a Lambda / ECS task the SDK will pick up the task role automatically.

  return DynamoDBDocumentClient.from(new DynamoDBClient(cfg), {
    marshallOptions: { removeUndefinedValues: true },
  });
}

/** Read per call, like the database connection itself. */
const inMainDatabase = () => Boolean(process.env.DATABASE_URL?.trim());

let _client: DynamoDBDocumentClient | null = null;
function ddb() {
  if (!_client) _client = makeDdbClient();
  return _client;
}

export const MESSAGES_TABLE = process.env.DYNAMODB_MESSAGES_TABLE ?? "javis-messages";
export const ANALYTICS_TABLE = process.env.DYNAMODB_ANALYTICS_TABLE ?? "javis-analytics";

// ─── Chat Messages ────────────────────────────────────────────────────────────

export type DdbMessage = {
  msgId: string;
  chatId: string;
  userId: string;
  role: "user" | "assistant" | "system";
  content: string;
  createdAt: string;
};

/**
 * Write one message to DynamoDB.
 * SK format: ISO8601ms#msgId  (lexicographic = chronological order)
 */
export async function putMessage(msg: DdbMessage) {
  if (inMainDatabase()) {
    await query(
      "INSERT INTO chat_messages (id, chat_id, user_id, role, content, created_at) VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT (id) DO NOTHING",
      [msg.msgId, msg.chatId, msg.userId, msg.role, msg.content.replaceAll("\u0000", ""), msg.createdAt]
    );
    return;
  }
  const sk = `${msg.createdAt}#${msg.msgId}`;
  await ddb().send(
    new PutCommand({
      TableName: MESSAGES_TABLE,
      Item: { pk: msg.chatId, sk, ...msg },
    })
  );
}

/**
 * Read up to `limit` most-recent messages for a chat, oldest first.
 */
export async function getMessages(
  chatId: string,
  limit = 50
): Promise<DdbMessage[]> {
  if (inMainDatabase()) {
    const rows = await query<{ id: string; chat_id: string; user_id: string; role: DdbMessage["role"]; content: string; created_at: Date }>(
      "SELECT id, chat_id, user_id, role, content, created_at FROM chat_messages WHERE chat_id = $1 ORDER BY created_at DESC, id DESC LIMIT $2",
      [chatId, limit]
    );
    return rows
      .map((m) => ({ msgId: m.id, chatId: m.chat_id, userId: m.user_id, role: m.role, content: m.content, createdAt: m.created_at.toISOString() }))
      .reverse();
  }
  const res = await ddb().send(
    new QueryCommand({
      TableName: MESSAGES_TABLE,
      KeyConditionExpression: "pk = :chatId",
      ExpressionAttributeValues: { ":chatId": chatId },
      ScanIndexForward: false, // newest first
      Limit: limit,
    })
  );
  const items = (res.Items ?? []) as (DdbMessage & { pk: string; sk: string })[];
  return items
    .map((item) => {
      const rest = { ...item } as Partial<DdbMessage> & { pk?: string; sk?: string };
      delete rest.pk;
      delete rest.sk;
      return rest as DdbMessage;
    })
    .reverse(); // return oldest first
}

/**
 * Delete all messages for a chat (called when a chat is deleted).
 */
export async function deleteMessages(chatId: string) {
  if (inMainDatabase()) {
    await query("DELETE FROM chat_messages WHERE chat_id = $1", [chatId]);
    return;
  }
  const res = await ddb().send(
    new QueryCommand({
      TableName: MESSAGES_TABLE,
      KeyConditionExpression: "pk = :chatId",
      ExpressionAttributeValues: { ":chatId": chatId },
      ProjectionExpression: "pk, sk",
    })
  );
  const items = res.Items ?? [];
  await Promise.all(
    items.map((item) =>
      ddb().send(
        new DeleteCommand({
          TableName: MESSAGES_TABLE,
          Key: { pk: item.pk, sk: item.sk },
        })
      )
    )
  );
}

// ─── Site Analytics ───────────────────────────────────────────────────────────

export type DdbPageView = {
  evtId: string;
  siteId: string;
  path: string;
  userAgent: string;
  createdAt: string;
};

/**
 * Record a page view event for a published site.
 */
export async function putPageView(ev: DdbPageView) {
  if (inMainDatabase()) {
    // Both texts come from the visitor's browser: Postgres refuses the zero character, and neither needs to be long.
    const text = (v: string) => v.replaceAll("\u0000", "").slice(0, 2000);
    await query("INSERT INTO site_page_views (id, site_id, path, user_agent, created_at) VALUES ($1, $2, $3, $4, $5) ON CONFLICT (id) DO NOTHING", [
      ev.evtId, ev.siteId, text(ev.path), text(ev.userAgent), ev.createdAt,
    ]);
    return;
  }
  const sk = `${ev.createdAt}#${ev.evtId}`;
  await ddb().send(
    new PutCommand({
      TableName: ANALYTICS_TABLE,
      Item: { pk: ev.siteId, sk, ...ev },
    })
  );
}

/**
 * Fetch up to `limit` most-recent page views for a site, newest first.
 */
export async function getPageViews(
  siteId: string,
  limit = 200
): Promise<DdbPageView[]> {
  if (inMainDatabase()) {
    const rows = await query<{ id: string; site_id: string; path: string; user_agent: string; created_at: Date }>(
      "SELECT id, site_id, path, user_agent, created_at FROM site_page_views WHERE site_id = $1 ORDER BY created_at DESC, id DESC LIMIT $2",
      [siteId, limit]
    );
    return rows.map((v) => ({ evtId: v.id, siteId: v.site_id, path: v.path, userAgent: v.user_agent, createdAt: v.created_at.toISOString() }));
  }
  const res = await ddb().send(
    new QueryCommand({
      TableName: ANALYTICS_TABLE,
      KeyConditionExpression: "pk = :siteId",
      ExpressionAttributeValues: { ":siteId": siteId },
      ScanIndexForward: false,
      Limit: limit,
    })
  );
  const items = (res.Items ?? []) as (DdbPageView & { pk: string; sk: string })[];
  return items.map((item) => {
    const rest = { ...item } as Partial<DdbPageView> & { pk?: string; sk?: string };
    delete rest.pk;
    delete rest.sk;
    return rest as DdbPageView;
  });
}
