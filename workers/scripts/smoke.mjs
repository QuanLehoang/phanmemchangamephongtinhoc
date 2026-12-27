#!/usr/bin/env node
// End-to-end smoke test for the School App Control API contract.
// Works against `wrangler dev` (default http://127.0.0.1:8787) and any other
// backend implementing docs/API_CONTRACT.md.
//
// Usage:
//   SAC_ADMIN_PASSWORD="<mat khau admin>" node scripts/smoke.mjs [baseUrl]
// Without SAC_ADMIN_PASSWORD the admin-only half of the flow is skipped.

const base = (process.argv[2] || process.env.SAC_API_BASE || 'http://127.0.0.1:8787').replace(/\/$/, '');
const adminUsername = process.env.SAC_ADMIN_USERNAME || 'thcskl';
const adminPassword = process.env.SAC_ADMIN_PASSWORD || '';

let passed = 0;
let failed = 0;
const failures = [];

function check(name, condition, detail = '') {
  if (condition) {
    passed += 1;
    console.log(`  PASS  ${name}`);
  } else {
    failed += 1;
    failures.push(name);
    console.log(`  FAIL  ${name}${detail ? ` — ${detail}` : ''}`);
  }
}

async function call(method, path, { token, body, raw, headers } = {}) {
  const response = await fetch(`${base}${path}`, {
    method,
    headers: {
      ...(body !== undefined || raw !== undefined ? { 'content-type': raw ? raw.type : 'application/json' } : {}),
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...headers,
    },
    body: raw ? raw.data : body !== undefined ? JSON.stringify(body) : undefined,
  });
  const type = response.headers.get('content-type') ?? '';
  let data = null;
  if (type.includes('application/json')) data = await response.json();
  else if (response.status !== 204) data = new Uint8Array(await response.arrayBuffer());
  return { status: response.status, data, headers: response.headers };
}

const epoch = Date.now().toString(36);
const rand64 = () => Array.from(crypto.getRandomValues(new Uint8Array(32)), byte => byte.toString(16).padStart(2, '0')).join('');

const teacher = { username: `smoke_${epoch}`.slice(0, 32), password: `Smoke-pass-${epoch}!` };

console.log(`Smoke test → ${base}`);

// 1. Public endpoints
{
  const health = await call('GET', '/api/health');
  check('health returns ok', health.status === 200 && health.data?.status === 'ok' && health.data?.service === 'school-app-control', JSON.stringify(health.data));

  const registration = await call('POST', '/api/auth/register', { body: { username: teacher.username, password: teacher.password } });
  check('register teacher → 201 + session', registration.status === 201 && registration.data?.token?.length === 64 && registration.data?.user?.role === 'teacher', JSON.stringify(registration.data));
  teacher.token = registration.data?.token;

  const me = await call('GET', '/api/auth/me', { token: teacher.token });
  check('auth/me returns teacher', me.status === 200 && me.data?.username === teacher.username);

  const wrong = await call('POST', '/api/auth/login', { body: { username: teacher.username, password: 'wrong-password-123' } });
  check('login with wrong password → 401', wrong.status === 401);

  const noAuth = await call('GET', '/api/computers');
  check('secured endpoint without token → 401', noAuth.status === 401);
}

if (!adminPassword) {
  console.log('\nSAC_ADMIN_PASSWORD chưa đặt — bỏ qua phần kiểm tra cần quyền Admin.');
  console.log(`\nKết quả: ${passed} pass, ${failed} fail`);
  process.exit(failed > 0 ? 1 : 0);
}

// 2. Admin login
const adminLogin = await call('POST', '/api/auth/login', { body: { username: adminUsername, password: adminPassword, remember: false } });
check('admin login → 200 admin session', adminLogin.status === 200 && adminLogin.data?.user?.role === 'admin', JSON.stringify(adminLogin.data));
if (adminLogin.status !== 200) {
  console.log(`\nKhông đăng nhập được admin "${adminUsername}". Chạy: npm run set-password -- --username ${adminUsername} --password "<mat khau>" --local`);
  process.exit(1);
}
const admin = { token: adminLogin.data.token };

// 3. Rooms & computers
const roomName = `Smoke Room ${epoch}`;
const room = await call('POST', '/api/rooms', { token: admin.token, body: { name: roomName } });
check('create room → 201 + join_code', room.status === 201 && /^\d{10}$/.test(room.data?.join_code ?? ''), JSON.stringify(room.data));
const rooms = await call('GET', '/api/rooms', { token: admin.token });
check('list rooms contains new room', rooms.status === 200 && rooms.data?.some(item => item.id === room.data?.id));

