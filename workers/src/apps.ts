import { requireManager } from './core';
import { classifyInstalledGame, matchGameApplication } from './games';
import { badRequest, conflict, json, noContent, notFound, readJson } from './http';
import { ensureSeeded } from './seed';
import type { AuthUser, Ctx } from './types';
import { charLength, nowIso, optionalText, parseDate, takeChars, trimOrNull } from './util';

interface InstalledRow {
  computer_id: string; hostname: string; room: string | null; name: string; version: string; publisher: string;
  is_installed: number; first_seen: string; last_seen: string;
}

export async function listApplications({ env }: Ctx): Promise<Response> {
  const { results } = await env.DB.prepare('SELECT a.computer_id, c.hostname, c.room, a.name, a.version, a.publisher, a.is_installed, a.first_seen, a.last_seen FROM computer_applications a JOIN computers c ON c.id=a.computer_id WHERE a.is_installed=1 ORDER BY a.name COLLATE NOCASE, c.hostname LIMIT 10000')
    .all<InstalledRow>();
  return json(results.map(row => ({
    computer_id: row.computer_id, hostname: row.hostname, room: row.room,
    name: row.name, version: optionalText(row.version), publisher: optionalText(row.publisher),
    installed: row.is_installed !== 0,
    first_seen: parseDate(row.first_seen) ?? nowIso(), last_seen: parseDate(row.last_seen) ?? nowIso(),
  })));
}

export async function listDetectedGames({ env }: Ctx): Promise<Response> {
  const { results } = await env.DB.prepare('SELECT a.computer_id, c.hostname, c.room, a.name, a.version, a.publisher, a.first_seen, a.last_seen FROM computer_applications a JOIN computers c ON c.id=a.computer_id WHERE a.is_installed=1 ORDER BY a.name COLLATE NOCASE, c.hostname LIMIT 10000')
    .all<InstalledRow>();
  const games = [];
  for (const row of results) {
    const publisher = optionalText(row.publisher);
    const game = classifyInstalledGame(row.name, publisher);
    if (!game) continue;
    games.push({
      computer_id: row.computer_id, hostname: row.hostname, room: row.room,
      game_id: game[0], game_name: game[1], installed_name: row.name,
      version: optionalText(row.version), publisher,
      first_seen: parseDate(row.first_seen) ?? nowIso(), last_seen: parseDate(row.last_seen) ?? nowIso(),
    });
  }
  return json(games);
}

interface RequestRow {
  id: string; name: string; version: string | null; publisher: string | null; reason: string;
  scope_type: string; scope_value: string | null; status: string; submitter: string;
  reviewer: string | null; review_note: string | null; submitted_at: string; reviewed_at: string | null;
}

const REQUEST_SELECT =
  'SELECT r.id, r.name, r.version, r.publisher, r.reason, r.scope_type, r.scope_value, r.status, s.username AS submitter, reviewer.username AS reviewer, r.review_note, r.submitted_at, r.reviewed_at FROM application_requests r JOIN users s ON s.id=r.submitted_by LEFT JOIN users reviewer ON reviewer.id=r.reviewed_by';

function mapRequest(row: RequestRow) {
  return {
    id: row.id, name: row.name, version: optionalText(row.version), publisher: optionalText(row.publisher), reason: row.reason,
    scope_type: row.scope_type, scope_value: row.scope_value, status: row.status, submitted_by: row.submitter,
    reviewed_by: row.reviewer, review_note: row.review_note,
    submitted_at: parseDate(row.submitted_at) ?? nowIso(), reviewed_at: parseDate(row.reviewed_at),
  };
}

