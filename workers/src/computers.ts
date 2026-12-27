import { requireInstallationAdmin, requireManager } from './core';
import { isHex, newId, newToken, sha256Hex } from './crypto';
import { badRequest, conflict, isUniqueError, json, noContent, notFound, readJson } from './http';
import type { AuthUser, Ctx } from './types';
import { charLength, nowIso, numberField, parseDate, stringField, trimOrNull } from './util';

interface ComputerRow {
  id: string; hostname: string; ip_address: string | null; windows_user: string | null; operating_system: string | null;
  cpu: string | null; memory_gb: number | null; disk_gb: number | null; room: string | null; status: string;
  last_seen: string | null; last_inventory_at: string | null; policy_status: string;
}

const COMPUTER_COLUMNS = 'id, hostname, ip_address, windows_user, operating_system, cpu, memory_gb, disk_gb, room, status, last_seen, last_inventory_at, policy_status';

function mapComputer(row: ComputerRow) {
  return {
    id: row.id, hostname: row.hostname, ip_address: row.ip_address, windows_user: row.windows_user,
    operating_system: row.operating_system, cpu: row.cpu, memory_gb: row.memory_gb, disk_gb: row.disk_gb,
    room: row.room, status: row.status === 'online' ? 'online' : 'offline',
    last_seen: parseDate(row.last_seen), last_inventory_at: parseDate(row.last_inventory_at), policy_status: row.policy_status,
  };
}

async function findComputer(db: D1Database, id: string) {
  const row = await db.prepare(`SELECT ${COMPUTER_COLUMNS} FROM computers WHERE id=?`).bind(id).first<ComputerRow>();
  return row ? mapComputer(row) : null;
}

export async function listComputers({ env }: Ctx): Promise<Response> {
  const { results } = await env.DB.prepare(`SELECT ${COMPUTER_COLUMNS} FROM computers ORDER BY hostname`).all<ComputerRow>();
  return json(results.map(mapComputer));
}

export async function getComputer({ env, params }: Ctx): Promise<Response> {
  const computer = await findComputer(env.DB, params.id);
  if (!computer) throw notFound();
  return json(computer);
}

export async function createComputer({ req, env }: Ctx, user: AuthUser): Promise<Response> {
  requireManager(user);
  const input = await readJson<Record<string, unknown>>(req);
  const hostname = stringField(input.hostname).trim();
  if (hostname.length === 0 || hostname.length > 128) throw badRequest('hostname must be 1–128 characters');
  const room = trimOrNull(input.room);
  if (room) {
    const exists = await env.DB.prepare('SELECT 1 AS x FROM rooms WHERE name=? COLLATE NOCASE').bind(room).first();
    if (!exists) throw badRequest('Phòng máy không tồn tại');
  }
  const id = newId();
  try {
    await env.DB.batch([
      env.DB.prepare("INSERT INTO computers(id,hostname,ip_address,windows_user,operating_system,cpu,memory_gb,disk_gb,room,status,policy_status) VALUES(?,?,?,?,?,?,?,?,?,'offline','not_assigned')")
        .bind(id, hostname, trimOrNull(input.ip_address), trimOrNull(input.windows_user), trimOrNull(input.operating_system), trimOrNull(input.cpu), numberField(input.memory_gb), numberField(input.disk_gb), room),
      env.DB.prepare("INSERT INTO activity_log(action,subject) VALUES('computer_added',?)").bind(hostname),
    ]);
  } catch (error) {
    if (isUniqueError(error, 'computers.hostname')) throw conflict('Tên máy tính đã được đăng ký');
    throw error;
  }
  return json(await findComputer(env.DB, id), 201);
}

export async function removeComputer({ env, params }: Ctx, user: AuthUser): Promise<Response> {
  requireManager(user);
  const row = await env.DB.prepare('SELECT hostname FROM computers WHERE id=?').bind(params.id).first<{ hostname: string }>();
  if (!row) throw notFound();
  await env.DB.batch([
    env.DB.prepare('DELETE FROM computers WHERE id=?').bind(params.id),
    env.DB.prepare("INSERT INTO activity_log(action,subject) VALUES('computer_removed',?)").bind(row.hostname),
  ]);
  return noContent();
}

export async function updateComputerRoom({ req, env, params }: Ctx, user: AuthUser): Promise<Response> {
  requireManager(user);
  const input = await readJson<{ room?: unknown }>(req);
  const room = trimOrNull(input.room);
  if (room) {
    const exists = await env.DB.prepare('SELECT 1 AS x FROM rooms WHERE name=? COLLATE NOCASE').bind(room).first();
    if (!exists) throw badRequest('Phòng máy không tồn tại');
  }
  const row = await env.DB.prepare('SELECT hostname FROM computers WHERE id=?').bind(params.id).first<{ hostname: string }>();
  if (!row) throw notFound();
  await env.DB.batch([
    env.DB.prepare('UPDATE computers SET room=? WHERE id=?').bind(room, params.id),
    env.DB.prepare("INSERT INTO activity_log(action,subject) VALUES('computer_room_updated',?)").bind(row.hostname),
  ]);
  return json(await findComputer(env.DB, params.id));
}