const hostname = `SMOKE-PC-${epoch.toUpperCase()}`.slice(0, 60);
const computer = await call('POST', '/api/computers', { token: admin.token, body: { hostname, room: roomName } });
check('create computer in room → 201 offline', computer.status === 201 && computer.data?.status === 'offline' && computer.data?.room === roomName, JSON.stringify(computer.data));
const computerId = computer.data?.id;

const moved = await call('PUT', `/api/computers/${computerId}/room`, { token: admin.token, body: { room: null } });
check('unassign computer from room', moved.status === 200 && moved.data?.room === null);
const movedBack = await call('PUT', `/api/computers/${computerId}/room`, { token: admin.token, body: { room: roomName } });
check('reassign computer to room', movedBack.status === 200 && movedBack.data?.room === roomName);

const deviceCode = await call('POST', `/api/computers/${computerId}/device-code`, { token: admin.token });
check('issue device code', deviceCode.status === 200 && deviceCode.data?.device_code?.length === 64);

// 3b. Enrollment by room join code
const joinCode = room.data?.join_code;
const enrolled = await call('POST', '/api/devices/enroll', { token: admin.token, body: { room_code: joinCode, hostname: `SMOKE-PC2-${epoch}`.slice(0, 60) } });
check('enroll by room join code → 201', enrolled.status === 201 && enrolled.data?.device_code?.length === 64 && enrolled.data?.room === roomName, JSON.stringify(enrolled.data));
if (enrolled.status === 201) await call('DELETE', `/api/computers/${enrolled.data.computer_id}`, { token: admin.token });

// 4. Provision agent + screen tokens
const setup = await call('POST', '/api/devices/setup', { token: admin.token, body: { device_code: deviceCode.data?.device_code, hostname } });
check('device setup → agent + screen tokens', setup.status === 200 && setup.data?.agent_token?.length === 64 && setup.data?.screen_token?.length === 64, JSON.stringify(setup.data));
const agentToken = setup.data?.agent_token;
const screenToken = setup.data?.screen_token;

// 5. Agent endpoints
const heartbeat = await call('POST', '/api/agent/heartbeat', {
  token: agentToken,
  body: { hostname, windows_user: 'STUDENT', operating_system: 'Windows 11', ip_address: '10.0.0.5', cpu: 'Intel', memory_gb: 8, disk_gb: 256 },
});
check('agent heartbeat → 204', heartbeat.status === 204, `status ${heartbeat.status}`);

const online = await call('GET', `/api/computers/${computerId}`, { token: admin.token });
check('computer becomes online after heartbeat', online.status === 200 && online.data?.status === 'online' && online.data?.windows_user === 'STUDENT');

const policies = await call('GET', '/api/agent/policies', { token: agentToken });
check('agent policies include seeded game blocklist', policies.status === 200 && Array.isArray(policies.data) && policies.data.some(p => p.id?.startsWith('builtin-game-')), `count ${policies.data?.length}`);

const event = await call('POST', '/api/agent/events', { token: agentToken, body: { event_type: 'smoke_test', severity: 'info', summary: 'Smoke test event', dedupe_key: `smoke:${epoch}` } });
check('agent event → 204', event.status === 204);
const eventDup = await call('POST', '/api/agent/events', { token: agentToken, body: { event_type: 'smoke_test', severity: 'info', summary: 'Smoke test event', dedupe_key: `smoke:${epoch}` } });
check('duplicate agent event is ignored (still 204)', eventDup.status === 204);

const apps = await call('POST', '/api/agent/applications', {
  token: agentToken,
  body: { apps: [
    { name: 'Google Chrome', version: '120.0', publisher: 'Google LLC' },
    { name: 'Roblox Player', version: '1.0', publisher: 'Roblox Corporation' },
  ] },
});
check('agent application snapshot → 204', apps.status === 204);
const afterApps = await call('GET', `/api/computers/${computerId}`, { token: admin.token });
check('blocked game marks computer policy_status=violation', afterApps.data?.policy_status === 'violation', afterApps.data?.policy_status);
const games = await call('GET', '/api/detected-games', { token: admin.token });
check('detected games include Roblox for this computer', games.status === 200 && games.data?.some(game => game.computer_id === computerId && game.game_id === 'roblox'));
const inventory = await call('GET', '/api/applications', { token: admin.token });
check('applications inventory lists installed apps', inventory.status === 200 && inventory.data?.some(app => app.computer_id === computerId && app.name === 'Google Chrome'));

