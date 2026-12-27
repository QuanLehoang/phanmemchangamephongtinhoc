import { badRequest, conflict, forbidden, json, noContent, notFound, readJson } from './http';
import { logActivityStatement } from './core';
import type { AuthUser, Ctx, ScreenIdentity } from './types';
import { nowIso, numberField, stringField } from './util';

interface ScreenSessionRow {
  id: string; computer_id: string; hostname: string; room: string | null; teacher: string;
  mode: string; status: string; created_at: string; expires_at: string;
}

const SESSION_SELECT = 'SELECT s.id,s.computer_id,c.hostname,c.room,u.username AS teacher,s.mode,s.status,s.created_at,s.expires_at FROM screen_sessions s JOIN computers c ON c.id=s.computer_id JOIN users u ON u.id=s.teacher_id';

const SESSION_TTL_MS = 30 * 60 * 1000;

export async function listScreenSessions({ env }: Ctx, user: AuthUser): Promise<Response> {
  const { results } = await env.DB.prepare(`${SESSION_SELECT} WHERE s.teacher_id=? AND s.status IN ('pending','active') AND julianday(s.expires_at)>julianday(?) ORDER BY s.created_at DESC`)
    .bind(user.id, nowIso()).all<ScreenSessionRow>();
  return json(results);
}

export async function createScreenSession({ req, env }: Ctx, user: AuthUser): Promise<Response> {
  const input = await readJson<{ computer_id?: unknown; mode?: unknown }>(req);
  const computerId = stringField(input.computer_id);
  const mode = stringField(input.mode);
  if (mode !== 'view' && mode !== 'control') throw badRequest('Chế độ chia sẻ không hợp lệ');
  const db = env.DB;
  const computer = await db.prepare('SELECT hostname FROM computers WHERE id=?').bind(computerId).first<{ hostname: string }>();
  if (!computer) throw notFound();
  const created = nowIso();
  const occupied = await db.prepare("SELECT count(*) AS total FROM screen_sessions WHERE computer_id=? AND teacher_id<>? AND status IN ('pending','active') AND julianday(expires_at)>julianday(?)")
    .bind(computerId, user.id, created).first<{ total: number }>();
  if ((occupied?.total ?? 0) > 0) throw conflict('Máy đang có phiên chia sẻ do giáo viên khác tạo');
  const id = crypto.randomUUID();
  const expiresAt = new Date(Date.now() + SESSION_TTL_MS).toISOString();
  await db.batch([
    db.prepare("UPDATE screen_sessions SET status='ended',ended_at=? WHERE computer_id=? AND status IN ('pending','active')").bind(created, computerId),
    db.prepare("DELETE FROM screen_commands WHERE session_id IN (SELECT id FROM screen_sessions WHERE status='ended' OR julianday(expires_at)<=julianday(?))").bind(created),
    db.prepare("INSERT INTO screen_sessions(id,computer_id,teacher_id,mode,status,created_at,expires_at) VALUES(?,?,?,?,'pending',?,?)").bind(id, computerId, user.id, mode, created, expiresAt),
    logActivityStatement(db, user.username, 'screen_session_requested', computerId),
  ]);
  const row = await db.prepare(`${SESSION_SELECT} WHERE s.id=?`).bind(id).first<ScreenSessionRow>();
  if (!row) throw notFound();
  return json(row, 201);
}

export async function endScreenSession({ env, params }: Ctx, user: AuthUser): Promise<Response> {
  const result = await env.DB.prepare("UPDATE screen_sessions SET status='ended',ended_at=? WHERE id=? AND teacher_id=? AND status IN ('pending','active')")
    .bind(nowIso(), params.id, user.id).run();
  if ((result.meta?.changes ?? 0) !== 1) throw notFound();
  await env.DB.prepare('DELETE FROM screen_commands WHERE session_id=?').bind(params.id).run();
  return noContent();
}

export async function getScreenFrame({ env, params }: Ctx, user: AuthUser): Promise<Response> {
  const session = await env.DB.prepare("SELECT id FROM screen_sessions WHERE teacher_id=? AND computer_id=? AND status='active' AND julianday(expires_at)>julianday(?) ORDER BY created_at DESC LIMIT 1")
    .bind(user.id, params.computer_id, nowIso()).first<{ id: string }>();
  if (!session) throw notFound();
  const frame = await env.DB.prepare('SELECT jpeg, captured_at FROM screen_frames WHERE session_id=?').bind(session.id).first<{ jpeg: number[] | ArrayBuffer | Uint8Array; captured_at: string }>();
  if (!frame) throw notFound();
  const captured = new Date(frame.captured_at).getTime();
  if (!Number.isFinite(captured) || Date.now() - captured > 10_000) throw notFound();
  const bytes = frame.jpeg instanceof Uint8Array ? frame.jpeg : frame.jpeg instanceof ArrayBuffer ? new Uint8Array(frame.jpeg) : new Uint8Array(frame.jpeg);
  return new Response(bytes, { status: 200, headers: { 'content-type': 'image/jpeg', 'cache-control': 'no-store' } });
}

const CONTROL_KEYS = ['ENTER', 'ESC', 'TAB', 'SPACE', 'UP', 'DOWN', 'LEFT', 'RIGHT', 'BACKSPACE', 'CTRL', 'ALT', 'SHIFT'];

