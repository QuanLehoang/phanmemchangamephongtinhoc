import { badRequest, conflict, json, noContent, notFound, readJson } from './http';
import { requireManager } from './core';
import type { AgentIdentity, AuthUser, Ctx } from './types';
import { charLength, nowIso, numberField, stringField } from './util';
import { newId } from './crypto';

/**
 * Remote tasks — #3 chạy lệnh từ xa & #4 đọc cây thư mục máy học sinh.
 * Giáo viên/Admin tạo task; Agent kéo task đang chờ, thực thi, báo kết quả.
 * Mọi thao tác được ghi activity_log để truy vết.
 */

interface TaskRow {
  id: string;
  computer_id: string;
  kind: 'command' | 'list_dir';
  payload: string;
  status: 'pending' | 'running' | 'done' | 'failed' | 'denied' | 'cancelled';
  result: string | null;
  exit_code: number | null;
  created_by: string;
  created_at: string;
  completed_at: string | null;
}

function taskToJson(row: TaskRow): Record<string, unknown> {
  let payload: unknown = {};
  try { payload = JSON.parse(row.payload) } catch { /* keep empty */ }
  let result: unknown = null;
  if (row.result !== null) { try { result = JSON.parse(row.result) } catch { result = row.result } }
  return {
    id: row.id, computer_id: row.computer_id, kind: row.kind, payload, status: row.status,
    result, exit_code: row.exit_code, created_by: row.created_by,
    created_at: row.created_at, completed_at: row.completed_at,
  };
}

const MAX_COMMAND_LENGTH = 4000;
const MAX_TASKS_PER_COMPUTER = 200;

function validateInput(kind: string, payload: Record<string, unknown>): Record<string, unknown> {
  if (kind === 'command') {
    const command = stringField(payload.command);
    if (charLength(command) < 1 || charLength(command) > MAX_COMMAND_LENGTH) {
      throw badRequest(`Lệnh phải dài từ 1 đến ${MAX_COMMAND_LENGTH} ký tự`);
    }
    return { command };
  }
  if (kind === 'list_dir') {
    const path = stringField(payload.path);
    if (charLength(path) < 1 || charLength(path) > 1024) throw badRequest('Đường dẫn thư mục không hợp lệ');
    return { path };
  }
  throw badRequest('Loại task không hợp lệ (command hoặc list_dir)');
}

async function assertComputer(env: Ctx['env'], id: string): Promise<string> {
  const row = await env.DB.prepare('SELECT hostname FROM computers WHERE id=?').bind(id).first<{ hostname: string }>();
  if (!row) throw notFound();
  return row.hostname;
}

export async function createTask({ req, env, params }: Ctx, user: AuthUser): Promise<Response> {
  requireManager(user);
  const input = await readJson<{ kind?: unknown; payload?: unknown }>(req);
  const kind = stringField(input.kind);
  const rawPayload = (input.payload && typeof input.payload === 'object' ? input.payload as Record<string, unknown> : {});
  const payload = validateInput(kind, rawPayload);
  const hostname = await assertComputer(env, params.id);

  const pending = await env.DB.prepare("SELECT count(*) AS n FROM remote_tasks WHERE computer_id=? AND status='pending'").bind(params.id).first<{ n: number }>();
  if ((pending?.n ?? 0) >= 10) throw conflict('Máy này đang có quá 10 lệnh chờ xử lý');

  const id = newId();
  await env.DB.batch([
    env.DB.prepare('INSERT INTO remote_tasks(id,computer_id,kind,payload,status,created_by,created_at) VALUES(?,?,?,?,?,?,?)')
      .bind(id, params.id, kind, JSON.stringify(payload), 'pending', user.username, nowIso()),
    env.DB.prepare("INSERT INTO activity_log(actor,action,subject) VALUES(?,'remote_task_created',?)")
      .bind(user.username, `${hostname}: ${kind}`),
  ]);
  const row = await env.DB.prepare('SELECT * FROM remote_tasks WHERE id=?').bind(id).first<TaskRow>();
  return json(taskToJson(row!), 201, { 'cache-control': 'no-store' });
}

export async function listTasks({ env, params, url }: Ctx, user: AuthUser): Promise<Response> {
  requireManager(user);
  await assertComputer(env, params.id);
  const requested = Number(url.searchParams.get('limit') ?? '50');
  const limit = Math.min(Math.max(Number.isFinite(requested) ? requested : 50, 1), MAX_TASKS_PER_COMPUTER);
  const rows = await env.DB.prepare('SELECT * FROM remote_tasks WHERE computer_id=? ORDER BY created_at DESC LIMIT ?')
    .bind(params.id, limit).all<TaskRow>();
  return json(rows.results.map(taskToJson));
}

export async function cancelTask({ env, params }: Ctx, user: AuthUser): Promise<Response> {
  requireManager(user);
  await assertComputer(env, params.id);
  const row = await env.DB.prepare('SELECT * FROM remote_tasks WHERE id=? AND computer_id=?')
    .bind(params.task_id, params.id).first<TaskRow>();
  if (!row) throw notFound();
  if (row.status !== 'pending') throw conflict('Chỉ hủy được lệnh đang chờ');
  await env.DB.prepare("UPDATE remote_tasks SET status='cancelled', completed_at=? WHERE id=?").bind(nowIso(), row.id).run();
  return noContent();
}

export async function agentTasks({ env }: Ctx, agent: AgentIdentity): Promise<Response> {
  const rows = await env.DB.prepare("SELECT * FROM remote_tasks WHERE computer_id=? AND status='pending' ORDER BY created_at LIMIT 5")
    .bind(agent.computer_id).all<TaskRow>();
  if (rows.results.length > 0) {
    await env.DB.prepare("UPDATE remote_tasks SET status='running' WHERE status='pending' AND computer_id=?")
      .bind(agent.computer_id).run();
  }
  return json(rows.results.map(taskToJson), 200, { 'cache-control': 'no-store' });
}

export async function agentTaskResult({ req, env, params }: Ctx, agent: AgentIdentity): Promise<Response> {
  const input = await readJson<{ status?: unknown; result?: unknown; exit_code?: unknown }>(req);
  const row = await env.DB.prepare('SELECT * FROM remote_tasks WHERE id=? AND computer_id=?')
    .bind(params.id, agent.computer_id).first<TaskRow>();
  if (!row) throw notFound();
  const status = stringField(input.status);
  if (!['done', 'failed', 'denied'].includes(status)) throw badRequest('Kết quả task không hợp lệ');
  const result = input.result !== undefined ? JSON.stringify(input.result) : null;
  const exitCode = numberField(input.exit_code);
  await env.DB.batch([
    env.DB.prepare('UPDATE remote_tasks SET status=?, result=?, exit_code=?, completed_at=? WHERE id=?')
      .bind(status, result, exitCode, nowIso(), row.id),
    env.DB.prepare("INSERT INTO activity_log(actor,action,subject) VALUES('system','remote_task_finished',?)")
      .bind(`${row.kind}:${row.id.slice(0, 8)} → ${status}`),
  ]);
  return noContent();
}