// 6. Downloads quarantine + decisions
const cleanId = crypto.randomUUID();
const cleanSha = 'a'.repeat(64);
const cleanReport = await call('POST', '/api/agent/downloads', {
  token: agentToken,
  body: { id: cleanId, file_name: 'installer.exe', original_path: `C:\\Users\\STUDENT\\Downloads\\installer-${epoch}.exe`, quarantine_path: `C:\\ProgramData\\THCSKL\\Quarantine\\${cleanId}_installer.exe`, size_bytes: 1234, sha256: cleanSha, detected_at: new Date().toISOString(), scan_status: 'clean', scan_detail: 'Defender sạch' },
});
check('agent clean download report → 204', cleanReport.status === 204);
const downloads = await call('GET', '/api/download-requests', { token: admin.token });
const pendingDownload = downloads.data?.find(item => item.id === cleanId);
check('download appears pending', downloads.status === 200 && pendingDownload?.status === 'pending' && pendingDownload?.hostname === hostname, JSON.stringify(pendingDownload));
const approve = await call('POST', `/api/download-requests/${cleanId}/decision`, { token: admin.token, body: { decision: 'approved' } });
check('approve clean download → 204', approve.status === 204, `status ${approve.status}`);
const decisions = await call('GET', '/api/agent/decisions', { token: agentToken });
check('agent receives pending decision', decisions.status === 200 && decisions.data?.some(item => item.id === cleanId && item.decision === 'approved'));
const ack = await call('POST', '/api/agent/decision-ack', { token: agentToken, body: { id: cleanId, applied: true } });
check('agent decision ack → 204', ack.status === 204);

const gameReportId = crypto.randomUUID();
const gameReport = await call('POST', '/api/agent/downloads', {
  token: agentToken,
  body: { id: gameReportId, file_name: 'RobloxPlayerInstaller.exe', original_path: `C:\\Users\\STUDENT\\Downloads\\RobloxPlayerInstaller-${epoch}.exe`, quarantine_path: `C:\\ProgramData\\THCSKL\\Quarantine\\${gameReportId}_RobloxPlayerInstaller.exe`, size_bytes: 4321, sha256: 'b'.repeat(64), detected_at: new Date().toISOString(), scan_status: 'clean', scan_detail: null },
});
check('agent game download report → 204', gameReport.status === 204);
const downloadsAfterGame = await call('GET', '/api/download-requests', { token: admin.token });
const gameDownload = downloadsAfterGame.data?.find(item => item.id === gameReportId);
check('game installer auto-rejected by blocklist', gameDownload?.status === 'rejected' && /danh sách game/.test(gameDownload?.scan_detail ?? ''), JSON.stringify(gameDownload));
const forceApprove = await call('POST', `/api/download-requests/${gameReportId}/decision`, { token: admin.token, body: { decision: 'approved' } });
check('cannot approve auto-rejected game file → 409', forceApprove.status === 409, `status ${forceApprove.status}`);

// 7. Screen sharing + remote control
const session = await call('POST', '/api/screens/sessions', { token: admin.token, body: { computer_id: computerId, mode: 'control' } });
check('teacher creates control session → 201 pending', session.status === 201 && session.data?.status === 'pending', JSON.stringify(session.data));
const sessionId = session.data?.id;
const pendingSessions = await call('GET', '/api/screen-client/sessions', { token: screenToken });
check('screen client sees pending session', pendingSessions.status === 200 && pendingSessions.data?.some(item => item.id === sessionId && item.status === 'pending'));
const decision = await call('POST', '/api/screen-client/decision', { token: screenToken, body: { session_id: sessionId, accepted: true } });
check('student accepts session → 204', decision.status === 204);
const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xd9]);
const frame = await call('POST', `/api/screen-client/${sessionId}/frame`, { token: screenToken, raw: { type: 'image/jpeg', data: jpeg } });
check('screen client uploads JPEG frame → 204', frame.status === 204, `status ${frame.status}`);
const fetched = await call('GET', `/api/screens/${computerId}/frame`, { token: admin.token });
check('teacher fetches latest frame as JPEG', fetched.status === 200 && fetched.headers.get('content-type') === 'image/jpeg' && fetched.data?.length === jpeg.length);
const control = await call('POST', `/api/screens/sessions/${sessionId}/control`, { token: admin.token, body: { kind: 'move', x: 5000, y: 5000 } });
check('teacher control command → 202', control.status === 202 && typeof control.data?.id === 'string', JSON.stringify(control.data));
const commands = await call('GET', `/api/screen-client/${sessionId}/commands`, { token: screenToken });
check('screen client receives control command', commands.status === 200 && commands.data?.length === 1 && commands.data[0].command?.kind === 'move', JSON.stringify(commands.data));
const commandsAgain = await call('GET', `/api/screen-client/${sessionId}/commands`, { token: screenToken });
check('control command delivered only once', commandsAgain.status === 200 && commandsAgain.data?.length === 0);
const invalidControl = await call('POST', `/api/screens/sessions/${sessionId}/control`, { token: admin.token, body: { kind: 'key', key: 'WIN' } });
check('unsupported key command → 400', invalidControl.status === 400);
const ended = await call('DELETE', `/api/screens/sessions/${sessionId}`, { token: admin.token });
check('teacher ends session → 204', ended.status === 204);