export async function listRooms({ env }: Ctx): Promise<Response> {
  const { results } = await env.DB.prepare(
    'SELECT r.id AS id, r.name AS name, count(c.id) AS computer_count FROM rooms r LEFT JOIN computers c ON c.room=r.name COLLATE NOCASE GROUP BY r.id,r.name ORDER BY r.name COLLATE NOCASE',
  ).all<{ id: string; name: string; computer_count: number }>();
  return json(results.map(row => ({ id: row.id, name: row.name, computer_count: row.computer_count, join_code: null })));
}

async function freshJoinCode(db: D1Database, excludeRoomId?: string): Promise<{ code: string; hash: string }> {
  for (;;) {
    const value = crypto.getRandomValues(new Uint32Array(2));
    const code = ((value[0] * 2 ** 32 + value[1]) % 10_000_000_000).toString().padStart(10, '0');
    const hash = await sha256Hex(code);
    const taken = excludeRoomId
      ? await db.prepare('SELECT 1 AS x FROM rooms WHERE join_code_hash=? AND id<>?').bind(hash, excludeRoomId).first()
      : await db.prepare('SELECT 1 AS x FROM rooms WHERE join_code_hash=?').bind(hash).first();
    if (!taken) return { code, hash };
  }
}

export async function createRoom({ req, env }: Ctx, user: AuthUser): Promise<Response> {
  requireManager(user);
  const input = await readJson<{ name?: unknown }>(req);
  const name = stringField(input.name).trim();
  if (name.length === 0 || charLength(name) > 80) throw badRequest('Tên phòng phải có từ 1 đến 80 ký tự');
  const id = newId();
  const { code, hash } = await freshJoinCode(env.DB);
  try {
    await env.DB.batch([
      env.DB.prepare('INSERT INTO rooms(id,name,join_code_hash) VALUES(?,?,?)').bind(id, name, hash),
      env.DB.prepare("INSERT INTO activity_log(action,subject) VALUES('room_added',?)").bind(name),
    ]);
  } catch (error) {
    if (isUniqueError(error, 'rooms.name')) throw conflict('Tên phòng máy đã tồn tại');
    throw error;
  }
  return json({ id, name, computer_count: 0, join_code: code }, 201);
}

export async function rotateRoomCode({ env, params }: Ctx, user: AuthUser): Promise<Response> {
  requireManager(user);
  const room = await env.DB.prepare('SELECT name FROM rooms WHERE id=?').bind(params.id).first<{ name: string }>();
  if (!room) throw notFound();
  const { code, hash } = await freshJoinCode(env.DB, params.id);
  await env.DB.batch([
    env.DB.prepare('UPDATE rooms SET join_code_hash=? WHERE id=?').bind(hash, params.id),
    env.DB.prepare("INSERT INTO activity_log(action,subject) VALUES('room_join_code_rotated',?)").bind(room.name),
  ]);
  return json({ join_code: code });
}

export async function removeRoom({ env, params }: Ctx, user: AuthUser): Promise<Response> {
  requireManager(user);
  const room = await env.DB.prepare('SELECT name FROM rooms WHERE id=?').bind(params.id).first<{ name: string }>();
  if (!room) throw notFound();
  await env.DB.batch([
    env.DB.prepare('UPDATE computers SET room=NULL WHERE room=? COLLATE NOCASE').bind(room.name),
    env.DB.prepare('DELETE FROM rooms WHERE id=?').bind(params.id),
    env.DB.prepare("INSERT INTO activity_log(action,subject) VALUES('room_removed',?)").bind(room.name),
  ]);
  return noContent();
}

async function replaceInstallationTokens(db: D1Database, computerId: string): Promise<{ agent_token: string; screen_token: string; statements: D1PreparedStatement[] }> {
  const agentToken = newToken();
  const screenToken = newToken();
  const statements = [
    db.prepare("INSERT INTO agent_tokens(computer_id,token_hash) VALUES(?,?) ON CONFLICT(computer_id) DO UPDATE SET token_hash=excluded.token_hash,created_at=datetime('now')").bind(computerId, await sha256Hex(agentToken)),
    db.prepare("INSERT INTO screen_tokens(computer_id,token_hash) VALUES(?,?) ON CONFLICT(computer_id) DO UPDATE SET token_hash=excluded.token_hash,created_at=datetime('now')").bind(computerId, await sha256Hex(screenToken)),
  ];
  return { agent_token: agentToken, screen_token: screenToken, statements };
}