function validateCommand(command: Record<string, unknown>): void {
  const kind = stringField(command.kind);
  const x = numberField(command.x);
  const y = numberField(command.y);
  const delta = numberField(command.delta);
  switch (kind) {
    case 'move':
      if (x === null || y === null || x < 0 || y < 0 || x > 10000 || y > 10000) throw badRequest('Tọa độ điều khiển không hợp lệ');
      return;
    case 'click':
      if (command.button !== 'left' && command.button !== 'right') throw badRequest('Nút chuột không hợp lệ');
      return;
    case 'key':
      if (typeof command.key !== 'string' || !CONTROL_KEYS.includes(command.key)) throw badRequest('Phím điều khiển không được hỗ trợ');
      return;
    case 'scroll':
      if (delta === null || Math.abs(delta) > 1200) throw badRequest('Lệnh cuộn không hợp lệ');
      return;
    default:
      throw badRequest('Loại lệnh điều khiển không hợp lệ');
  }
}

export async function sendScreenControl({ req, env, params }: Ctx, user: AuthUser): Promise<Response> {
  const command = await readJson<Record<string, unknown>>(req);
  validateCommand(command);
  const active = await env.DB.prepare("SELECT count(*) AS total FROM screen_sessions WHERE id=? AND teacher_id=? AND mode='control' AND status='active' AND julianday(expires_at)>julianday(?)")
    .bind(params.id, user.id, nowIso()).first<{ total: number }>();
  if ((active?.total ?? 0) === 0) throw conflict('Phiên điều khiển chưa được học sinh cấp quyền');
  const id = crypto.randomUUID();
  await env.DB.prepare('INSERT INTO screen_commands(id,session_id,command_json) VALUES(?,?,?)').bind(id, params.id, JSON.stringify(command)).run();
  return json({ id }, 202);
}

export async function agentScreenSessions({ env }: Ctx, client: ScreenIdentity): Promise<Response> {
  const { results } = await env.DB.prepare(`${SESSION_SELECT} WHERE s.computer_id=? AND s.status IN ('pending','active') AND julianday(s.expires_at)>julianday(?) ORDER BY s.created_at DESC`)
    .bind(client.computer_id, nowIso()).all<ScreenSessionRow>();
  return json(results);
}

export async function agentScreenDecision({ req, env }: Ctx, client: ScreenIdentity): Promise<Response> {
  const input = await readJson<{ session_id?: unknown; accepted?: unknown }>(req);
  const sessionId = stringField(input.session_id);
  const accepted = input.accepted === true;
  const status = accepted ? 'active' : 'denied';
  const now = nowIso();
  const result = await env.DB.prepare("UPDATE screen_sessions SET status=?,ended_at=CASE WHEN ?='denied' THEN ? ELSE ended_at END WHERE id=? AND computer_id=? AND status='pending' AND julianday(expires_at)>julianday(?)")
    .bind(status, status, now, sessionId, client.computer_id, now).run();
  if ((result.meta?.changes ?? 0) !== 1) throw conflict('Yêu cầu chia sẻ đã hết hạn hoặc được xử lý');
  return noContent();
}

export async function agentScreenFrame({ req, env, params }: Ctx, client: ScreenIdentity): Promise<Response> {
  const body = new Uint8Array(await req.arrayBuffer());
  if (body.length < 4 || body.length > 750_000 || body[0] !== 0xff || body[1] !== 0xd8) throw badRequest('Khung màn hình JPEG không hợp lệ');
  const allowed = await env.DB.prepare("SELECT count(*) AS total FROM screen_sessions WHERE id=? AND computer_id=? AND status='active' AND julianday(expires_at)>julianday(?)")
    .bind(params.session_id, client.computer_id, nowIso()).first<{ total: number }>();
  if ((allowed?.total ?? 0) === 0) throw forbidden();
  const staleBefore = new Date(Date.now() - 15_000).toISOString();
  await env.DB.batch([
    env.DB.prepare('DELETE FROM screen_frames WHERE computer_id=? OR julianday(captured_at)<julianday(?)').bind(client.computer_id, staleBefore),
    env.DB.prepare('INSERT OR REPLACE INTO screen_frames(session_id,computer_id,jpeg,captured_at) VALUES(?,?,?,?)').bind(params.session_id, client.computer_id, body, nowIso()),
  ]);
  return noContent();
}

interface CommandRow { id: string; command_json: string }

export async function agentScreenCommands({ env, params }: Ctx, client: ScreenIdentity): Promise<Response> {
  const db = env.DB;
  const active = await db.prepare("SELECT count(*) AS total FROM screen_sessions WHERE id=? AND computer_id=? AND mode='control' AND status='active' AND julianday(expires_at)>julianday(?)")
    .bind(params.session_id, client.computer_id, nowIso()).first<{ total: number }>();
  if ((active?.total ?? 0) === 0) throw conflict('Phiên điều khiển không còn hiệu lực');
  const { results } = await db.prepare('SELECT id,command_json FROM screen_commands WHERE session_id=? AND delivered_at IS NULL ORDER BY created_at LIMIT 50')
    .bind(params.session_id).all<CommandRow>();
  const commands = results.map(row => ({ id: row.id, command: JSON.parse(row.command_json) as unknown }));
  if (commands.length > 0) {
    const now = nowIso();
    await db.batch(results.map(row => db.prepare('UPDATE screen_commands SET delivered_at=? WHERE id=? AND delivered_at IS NULL').bind(now, row.id)));
  }
  return json(commands);
}