async function validateScope(db: D1Database, scopeType: string, scopeValue: string | null | undefined): Promise<string | null> {
  switch (scopeType) {
    case 'school':
      if (scopeValue !== null && scopeValue !== undefined && scopeValue.trim() !== '') throw badRequest('Phạm vi toàn trường không cần giá trị');
      return null;
    case 'room': {
      const value = (scopeValue ?? '').trim();
      if (value.length === 0 || charLength(value) > 80) throw badRequest('Chọn phòng máy cho phạm vi chính sách');
      const exists = await db.prepare('SELECT 1 AS x FROM rooms WHERE name=? COLLATE NOCASE').bind(value).first();
      if (!exists) throw badRequest('Phòng máy không tồn tại');
      return value;
    }
    case 'computer': {
      const value = (scopeValue ?? '').trim();
      if (value.length === 0 || value.length > 64) throw badRequest('Chọn máy tính cho phạm vi chính sách');
      const exists = await db.prepare('SELECT 1 AS x FROM computers WHERE id=?').bind(value).first();
      if (!exists) throw badRequest('Máy tính không tồn tại');
      return value;
    }
    default:
      throw badRequest('Phạm vi phải là school, room hoặc computer');
  }
}

export async function listApplicationRequests({ env }: Ctx): Promise<Response> {
  await ensureSeeded(env);
  const { results } = await env.DB.prepare(`${REQUEST_SELECT} ORDER BY CASE r.status WHEN 'pending' THEN 0 ELSE 1 END, r.submitted_at DESC LIMIT 500`).all<RequestRow>();
  return json(results.map(mapRequest));
}

export async function createApplicationRequest({ req, env }: Ctx, user: AuthUser): Promise<Response> {
  const input = await readJson<Record<string, unknown>>(req);
  const name = typeof input.name === 'string' ? input.name.trim() : '';
  const reason = typeof input.reason === 'string' ? input.reason.trim() : '';
  if (name.length === 0 || charLength(name) > 255) throw badRequest('Tên ứng dụng phải từ 1 đến 255 ký tự');
  if (matchGameApplication(name)) throw badRequest('Ứng dụng này thuộc danh sách game chặn mặc định và không thể gửi duyệt');
  if (reason.length === 0 || charLength(reason) > 1000) throw badRequest('Lý do yêu cầu phải từ 1 đến 1000 ký tự');
  const version = trimOrNull(input.version);
  const publisher = trimOrNull(input.publisher);
  if (version !== null && charLength(version) > 128) throw badRequest('Phiên bản quá dài');
  if (publisher !== null && charLength(publisher) > 255) throw badRequest('Nhà phát hành quá dài');
  const scopeType = typeof input.scope_type === 'string' ? input.scope_type : '';
  const scopeValue = await validateScope(env.DB, scopeType, typeof input.scope_value === 'string' ? input.scope_value : null);
  const id = crypto.randomUUID();
  await env.DB.batch([
    env.DB.prepare('INSERT INTO application_requests(id,name,version,publisher,reason,scope_type,scope_value,submitted_by) VALUES(?,?,?,?,?,?,?,?)')
      .bind(id, name, version, publisher, reason, scopeType, scopeValue, user.id),
    env.DB.prepare("INSERT INTO activity_log(actor,action,subject) VALUES(?,'application_requested',?)").bind(user.username, name),
  ]);
  const row = await env.DB.prepare(`${REQUEST_SELECT} WHERE r.id=?`).bind(id).first<RequestRow>();
  if (!row) throw notFound();
  return json(mapRequest(row), 201);
}

export async function decideApplicationRequest({ req, env, params }: Ctx, user: AuthUser): Promise<Response> {
  requireManager(user);
  const input = await readJson<{ decision?: unknown; review_note?: unknown }>(req);
  const decision = typeof input.decision === 'string' ? input.decision : '';
  if (decision !== 'approved' && decision !== 'rejected') throw badRequest('Quyết định phải là approved hoặc rejected');
  const note = trimOrNull(input.review_note);
  if (note !== null && charLength(note) > 1000) throw badRequest('Ghi chú duyệt quá dài');
  const db = env.DB;
  const row = await db.prepare('SELECT name,version,publisher,scope_type,scope_value,status FROM application_requests WHERE id=?').bind(params.id)
    .first<{ name: string; version: string | null; publisher: string | null; scope_type: string; scope_value: string | null; status: string }>();
  if (!row) throw notFound();
  if (row.status !== 'pending') throw conflict('Yêu cầu ứng dụng đã được xử lý');
  if (decision === 'approved' && matchGameApplication(row.name)) throw badRequest('Ứng dụng này thuộc danh sách game chặn mặc định và không thể được duyệt');
  const update = await db.prepare("UPDATE application_requests SET status=?,reviewed_by=?,review_note=?,reviewed_at=? WHERE id=? AND status='pending'")
    .bind(decision, user.id, note, nowIso(), params.id).run();
  if ((update.meta?.changes ?? 0) !== 1) throw conflict('Yêu cầu ứng dụng đã được xử lý');
  const statements: D1PreparedStatement[] = [];
  if (decision === 'approved') {
    statements.push(db.prepare("INSERT INTO application_policies(id,name,app_name,app_version,publisher,effect,mode,scope_type,scope_value,enabled,reason,created_by) VALUES(?,?,?,?,?,'allow','audit',?,?,1,?,?)")
      .bind(crypto.randomUUID(), `Cho phép: ${takeChars(row.name, 240)}`, row.name, row.version, row.publisher, row.scope_type, row.scope_value, `Được duyệt từ yêu cầu ${params.id}`, user.id));
  }
  statements.push(db.prepare('INSERT INTO activity_log(actor,action,subject) VALUES(?,?,?)').bind(user.username, decision === 'approved' ? 'application_approved' : 'application_rejected', row.name));
  await db.batch(statements);
  return noContent();
}

