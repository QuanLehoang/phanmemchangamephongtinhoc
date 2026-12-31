import { logActivityStatement } from './core';
import { sha256Hex } from './crypto';
import { classifyInstalledGame, matchGameEvidence, shouldAutoBlock } from './games';
import { ensureSeeded } from './seed';
import { badRequest, conflict, json, noContent, readJson } from './http';
import type { AgentIdentity, Ctx } from './types';
import { charLength, nowIso, numberField, takeChars, trimOrNull } from './util';

interface AgentPolicyRow {
  id: string; name: string; app_name: string | null; app_version: string | null; publisher: string | null;
  sha256: string | null; effect: string; mode: string; scope_type: string; scope_value: string | null;
}

interface ComputerSnapshot {
  hostname: string; ip_address: string | null; windows_user: string | null; operating_system: string | null;
  cpu: string | null; memory_gb: number | null; disk_gb: number | null; status: string;
}

function textOrNull(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

export async function agentHeartbeat({ req, env }: Ctx, agent: AgentIdentity): Promise<Response> {
  const input = await readJson<Record<string, unknown>>(req);
  const old = await env.DB.prepare('SELECT hostname,ip_address,windows_user,operating_system,cpu,memory_gb,disk_gb,status FROM computers WHERE id=?')
    .bind(agent.computer_id).first<ComputerSnapshot>();
  if (!old) throw conflict('computer not found');
  const hostname = typeof input.hostname === 'string' ? input.hostname : '';
  if (hostname.trim().toLowerCase() !== old.hostname.toLowerCase()) throw badRequest('agent hostname does not match enrolled computer');
  const ipAddress = textOrNull(input.ip_address);
  const windowsUser = textOrNull(input.windows_user);
  const operatingSystem = textOrNull(input.operating_system);
  const cpu = textOrNull(input.cpu);
  const memoryGb = numberField(input.memory_gb);
  const diskGb = numberField(input.disk_gb);

  const changes: string[] = [];
  if (ipAddress !== null && ipAddress !== old.ip_address) changes.push('ip_address');
  if (windowsUser !== null && windowsUser !== old.windows_user) changes.push('windows_user');
  if (operatingSystem !== null && operatingSystem !== old.operating_system) changes.push('operating_system');
  if (cpu !== null && cpu !== old.cpu) changes.push('cpu');
  if (memoryGb !== null && memoryGb !== old.memory_gb) changes.push('memory_gb');
  if (diskGb !== null && diskGb !== old.disk_gb) changes.push('disk_gb');

  const statements: D1PreparedStatement[] = [
    env.DB.prepare("UPDATE computers SET ip_address=coalesce(?,ip_address),windows_user=coalesce(?,windows_user),operating_system=coalesce(?,operating_system),cpu=coalesce(?,cpu),memory_gb=coalesce(?,memory_gb),disk_gb=coalesce(?,disk_gb),status='online',last_seen=? WHERE id=?")
      .bind(ipAddress, windowsUser, operatingSystem, cpu, memoryGb, diskGb, nowIso(), agent.computer_id),
  ];
  if (changes.length > 0) {
    const detail = `Thay đổi thông tin máy: ${changes.join(', ')}`;
    statements.push(env.DB.prepare("INSERT INTO device_events(computer_id,event_type,severity,summary,details) VALUES(?,'inventory_changed','info',?,?)").bind(agent.computer_id, detail, JSON.stringify(changes)));
    statements.push(logActivityStatement(env.DB, 'system', 'inventory_changed', old.hostname));
  }
  if (old.status !== 'online') {
    statements.push(env.DB.prepare("INSERT INTO device_events(computer_id,event_type,severity,summary) VALUES(?,'agent_reconnected','info','Agent đã kết nối lại')").bind(agent.computer_id));
    statements.push(logActivityStatement(env.DB, 'system', 'agent_reconnected', old.hostname));
  }
  await env.DB.batch(statements);
  return noContent();
}

export async function recordDownload({ req, env }: Ctx, agent: AgentIdentity): Promise<Response> {
  const report = await readJson<Record<string, unknown>>(req);
  const id = typeof report.id === 'string' ? report.id : '';
  const fileName = typeof report.file_name === 'string' ? report.file_name : '';
  const originalPath = typeof report.original_path === 'string' ? report.original_path : '';
  const quarantinePath = typeof report.quarantine_path === 'string' ? report.quarantine_path : '';
  const sizeBytes = numberField(report.size_bytes);
  const sha256 = typeof report.sha256 === 'string' ? report.sha256 : '';
  const detectedAt = parseDetectedAt(report.detected_at);
  const scanStatus = typeof report.scan_status === 'string' ? report.scan_status : '';
  const rawScanDetail = typeof report.scan_detail === 'string' ? report.scan_detail : null;

  if (id.length === 0 || id.length > 80) throw badRequest('invalid request id');
  if (fileName.trim().length === 0 || fileName.length > 255) throw badRequest('invalid file name');
  const extension = fileName.includes('.') ? fileName.slice(fileName.lastIndexOf('.') + 1).toLowerCase() : '';
  if (extension !== 'exe' && extension !== 'msi') throw badRequest('only EXE and MSI files can be submitted');
  if (sizeBytes === null || sizeBytes < 0 || sizeBytes > 20_000_000_000) throw badRequest('invalid file size');
  if (!/^[0-9a-fA-F]{64}$/.test(sha256)) throw badRequest('invalid SHA-256');
  if (!['clean', 'threat', 'unavailable', 'error'].includes(scanStatus)) throw badRequest('invalid scan status');
  if (originalPath.length > 2048 || quarantinePath.length > 2048) throw badRequest('file path too long');

  // Khớp game theo 5 lớp bằng chứng (hash → chữ ký → đường dẫn → tiến trình → tên).
  // Chỉ bằng chứng mạnh hoặc file cài đặt mới tự động từ chối; khớp tên file thực thi
  // alone giữ nguyên trạng thái chờ duyệt + cảnh báo (tránh báo nhầm khi đang chơi game).
  const evidence = matchGameEvidence({ fileName, filePath: originalPath, sha256: sha256.toLowerCase() });
  const autoReject = evidence ? shouldAutoBlock(evidence.strength) : false;
  const weakMatch = evidence && !autoReject ? evidence : null;
  const autoReason = evidence && autoReject
    ? `Tự động từ chối theo danh sách game: ${evidence.game.name} (khớp ${evidence.strength}).`
    : null;
  const scanDetail = autoReason
    ? (rawScanDetail ? `${rawScanDetail} ${autoReason}` : autoReason)
    : weakMatch
      ? (rawScanDetail ? `${rawScanDetail} Cảnh báo: tên file khớp game ${weakMatch.game.name}, chờ quản trị viên duyệt.` : `Cảnh báo: tên file khớp game ${weakMatch.game.name}, chờ quản trị viên duyệt.`)
      : rawScanDetail;
  const status = autoReject ? 'rejected' : 'pending';
  const reviewedAt = autoReject ? nowIso() : null;
  const lowerHash = sha256.toLowerCase();

  const inserted = await env.DB.prepare('INSERT OR IGNORE INTO download_requests(id,computer_id,file_name,original_path,quarantine_path,size_bytes,sha256,detected_at,scan_status,scan_detail,status,reviewed_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)')
    .bind(id, agent.computer_id, fileName, originalPath, quarantinePath, sizeBytes, lowerHash, detectedAt, scanStatus, scanDetail, status, reviewedAt).run();
  if ((inserted.meta?.changes ?? 0) > 0) {
    const statements: D1PreparedStatement[] = [
      logActivityStatement(env.DB, 'system', 'download_quarantined', fileName),
    ];
    if (evidence && autoReject) {
      statements.push(logActivityStatement(env.DB, 'system', 'game_download_auto_rejected', fileName));
      statements.push(env.DB.prepare("INSERT OR IGNORE INTO device_events(computer_id,event_type,severity,summary,details,dedupe_key) VALUES(?,'game_file_auto_blocked','warning',?,?,?)")
        .bind(agent.computer_id, `Đã tự động chặn file game ${evidence.game.name}`, `${fileName} · SHA-256 ${sha256} · khớp ${evidence.strength}`, `game-file:${lowerHash}`));
    } else if (weakMatch) {
      statements.push(env.DB.prepare("INSERT OR IGNORE INTO device_events(computer_id,event_type,severity,summary,details,dedupe_key) VALUES(?,'game_file_suspected','info',?,?,?)")
        .bind(agent.computer_id, `Tên file nghi game ${weakMatch.game.name}, chờ duyệt`, `${fileName} · chỉ khớp tên file, không tự động xóa`, `game-suspect:${lowerHash}`));
    }
    if (scanStatus === 'threat') {
      statements.push(env.DB.prepare("INSERT INTO device_events(computer_id,event_type,severity,summary,details) VALUES(?,'malware_detected','critical',?,?)")
        .bind(agent.computer_id, `Phát hiện mã độc trong file ${fileName}`, rawScanDetail));
    }
    await env.DB.batch(statements);
  }
  return noContent();
}

function parseDetectedAt(value: unknown): string {
  if (typeof value === 'string') {
    const date = new Date(value);
    if (!Number.isNaN(date.getTime())) return date.toISOString();
  }
  return nowIso();
}

export async function recordEvent({ req, env }: Ctx, agent: AgentIdentity): Promise<Response> {
  const event = await readJson<Record<string, unknown>>(req);
  const eventType = typeof event.event_type === 'string' ? event.event_type : '';
  const severity = typeof event.severity === 'string' ? event.severity : '';
  const summary = typeof event.summary === 'string' ? event.summary : '';
  const details = typeof event.details === 'string' ? event.details : null;
  const dedupeKey = trimOrNull(event.dedupe_key);
  if (summary.trim().length === 0 || summary.length > 500) throw badRequest('invalid event summary');
  if (!['info', 'warning', 'critical'].includes(severity)) throw badRequest('invalid event severity');
  if (eventType.length > 80) throw badRequest('invalid event type');
  if (details !== null && details.length > 32_000) throw badRequest('invalid event details');
  if (dedupeKey !== null && dedupeKey.length > 255) throw badRequest('invalid event deduplication key');
  const inserted = await env.DB.prepare('INSERT OR IGNORE INTO device_events(computer_id,event_type,severity,summary,details,dedupe_key) VALUES(?,?,?,?,?,?)')
    .bind(agent.computer_id, eventType, severity, summary, details, dedupeKey).run();
  if ((inserted.meta?.changes ?? 0) > 0) await logActivityStatement(env.DB, 'system', 'device_event', summary).run();
  return noContent();
}

interface InstalledApp { name: string; version: string | null; publisher: string | null }

export async function syncApplications({ req, env }: Ctx, agent: AgentIdentity): Promise<Response> {
  const snapshot = await readJson<{ apps?: unknown }>(req);
  if (!Array.isArray(snapshot.apps)) throw badRequest('application snapshot must contain apps');
  if (snapshot.apps.length > 3000) throw badRequest('application snapshot exceeds 3000 entries');
  const unique = new Set<string>();
  const clean: { name: string; version: string; publisher: string }[] = [];
  for (const raw of snapshot.apps as Partial<InstalledApp>[]) {
    const name = typeof raw?.name === 'string' ? raw.name.trim() : '';
    if (name.length === 0 || charLength(name) > 255) throw badRequest('invalid application name');
    const version = takeChars((typeof raw.version === 'string' ? raw.version : '').trim(), 128);
    const publisher = takeChars((typeof raw.publisher === 'string' ? raw.publisher : '').trim(), 255);
    const key = `${name.toLowerCase()}\0${version.toLowerCase()}\0${publisher.toLowerCase()}`;
    if (!unique.has(key)) {
      unique.add(key);
      clean.push({ name, version, publisher });
    }
  }
  const db = env.DB;
  const computerId = agent.computer_id;
  const oldCount = await db.prepare('SELECT count(*) AS total FROM computer_applications WHERE computer_id=? AND is_installed=1').bind(computerId).first<{ total: number }>();
  const now = nowIso();
  const statements: D1PreparedStatement[] = [
    db.prepare('UPDATE computers SET last_inventory_at=? WHERE id=?').bind(now, computerId),
    db.prepare('UPDATE computer_applications SET is_installed=0 WHERE computer_id=? AND is_installed=1').bind(computerId),
  ];
  for (const app of clean) {
    statements.push(db.prepare('INSERT INTO computer_applications(id,computer_id,name,version,publisher,is_installed,first_seen,last_seen) VALUES(?,?,?,?,?,1,?,?) ON CONFLICT(computer_id,name,version,publisher) DO UPDATE SET is_installed=1,last_seen=excluded.last_seen')
      .bind(crypto.randomUUID(), computerId, app.name, app.version, app.publisher, now, now));
    const game = classifyInstalledGame(app.name, app.publisher);
    if (game) {
      const [gameId, gameName] = game;
      const appHash = await sha256Hex(app.name.toLowerCase());
      const details = JSON.stringify({ installed_name: app.name, version: app.version, publisher: app.publisher, catalog_id: gameId, category: gameName });
      statements.push(db.prepare("INSERT OR IGNORE INTO device_events(computer_id,event_type,severity,summary,details,dedupe_key) VALUES(?,'installed_game_detected','warning',?,?,?)")
        .bind(computerId, `Phát hiện game/launcher đã cài: ${app.name}`, details, `installed-game:${gameId}:${appHash}`));
    }
  }

  const { results: policies } = await db.prepare("SELECT p.app_name, p.app_version, p.publisher, p.effect, p.mode, p.scope_type, p.scope_value FROM application_policies p JOIN computers c ON c.id=? WHERE p.enabled=1 AND ((p.scope_type='school') OR (p.scope_type='computer' AND p.scope_value=c.id) OR (p.scope_type='room' AND p.scope_value=c.room))")
    .bind(computerId).all<Omit<AgentPolicyRow, 'id' | 'name' | 'sha256'>>();
  const scopeRank = (scope: string) => (scope === 'school' ? 0 : scope === 'room' ? 1 : scope === 'computer' ? 2 : 0);
  let strictScope: { rank: number; scope_type: string; scope_value: string | null } | null = null;
  for (const rule of policies) {
    if (rule.effect !== 'allow' || rule.mode !== 'block') continue;
    if (rule.app_name === null && rule.publisher === null) continue;
    const rank = scopeRank(rule.scope_type);
    if (strictScope === null || rank >= strictScope.rank) strictScope = { rank, scope_type: rule.scope_type, scope_value: rule.scope_value };
  }
  const matches = (rule: { app_name: string | null; app_version: string | null; publisher: string | null }, app: { name: string; version: string; publisher: string }) =>
    (rule.app_name !== null || rule.publisher !== null)
    && (rule.app_name === null || rule.app_name.toLowerCase() === app.name.toLowerCase())
    && (rule.app_version === null || rule.app_version.toLowerCase() === app.version.toLowerCase())
    && (rule.publisher === null || rule.publisher.toLowerCase() === app.publisher.toLowerCase());

  let violation = false;
  for (const app of clean) {
    let explicitlyBlocked = false;
    let allowlisted = false;
    for (const rule of policies) {
      if (!matches(rule, app)) continue;
      if (rule.effect === 'block') { explicitlyBlocked = true; break; }
      if (rule.effect === 'allow' && strictScope !== null && rule.scope_type === strictScope.scope_type && rule.scope_value === strictScope.scope_value) allowlisted = true;
    }
    if (explicitlyBlocked || (strictScope !== null && !allowlisted)) { violation = true; break; }
  }
  const hasScopedRules = policies.some(rule => rule.app_name !== null || rule.publisher !== null) ? 1 : 0;
  statements.push(db.prepare("UPDATE computers SET policy_status=CASE WHEN ?=1 THEN 'violation' WHEN ?=1 THEN 'compliant' ELSE 'not_assigned' END WHERE id=?")
    .bind(violation ? 1 : 0, hasScopedRules, computerId));

  if (clean.length !== (oldCount?.total ?? 0)) {
    const computer = await db.prepare('SELECT hostname FROM computers WHERE id=?').bind(computerId).first<{ hostname: string }>();
    if (computer) {
      statements.push(db.prepare("INSERT INTO device_events(computer_id,event_type,severity,summary,dedupe_key) VALUES(?,'software_inventory_changed','info','Danh sách phần mềm đã cài đặt được đồng bộ',?)")
        .bind(computerId, `inventory:${computerId}:${now}`));
      statements.push(logActivityStatement(db, 'system', 'software_inventory_synced', computer.hostname));
    }
  }
  await db.batch(statements);
  return noContent();
}

export async function agentPolicies({ env }: Ctx, agent: AgentIdentity): Promise<Response> {
  await ensureSeeded(env);
  const { results } = await env.DB.prepare(
    "SELECT p.id,p.name,p.app_name,p.app_version,p.publisher,p.sha256,p.effect,p.mode,p.scope_type,p.scope_value FROM application_policies p JOIN computers c ON c.id=? WHERE p.enabled=1 AND ((p.scope_type='school') OR (p.scope_type='computer' AND p.scope_value=c.id) OR (p.scope_type='room' AND p.scope_value=c.room)) ORDER BY CASE p.effect WHEN 'block' THEN 0 ELSE 1 END,p.name COLLATE NOCASE",
  ).bind(agent.computer_id).all<AgentPolicyRow>();
  return json(results);
}

export async function agentDecisions({ env }: Ctx, agent: AgentIdentity): Promise<Response> {
  await ensureSeeded(env);
  const { results } = await env.DB.prepare("SELECT id,status AS decision,quarantine_path,original_path,sha256 FROM download_requests WHERE computer_id=? AND status<>'pending' AND decision_applied_at IS NULL ORDER BY detected_at")
    .bind(agent.computer_id).all();
  return json(results);
}

export async function agentDecisionAck({ req, env }: Ctx, agent: AgentIdentity): Promise<Response> {
  const input = await readJson<{ id?: unknown; applied?: unknown }>(req);
  const id = typeof input.id === 'string' ? input.id : '';
  if (input.applied !== true) throw conflict('Agent chưa áp dụng được quyết định');
  const result = await env.DB.prepare("UPDATE download_requests SET decision_applied_at=datetime('now') WHERE id=? AND computer_id=? AND status<>'pending' AND decision_applied_at IS NULL")
    .bind(id, agent.computer_id).run();
  if ((result.meta?.changes ?? 0) !== 1) throw conflict('Agent chưa áp dụng được quyết định');
  return noContent();
}

