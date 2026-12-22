-- Phase 15: agent and automation runs use the access of the people who made them.
--
-- `created_by` / `edited_by` record who a stored agent, automation, trigger, swarm or eval answers to (comma-joined
-- user ids, `api_key:<id>` or `system`). `acting_for` records who started a run. NULL = a row from before this change
-- (src/lib/agents/authority.ts says what such a row may do). No backfill. Idempotent; run each statement alone.

ALTER TABLE agents ADD COLUMN IF NOT EXISTS created_by TEXT;

ALTER TABLE agents ADD COLUMN IF NOT EXISTS edited_by TEXT;

ALTER TABLE automations ADD COLUMN IF NOT EXISTS created_by TEXT;

ALTER TABLE automations ADD COLUMN IF NOT EXISTS edited_by TEXT;

ALTER TABLE agent_triggers ADD COLUMN IF NOT EXISTS edited_by TEXT;

ALTER TABLE agent_swarms ADD COLUMN IF NOT EXISTS edited_by TEXT;

ALTER TABLE agent_evals ADD COLUMN IF NOT EXISTS edited_by TEXT;

ALTER TABLE agent_runs ADD COLUMN IF NOT EXISTS acting_for TEXT;

ALTER TABLE automation_runs ADD COLUMN IF NOT EXISTS acting_for TEXT;

ALTER TABLE agent_eval_runs ADD COLUMN IF NOT EXISTS acting_for TEXT;