interface PolicyRow {
  id: string; name: string; app_name: string | null; app_version: string | null; publisher: string | null; sha256: string | null;
  effect: string; mode: string; scope_type: string; scope_value: string | null; enabled: number; reason: string | null;
  creator: string; created_at: string; updated_at: string;
}

const POLICY_SELECT = 'SELECT p.id, p.name, p.app_name, p.app_version, p.publisher, p.sha256, p.effect, p.mode, p.scope_type, p.scope_value, p.enabled, p.reason, u.username AS creator, p.created_at, p.updated_at FROM application_policies p JOIN users u ON u.id=p.created_by';

function mapPolicy(row: PolicyRow) {
  return {
    id: row.id, name: row.name, app_name: optionalText(row.app_name), app_version: optionalText(row.app_version),
    publisher: optionalText(row.publisher), sha256: optionalText(row.sha256), effect: row.effect, mode: row.mode,
    scope_type: row.scope_type, scope_value: row.scope_value, enabled: row.enabled !== 0, reason: row.reason,
    created_by: row.creator, created_at: parseDate(row.created_at) ?? nowIso(), updated_at: parseDate(row.updated_at) ?? nowIso(),
  };
}

export async function listApplicationPolicies({ env }: Ctx): Promise<Response> {
  await ensureSeeded(env);
  const { results } = await env.DB.prepare(`${POLICY_SELECT} ORDER BY p.enabled DESC, p.updated_at DESC LIMIT 1000`).all<PolicyRow>();
  return json(results.map(mapPolicy));
}

interface NormalizedPolicy {
  name: string; app_name: string | null; app_version: string | null; publisher: string | null; sha256: string | null;
  effect: string; mode: string; scope_type: string; scope_value: string | null; enabled: boolean; reason: string | null;
}

async function normalizePolicy(db: D1Database, input: Record<string, unknown>): Promise<NormalizedPolicy> {
  const name = typeof input.name === 'string' ? input.name.trim() : '';
  if (name.length === 0 || charLength(name) > 255) throw badRequest('Tên chính sách phải từ 1 đến 255 ký tự');
  const effect = typeof input.effect === 'string' ? input.effect : '';
  if (effect !== 'allow' && effect !== 'block') throw badRequest('Hành động phải là allow hoặc block');
  const mode = typeof input.mode === 'string' ? input.mode : '';
  if (mode !== 'audit' && mode !== 'warn' && mode !== 'block') throw badRequest('Chế độ phải là audit, warn hoặc block');
  const appName = trimOrNull(input.app_name);
  const appVersion = trimOrNull(input.app_version);
  const publisher = trimOrNull(input.publisher);
  const sha256 = trimOrNull(input.sha256)?.toLowerCase() ?? null;
  if (appName !== null && charLength(appName) > 255) throw badRequest('Tên ứng dụng quá dài');
  if (appVersion !== null && charLength(appVersion) > 128) throw badRequest('Phiên bản ứng dụng quá dài');
  if (publisher !== null && charLength(publisher) > 255) throw badRequest('Nhà phát hành quá dài');
  if (sha256 !== null && !/^[0-9a-f]{64}$/.test(sha256)) throw badRequest('SHA-256 phải có 64 ký tự hex');
  if (appName === null && publisher === null && sha256 === null) throw badRequest('Cần tên ứng dụng, nhà phát hành hoặc SHA-256');
  const reason = trimOrNull(input.reason);
  if (reason !== null && charLength(reason) > 1000) throw badRequest('Mô tả chính sách quá dài');
  const scopeType = typeof input.scope_type === 'string' ? input.scope_type : '';
  const scopeValue = await validateScope(db, scopeType, typeof input.scope_value === 'string' ? input.scope_value : null);
  return { name, app_name: appName, app_version: appVersion, publisher, sha256, effect, mode, scope_type: scopeType, scope_value: scopeValue, enabled: input.enabled !== false, reason };
}

