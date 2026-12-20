import { pool } from '../../db/pool.js';
import type { CurrentSession } from '../../middleware/session.js';
import type { TripPlan } from '../planning/planTypes.js';
import type { EvalEvent, Transcript } from '../../agent/orchestrator.js';
import type { AgentState, StepRecord } from '../../agent/tools.js';

/**
 * Stores a manual plan as a workflow awaiting the user's confirmation, so the
 * confirm step uses the server's own plan rather than data sent back by the
 * browser. Older unconfirmed manual plans of the same session are replaced.
 */
export async function saveManualPlanWorkflow(
  session: CurrentSession,
  plan: TripPlan,
): Promise<string> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(
      `DELETE FROM workflow_states
        WHERE session_id = $1 AND workflow_type = 'manual_planning'
          AND status = 'awaiting_confirmation'`,
      [session.id],
    );
    const { rows } = await client.query<{ id: string }>(
      `INSERT INTO workflow_states (session_id, user_id, workflow_type, status, plan_data)
       VALUES ($1, $2, 'manual_planning', 'awaiting_confirmation', $3) RETURNING id`,
      [session.id, session.userId, JSON.stringify(plan)],
    );
    await client.query('COMMIT');
    return rows[0]!.id;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

// ---------------------------------------------------------------- AI planning workflows

/** What an AI planning workflow keeps between requests (execution_data). */
export interface AgentExecution {
  steps: StepRecord[];
  agent: AgentState & { transcript?: Transcript };
  timeZone: string;
  retries: number;
  faultsUsed: string[];
  clarification: {
    question: string;
    candidates: { ref: string; placeId: string; name: string; address: string }[];
  } | null;
  error: {
    code: string;
    message: string;
    retryable: boolean;
    limit?: { service: 'google_maps' | 'openai'; sku: string };
  } | null;
}

export interface AgentWorkflowRow {
  id: string;
  status: string;
  workflow_type: string;
  input_text: string | null;
  model: string | null;
  plan_data: TripPlan | null;
  execution_data: AgentExecution;
  clarifications: { question: string; answer: string; candidateRef: string | null }[];
  error_code: string | null;
  created_at: Date;
  updated_at: Date;
}

const OWNER = '(session_id = $1 OR user_id = $2)';

export async function createAgentWorkflow(
  session: CurrentSession,
  input: { text: string; model: string; promptVersion: string; execution: AgentExecution },
): Promise<AgentWorkflowRow> {
  const { rows } = await pool.query<AgentWorkflowRow>(
    `INSERT INTO workflow_states (session_id, user_id, workflow_type, status, prompt_version,
                                  model, input_text, execution_data)
     VALUES ($1, $2, 'trip_planning', 'processing', $3, $4, $5, $6) RETURNING *`,
    [
      session.id,
      session.userId,
      input.promptVersion,
      input.model,
      input.text,
      JSON.stringify(input.execution),
    ],
  );
  return rows[0]!;
}

/** Loads a workflow the caller owns (their session or their account); null otherwise. */
export async function getAgentWorkflow(
  session: CurrentSession,
  id: string,
): Promise<AgentWorkflowRow | null> {
  const { rows } = await pool.query<AgentWorkflowRow>(
    `SELECT * FROM workflow_states WHERE id = $3 AND ${OWNER}`,
    [session.id, session.userId, id],
  );
  return rows[0] ?? null;
}

/**
 * Moves a workflow to `processing` only if it is still in one of the expected
 * states. Two simultaneous clicks cannot start two runs.
 */
export async function claimAgentWorkflow(
  session: CurrentSession,
  id: string,
  from: string[],
  changes: {
    execution: AgentExecution;
    clarification?: AgentWorkflowRow['clarifications'][number];
  },
): Promise<AgentWorkflowRow | null> {
  const { rows } = await pool.query<AgentWorkflowRow>(
    `UPDATE workflow_states
        SET status = 'processing', error_code = NULL, execution_data = $4,
            clarifications = clarifications || $5::jsonb, updated_at = now()
      WHERE id = $3 AND ${OWNER} AND workflow_type = 'trip_planning' AND status = ANY($6)
      RETURNING *`,
    [
      session.id,
      session.userId,
      id,
      JSON.stringify(changes.execution),
      JSON.stringify(changes.clarification ? [changes.clarification] : []),
      from,
    ],
  );
  return rows[0] ?? null;
}

/** Saves progress while a run is in flight (steps, places, transcript). */
export async function saveAgentProgress(
  id: string,
  execution: AgentExecution,
  currentStep: string | null,
): Promise<void> {
  await pool.query(
    `UPDATE workflow_states SET execution_data = $2, current_step = $3, updated_at = now()
      WHERE id = $1 AND status = 'processing'`,
    [id, JSON.stringify(execution), currentStep],
  );
}

/** Stores the result of a run, or of a deterministic adjustment. */
export async function finishAgentWorkflow(
  id: string,
  result: {
    status: 'awaiting_confirmation' | 'awaiting_clarification' | 'failed';
    execution: AgentExecution;
    plan: TripPlan | null;
    errorCode: string | null;
  },
): Promise<void> {
  await pool.query(
    `UPDATE workflow_states
        SET status = $2, execution_data = $3, plan_data = $4, error_code = $5,
            current_step = NULL, updated_at = now()
      WHERE id = $1`,
    [
      id,
      result.status,
      JSON.stringify(result.execution),
      result.plan ? JSON.stringify(result.plan) : null,
      result.errorCode,
    ],
  );
}

/** Replaces the plan of a workflow that is waiting for confirmation (user adjustments). */
export async function replaceAgentPlan(
  session: CurrentSession,
  id: string,
  plan: TripPlan,
): Promise<boolean> {
  const { rowCount } = await pool.query(
    `UPDATE workflow_states SET plan_data = $4, updated_at = now()
      WHERE id = $3 AND ${OWNER} AND status = 'awaiting_confirmation'`,
    [session.id, session.userId, id, JSON.stringify(plan)],
  );
  return rowCount === 1;
}

/**
 * One evaluation event (ARCHITECTURE §6): no user ID, no text, no coordinates.
 * Source of the measured latency and cost figures (DL-05).
 */
export async function insertEvalEvent(
  workflowId: string,
  promptVersion: string,
  e: EvalEvent,
): Promise<void> {
  await pool.query(
    `INSERT INTO evaluation_events (workflow_id, event_type, prompt_version, model, tool_name,
                                    success, error_code, latency_ms, input_tokens, output_tokens,
                                    est_cost_usd)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
    [
      workflowId,
      e.type,
      promptVersion,
      e.model ?? null,
      e.tool ?? null,
      e.success,
      e.errorCode ?? null,
      e.latencyMs !== undefined ? Math.max(0, Math.round(e.latencyMs)) : null,
      e.usage?.inputTokens ?? null,
      e.usage?.outputTokens ?? null,
      e.costUsd ?? null,
    ],
  );
}