async function replaceDeviceCode(db: D1Database, computerId: string): Promise<{ code: string; statement: D1PreparedStatement }> {
  const code = newToken();
  const statement = db.prepare("INSERT INTO student_device_tokens(computer_id,token_hash) VALUES(?,?) ON CONFLICT(computer_id) DO UPDATE SET token_hash=excluded.token_hash,created_at=datetime('now')")
    .bind(computerId, await sha256Hex(code));
  return { code, statement };
}

export async function issueAgentToken({ env, params }: Ctx, user: AuthUser): Promise<Response> {
  requireInstallationAdmin(user);
  const row = await env.DB.prepare('SELECT hostname FROM computers WHERE id=?').bind(params.id).first<{ hostname: string }>();
  if (!row) throw notFound();
  const tokens = await replaceInstallationTokens(env.DB, params.id);
  await env.DB.batch([
    ...tokens.statements,
    env.DB.prepare("INSERT INTO activity_log(actor,action,subject) VALUES(?,'agent_token_issued',?)").bind(user.username, row.hostname),
  ]);
  return json({ token: tokens.agent_token, screen_token: tokens.screen_token });
}

async function issueDeviceCodeFor(env: Ctx['env'], computerId: string, user: AuthUser): Promise<string> {
  const row = await env.DB.prepare('SELECT hostname FROM computers WHERE id=?').bind(computerId).first<{ hostname: string }>();
  if (!row) throw notFound();
  const device = await replaceDeviceCode(env.DB, computerId);
  await env.DB.batch([
    device.statement,
    env.DB.prepare("INSERT INTO activity_log(actor,action,subject) VALUES(?,'student_token_issued',?)").bind(user.username, row.hostname),
  ]);
  return device.code;
}

export async function issueStudentToken(ctx: Ctx, user: AuthUser): Promise<Response> {
  requireManager(user);
  return json({ student_token: await issueDeviceCodeFor(ctx.env, ctx.params.id, user) });
}

export async function issueDeviceCode(ctx: Ctx, user: AuthUser): Promise<Response> {
  requireManager(user);
  const device_code = await issueDeviceCodeFor(ctx.env, ctx.params.id, user);
  return json({ device_code }, 200, { 'cache-control': 'no-store' });
}

export async function provisionDevice({ req, env }: Ctx, user: AuthUser): Promise<Response> {
  requireInstallationAdmin(user);
  const input = await readJson<{ device_code?: unknown; hostname?: unknown }>(req);
  const code = stringField(input.device_code).trim();
  const hostname = stringField(input.hostname).trim();
  const invalid = () => badRequest('Mã máy trạm không hợp lệ, đã được cấp lại hoặc thuộc máy Windows khác.');
  if (!isHex(code, 64)) throw invalid();
  const row = await env.DB.prepare('SELECT c.id AS id, c.hostname AS hostname FROM student_device_tokens t JOIN computers c ON c.id=t.computer_id WHERE t.token_hash=? AND c.hostname=? COLLATE NOCASE')
    .bind(await sha256Hex(code), hostname).first<{ id: string; hostname: string }>();
  if (!row) throw invalid();
  const tokens = await replaceInstallationTokens(env.DB, row.id);
  await env.DB.batch([
    ...tokens.statements,
    env.DB.prepare("INSERT INTO activity_log(actor,action,subject) VALUES(?,'agent_token_issued',?)").bind(user.username, row.hostname),
  ]);
  return json({ agent_token: tokens.agent_token, screen_token: tokens.screen_token }, 200, { 'cache-control': 'no-store' });
}

interface EnrollmentResult { computer_id: string; hostname: string; room: string; device_code: string }