// 8. Student channel
const studentToken = await call('POST', `/api/computers/${computerId}/student-token`, { token: admin.token });
check('issue student token', studentToken.status === 200 && studentToken.data?.student_token?.length === 64);
const studentLogin = await call('POST', '/api/student/login', { body: { student_token: studentToken.data?.student_token } });
check('student login → computer identity', studentLogin.status === 200 && studentLogin.data?.id === computerId && studentLogin.data?.hostname === hostname);
const alerts = await call('GET', '/api/student/game-alerts', { token: studentToken.data?.student_token });
check('student game alerts include installed game + auto-blocked file', alerts.status === 200 && alerts.data?.some(item => item.event_type === 'installed_game_detected') && alerts.data?.some(item => item.event_type === 'game_file_auto_blocked'));

// 9. Dashboard, events, policy rules
const dashboard = await call('GET', '/api/dashboard', { token: admin.token });
check('dashboard summary reflects data', dashboard.status === 200 && dashboard.data?.total_computers >= 1 && dashboard.data?.online_computers >= 1 && dashboard.data?.policy_violations >= 1, JSON.stringify(dashboard.data));
const events = await call('GET', '/api/device-events', { token: admin.token });
const alert = events.data?.find(item => item.computer_id === computerId && item.event_type === 'installed_game_detected');
check('device events list warning for installed game', events.status === 200 && Boolean(alert));
if (alert) {
  const acked = await call('POST', `/api/device-events/${alert.id}/acknowledge`, { token: admin.token });
  check('acknowledge device event → 204', acked.status === 204);
}
const policy = await call('POST', '/api/application-policies', { token: admin.token, body: { name: `Smoke block ${epoch}`, app_name: 'smoke-app.exe', app_version: null, publisher: null, sha256: null, effect: 'block', mode: 'warn', scope_type: 'room', scope_value: roomName, enabled: true, reason: 'smoke' } });
check('create application policy → 201', policy.status === 201 && policy.data?.scope_value === roomName, JSON.stringify(policy.data));
const policyUpdate = await call('PUT', `/api/application-policies/${policy.data?.id}`, { token: admin.token, body: { name: `Smoke block ${epoch}`, app_name: 'smoke-app.exe', app_version: null, publisher: null, sha256: null, effect: 'block', mode: 'block', scope_type: 'school', scope_value: null, enabled: true, reason: 'smoke' } });
check('update application policy → 200', policyUpdate.status === 200 && policyUpdate.data?.mode === 'block' && policyUpdate.data?.scope_value === null, JSON.stringify(policyUpdate.data));
const policyDelete = await call('DELETE', `/api/application-policies/${policy.data?.id}`, { token: admin.token });
check('delete application policy → 204', policyDelete.status === 204);
const builtinDelete = await call('DELETE', '/api/application-policies/builtin-game-roblox-00', { token: admin.token });
check('builtin game policy is protected → 400', builtinDelete.status === 400, `status ${builtinDelete.status}`);
const request = await call('POST', '/api/application-requests', { token: admin.token, body: { name: 'Notepad++', version: '8.6', publisher: 'Don Ho', reason: 'Cần cho tiết học', scope_type: 'school', scope_value: null } });
check('create application request → 201', request.status === 201 && request.data?.status === 'pending', JSON.stringify(request.data));
const requestApprove = await call('POST', `/api/application-requests/${request.data?.id}/decision`, { token: admin.token, body: { decision: 'approved', review_note: 'ok' } });
check('approve application request → 204', requestApprove.status === 204);
const gameRequest = await call('POST', '/api/application-requests', { token: admin.token, body: { name: 'Roblox', version: null, publisher: null, reason: 'Chơi', scope_type: 'school', scope_value: null } });
check('request for blocklisted game rejected → 400', gameRequest.status === 400, `status ${gameRequest.status}`);

// 10. Cleanup
await call('DELETE', `/api/computers/${computerId}`, { token: admin.token });
const roomDelete = await call('DELETE', `/api/rooms/${room.data?.id}`, { token: admin.token });
check('cleanup: computer + room deleted', roomDelete.status === 204);
const logout = await call('POST', '/api/auth/logout', { token: admin.token });
check('logout → 204', logout.status === 204);
const afterLogout = await call('GET', '/api/auth/me', { token: admin.token });
check('session revoked after logout → 401', afterLogout.status === 401);

console.log(`\nKết quả: ${passed} pass, ${failed} fail`);
if (failed > 0) console.log(`Lỗi: ${failures.join('; ')}`);
process.exit(failed > 0 ? 1 : 0);
