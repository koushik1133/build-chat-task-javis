import { randomUUID } from "crypto";

/**
 * Where an uploaded knowledge file is kept. The key is built here from the workspace id and a random id: the
 * uploaded name only survives as a label of plain letters, so it can never move the file into another folder or
 * bucket (storage resolves `..`, and `%2e%2e`, in a key). The real name is kept in the database.
 */
export function fileStorageKey(dataId: string, fileName: string): string {
  const label = (fileName.split(/[\\/]/).pop() ?? "")
    .replace(/[^A-Za-z0-9._-]+/g, "_")
    .replace(/^[._]+/, "")
    .slice(-80);
  return `${dataId}/${randomUUID()}${label ? `-${label}` : ""}`;
}

/** Only kinds a browser shows as plain data keep their type; anything else is stored as a download. */
export function fileContentType(fileName: string, declared: string): string {
  if (fileName.toLowerCase().endsWith(".pdf")) return "application/pdf";
  const d = declared.split(";")[0].trim().toLowerCase();
  return ["text/plain", "text/markdown", "text/csv", "application/json"].includes(d) ? d : "application/octet-stream";
}

/** True when a stored key is one of this workspace's own files (older rows were keyed on the uploaded name). */
export function isOwnFileKey(dataId: string, key: string): boolean {
  const parts = key.split("/");
  return parts.length === 2 && parts[0] === dataId && !/^(\.|%2e){1,2}$/i.test(parts[1]);
}