async function enrollDeviceWithCode(env: Ctx['env'], input: { room_code?: unknown; hostname?: unknown }): Promise<EnrollmentResult> {
  const code = stringField(input.room_code).trim();
  if (code.length !== 10 || !/^\d{10}$/.test(code)) throw badRequest('Mã phòng phải gồm 10 chữ số');
  const hostname = stringField(input.hostname).trim();
  if (hostname.length === 0 || charLength(hostname) > 128) throw badRequest('Tên máy phải dài từ 1 đến 128 ký tự');
  const room = await env.DB.prepare('SELECT name FROM rooms WHERE join_code_hash=?').bind(await sha256Hex(code)).first<{ name: string }>();
  if (!room) throw badRequest('Mã phòng không hợp lệ hoặc đã được đổi');
  const existing = await env.DB.prepare('SELECT id, room FROM computers WHERE hostname=? COLLATE NOCASE').bind(hostname).first<{ id: string; room: string | null }>();
  let computerId: string;
  const statements: D1PreparedStatement[] = [];
  if (existing) {
    if (existing.room && existing.room.toLowerCase() !== room.name.toLowerCase()) throw conflict('Tên máy này đã được đăng ký trong phòng khác');
    computerId = existing.id;
    statements.push(env.DB.prepare('UPDATE computers SET room=? WHERE id=?').bind(room.name, computerId));
  } else {
    computerId = newId();
    statements.push(env.DB.prepare("INSERT INTO computers(id,hostname,room,status,policy_status) VALUES(?,?,?,'offline','not_assigned')").bind(computerId, hostname, room.name));
  }
  const device = await replaceDeviceCode(env.DB, computerId);
  statements.push(device.statement, env.DB.prepare("INSERT INTO activity_log(action,subject) VALUES('device_enrolled',?)").bind(hostname));
  await env.DB.batch(statements);
  return { computer_id: computerId, hostname, room: room.name, device_code: device.code };
}

export async function enrollWithCode(ctx: Ctx, user: AuthUser): Promise<Response> {
  requireManager(user);
  const input = await readJson<{ room_code?: unknown; hostname?: unknown }>(ctx.req);
  return json(await enrollDeviceWithCode(ctx.env, input), 201);
}

export async function enrollDevice({ req, env }: Ctx, user: AuthUser): Promise<Response> {
  requireInstallationAdmin(user);
  const input = await readJson<{ room_code?: unknown; hostname?: unknown }>(req);
  const enrollment = await enrollDeviceWithCode(env, input);
  const tokens = await replaceInstallationTokens(env.DB, enrollment.computer_id);
  await env.DB.batch([
    ...tokens.statements,
    env.DB.prepare("INSERT INTO activity_log(actor,action,subject) VALUES(?,'agent_token_issued',?)").bind(user.username, enrollment.hostname),
  ]);
  return json({ ...enrollment, agent_token: tokens.agent_token, screen_token: tokens.screen_token, student_token: enrollment.device_code }, 201);
}

export async function dashboard({ env }: Ctx): Promise<Response> {
  const db = env.DB;
  const stale = await db.prepare("SELECT id,hostname FROM computers WHERE status='online' AND julianday(last_seen) < julianday('now','-2 minutes')").all<{ id: string; hostname: string }>();
  if (stale.results.length > 0) {
    const statements: D1PreparedStatement[] = [];
    for (const row of stale.results) {
      statements.push(db.prepare("UPDATE computers SET status='offline' WHERE id=? AND status='online'").bind(row.id));
      statements.push(db.prepare("INSERT INTO device_events(computer_id,event_type,severity,summary) VALUES(?,'agent_disconnected','warning','Agent mất kết nối quá 2 phút')").bind(row.id));
      statements.push(db.prepare("INSERT INTO activity_log(action,subject) VALUES('agent_disconnected',?)").bind(row.hostname));
    }
    await db.batch(statements);
  }
  const counts = await db.prepare("SELECT count(*) AS total, coalesce(sum(status='online'),0) AS online FROM computers").first<{ total: number; online: number }>();
  const apps = await db.prepare('SELECT count(DISTINCT name COLLATE NOCASE) AS total FROM computer_applications WHERE is_installed=1').first<{ total: number }>();
  const pending = await db.prepare("SELECT coalesce((SELECT count(*) FROM download_requests WHERE status='pending'),0)+coalesce((SELECT count(*) FROM application_requests WHERE status='pending'),0) AS pending, coalesce((SELECT count(*) FROM download_requests WHERE scan_status='threat' AND status='pending'),0) AS threats").first<{ pending: number; threats: number }>();
  const events = await db.prepare("SELECT count(*) AS total FROM device_events WHERE severity IN ('warning','critical') AND acknowledged_at IS NULL").first<{ total: number }>();
  const violations = await db.prepare("SELECT count(*) AS total FROM computers WHERE policy_status='violation'").first<{ total: number }>();
  const recent = await db.prepare('SELECT id, action, subject, created_at FROM activity_log ORDER BY id DESC LIMIT 8').all<{ id: number; action: string; subject: string; created_at: string }>();
  const total = counts?.total ?? 0;
  const online = counts?.online ?? 0;
  return json({
    total_computers: total, online_computers: online, offline_computers: total - online,
    detected_apps: apps?.total ?? 0, pending_apps: pending?.pending ?? 0,
    security_alerts: (pending?.threats ?? 0) + (events?.total ?? 0),
    policy_violations: violations?.total ?? 0,
    recent_activity: recent.results.map(row => ({ id: row.id, action: row.action, subject: row.subject, created_at: parseDate(row.created_at) ?? nowIso() })),
  });
}
