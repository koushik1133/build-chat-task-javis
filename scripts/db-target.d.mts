import type { ClientConfig } from "pg";

type Env = Record<string, string | undefined>;
export function loadEnvFile(file: string, env?: Env): string;
export function databaseTarget(env?: Env): { host: string; kind: string; plain: boolean; local: boolean; config: () => Promise<ClientConfig> } | null;
