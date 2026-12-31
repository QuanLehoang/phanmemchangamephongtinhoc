import { requireManager } from './core';
import { matchGameEvidence, shouldAutoBlock } from './games';
import { badRequest, conflict, json, noContent, notFound, readJson } from './http';
import { ensureSeeded } from './seed';
import type { AuthUser, Ctx, StudentIdentity } from './types';
import { nowIso, parseDate } from './util';

interface DownloadRow {
  id: string; computer_id: string; hostname: string; file_name: string; original_path: string; size_bytes: number;
  sha256: string; detected_at: string; scan_status: string; scan_detail: string | null; status: string;
  reviewer: string | null; reviewed_at: string | null;
}

export async function listDownloads({ env }: Ctx): Promise<Response> {
  await ensureSeeded(env);
  const { results } = await env.DB.prepare('SELECT d.id, d.computer_id, c.hostname, d.file_name, d.original_path, d.size_bytes, d.sha256, d.detected_at, d.scan_status, d.scan_detail, d.status, u.username AS reviewer, d.reviewed_at FROM download_requests d JOIN computers c ON c.id=d.computer_id LEFT JOIN users u ON u.id=d.reviewed_by ORDER BY CASE d.status WHEN \'pending\' THEN 0 ELSE 1 END, d.detected_at DESC LIMIT 300')
    .all<DownloadRow>();
  return json(results.map(row => ({
    id: row.id, computer_id: row.computer_id, hostname: row.hostname, file_name: row.file_name, original_path: row.original_path,
    size_bytes: row.size_bytes, sha256: row.sha256, detected_at: parseDate(row.detected_at) ?? nowIso(),
    scan_status: row.scan_status, scan_detail: row.scan_detail, status: row.status,
    reviewed_by: row.reviewer, reviewed_at: parseDate(row.reviewed_at),
  })));
}

export async function decideDownload({ req, env, params }: Ctx, user: AuthUser): Promise<Response> {
  requireManager(user);
  const input = await readJson<{ decision?: unknown }>(req);
  const decision = typeof input.decision === 'string' ? input.decision : '';
  if (decision !== 'approved' && decision !== 'rejected') throw badRequest('decision must be approved or rejected');
  const db = env.DB;
  const row = await db.prepare('SELECT d.id, d.file_name, d.scan_status, d.status, d.sha256, d.computer_id, c.room FROM download_requests d JOIN computers c ON c.id=d.computer_id WHERE d.id=?')
    .bind(params.id).first<{ id: string; file_name: string; scan_status: string; status: string; sha256: string; computer_id: string; room: string | null }>();
  if (!row) throw notFound();
  if (row.status !== 'pending') throw conflict('Yêu cầu này đã được xử lý');
  if (decision === 'approved') {
    // Chỉ chặn duyệt khi có bằng chứng mạnh (hash/đường dẫn/tên cài đặt); file chỉ trùng
    // tên file thực thi vẫn cho phép admin duyệt nếu đó là báo nhầm.
    const match = matchGameEvidence({ fileName: row.file_name, sha256: row.sha256 });
    if (match && shouldAutoBlock(match.strength)) throw badRequest('Tệp này thuộc danh sách game chặn mặc định và không thể được cho phép');
    if (row.scan_status !== 'clean') throw badRequest('Chỉ được cho phép file sau khi quét xác nhận sạch');
    const blocked = await db.prepare("SELECT 1 AS x FROM application_policies WHERE enabled=1 AND effect='block' AND mode='block' AND sha256=? COLLATE NOCASE AND ((scope_type='school') OR (scope_type='computer' AND scope_value=?) OR (scope_type='room' AND scope_value=?)) LIMIT 1")
      .bind(row.sha256, row.computer_id, row.room).first();
    if (blocked) throw badRequest('Tệp khớp chính sách chặn SHA-256 nên không thể cho phép');
  }
  const update = await db.prepare("UPDATE download_requests SET status=?,reviewed_by=?,reviewed_at=? WHERE id=? AND status='pending'")
    .bind(decision, user.id, nowIso(), params.id).run();
  if ((update.meta?.changes ?? 0) !== 1) throw conflict('Yêu cầu đã được xử lý bởi người khác');
  await db.prepare('INSERT INTO activity_log(actor,action,subject) VALUES(?,?,?)')
    .bind(user.username, decision === 'approved' ? 'download_approved' : 'download_rejected', row.file_name).run();
  return noContent();
}

interface EventRow {
  id: number; computer_id: string; hostname: string; event_type: string; severity: string; summary: string;
  details: string | null; created_at: string; acknowledged_user: string | null; acknowledged_at: string | null;
}

const EVENT_SELECT = 'SELECT e.id, e.computer_id, c.hostname, e.event_type, e.severity, e.summary, e.details, e.created_at, u.username AS acknowledged_user, e.acknowledged_at FROM device_events e JOIN computers c ON c.id=e.computer_id LEFT JOIN users u ON u.id=e.acknowledged_by';

function mapEvent(row: EventRow) {
  return {
    id: row.id, computer_id: row.computer_id, hostname: row.hostname, event_type: row.event_type, severity: row.severity,
    summary: row.summary, details: row.details, created_at: parseDate(row.created_at) ?? nowIso(),
    acknowledged_by: row.acknowledged_user, acknowledged_at: parseDate(row.acknowledged_at),
  };
}

export async function listEvents({ env }: Ctx): Promise<Response> {
  const { results } = await env.DB.prepare(`${EVENT_SELECT} ORDER BY e.id DESC LIMIT 500`).all<EventRow>();
  return json(results.map(mapEvent));
}

export async function acknowledgeEvent({ env, params }: Ctx, user: AuthUser): Promise<Response> {
  requireManager(user);
  const id = Number(params.id);
  if (!Number.isInteger(id)) throw notFound();
  const result = await env.DB.prepare('UPDATE device_events SET acknowledged_by=?,acknowledged_at=? WHERE id=? AND acknowledged_at IS NULL')
    .bind(user.id, nowIso(), id).run();
  if ((result.meta?.changes ?? 0) !== 1) throw conflict('Cảnh báo đã được xử lý hoặc không tồn tại');
  await env.DB.prepare("INSERT INTO activity_log(actor,action,subject) VALUES(?,'security_alert_acknowledged',?)").bind(user.username, String(id)).run();
  return noContent();
}

export async function studentGameAlerts({ env }: Ctx, student: StudentIdentity): Promise<Response> {
  const { results } = await env.DB.prepare("SELECT e.id, e.computer_id, c.hostname, e.event_type, e.severity, e.summary, e.details, e.created_at FROM device_events e JOIN computers c ON c.id=e.computer_id WHERE e.computer_id=? AND e.event_type IN ('game_file_auto_blocked','installed_game_detected') ORDER BY e.id DESC LIMIT 200")
    .bind(student.computer_id).all<EventRow>();
  return json(results.map(row => ({
    id: row.id, computer_id: row.computer_id, hostname: row.hostname, event_type: row.event_type, severity: row.severity,
    summary: row.summary, details: row.details, created_at: parseDate(row.created_at) ?? nowIso(),
    acknowledged_by: null, acknowledged_at: null,
  })));
}