export async function createApplicationPolicy({ req, env }: Ctx, user: AuthUser): Promise<Response> {
  requireManager(user);
  const input = await normalizePolicy(env.DB, await readJson<Record<string, unknown>>(req));
  const id = crypto.randomUUID();
  await env.DB.batch([
    env.DB.prepare('INSERT INTO application_policies(id,name,app_name,app_version,publisher,sha256,effect,mode,scope_type,scope_value,enabled,reason,created_by) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)')
      .bind(id, input.name, input.app_name, input.app_version, input.publisher, input.sha256, input.effect, input.mode, input.scope_type, input.scope_value, input.enabled ? 1 : 0, input.reason, user.id),
    env.DB.prepare("INSERT INTO activity_log(actor,action,subject) VALUES(?,'application_policy_created',?)").bind(user.username, input.name),
  ]);
  const row = await env.DB.prepare(`${POLICY_SELECT} WHERE p.id=?`).bind(id).first<PolicyRow>();
  if (!row) throw notFound();
  return json(mapPolicy(row), 201);
}

const BUILTIN_WRITE_ERROR = 'Quy tắc game mặc định được bảo vệ; không thể sửa qua giao diện';
const BUILTIN_DELETE_ERROR = 'Quy tắc game mặc định được bảo vệ; không thể xóa qua giao diện';

export async function updateApplicationPolicy({ req, env, params }: Ctx, user: AuthUser): Promise<Response> {
  requireManager(user);
  if (params.id.startsWith('builtin-game-')) throw badRequest(BUILTIN_WRITE_ERROR);
  const input = await normalizePolicy(env.DB, await readJson<Record<string, unknown>>(req));
  const result = await env.DB.prepare('UPDATE application_policies SET name=?,app_name=?,app_version=?,publisher=?,sha256=?,effect=?,mode=?,scope_type=?,scope_value=?,enabled=?,reason=?,updated_at=? WHERE id=?')
    .bind(input.name, input.app_name, input.app_version, input.publisher, input.sha256, input.effect, input.mode, input.scope_type, input.scope_value, input.enabled ? 1 : 0, input.reason, nowIso(), params.id).run();
  if ((result.meta?.changes ?? 0) !== 1) throw notFound();
  await env.DB.prepare("INSERT INTO activity_log(actor,action,subject) VALUES(?,'application_policy_updated',?)").bind(user.username, input.name).run();
  const row = await env.DB.prepare(`${POLICY_SELECT} WHERE p.id=?`).bind(params.id).first<PolicyRow>();
  if (!row) throw notFound();
  return json(mapPolicy(row));
}

export async function deleteApplicationPolicy({ env, params }: Ctx, user: AuthUser): Promise<Response> {
  requireManager(user);
  if (params.id.startsWith('builtin-game-')) throw badRequest(BUILTIN_DELETE_ERROR);
  const row = await env.DB.prepare('SELECT name FROM application_policies WHERE id=?').bind(params.id).first<{ name: string }>();
  if (!row) throw notFound();
  await env.DB.batch([
    env.DB.prepare('DELETE FROM application_policies WHERE id=?').bind(params.id),
    env.DB.prepare("INSERT INTO activity_log(actor,action,subject) VALUES(?,'application_policy_removed',?)").bind(user.username, row.name),
  ]);
  return noContent();
}
