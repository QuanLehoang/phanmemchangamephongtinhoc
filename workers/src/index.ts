import { agentDecisions, agentDecisionAck, agentHeartbeat, agentPolicies, recordDownload, recordEvent, syncApplications } from './agent';
import { createApplicationPolicy, createApplicationRequest, decideApplicationRequest, deleteApplicationPolicy, listApplicationPolicies, listApplicationRequests, listApplications, listDetectedGames, updateApplicationPolicy } from './apps';
import { createComputer, createRoom, dashboard, enrollDevice, enrollWithCode, getComputer, issueAgentToken, issueDeviceCode, issueStudentToken, listComputers, listRooms, provisionDevice, removeComputer, removeRoom, rotateRoomCode, updateComputerRoom } from './computers';
import { currentUser, login, logout, register, studentLogin, withAgent, withScreenClient, withStudent, withUser } from './core';
import { agentTaskResult, agentTasks, cancelTask, createTask, listTasks } from './tasks';
import { acknowledgeEvent, decideDownload, listDownloads, listEvents, studentGameAlerts } from './events';
import { ApiError, json } from './http';
import { agentScreenCommands, agentScreenDecision, agentScreenFrame, agentScreenSessions, createScreenSession, endScreenSession, getScreenFrame, listScreenSessions, sendScreenControl } from './screens';
import type { Ctx, Env, Handler } from './types';

const MAX_BODY_BYTES = 800 * 1024;

interface Route { method: string; segments: string[]; handler: Handler }

const routes: Route[] = [];

function route(method: string, pattern: string, handler: Handler): void {
  routes.push({ method, segments: pattern.split('/').filter(Boolean), handler });
}

function findRoute(method: string, pathname: string): { route: Route; params: Record<string, string> } | null {
  const segments = pathname.split('/').filter(Boolean);
  for (const candidate of routes) {
    if (candidate.method !== method || candidate.segments.length !== segments.length) continue;
    const params: Record<string, string> = {};
    let matched = true;
    for (let i = 0; i < segments.length; i += 1) {
      const pattern = candidate.segments[i];
      if (pattern.startsWith(':')) params[pattern.slice(1)] = decodeURIComponent(segments[i]);
      else if (pattern !== segments[i]) { matched = false; break; }
    }
    if (matched) return { route: candidate, params };
  }
  return null;
}

// ── Public ───────────────────────────────────────────────────────────────────
route('GET', '/api/health', async () => json({ status: 'ok', service: 'school-app-control' }));
route('POST', '/api/auth/login', login);
route('POST', '/api/auth/register', register);
route('POST', '/api/student/login', studentLogin);

// ── Teacher / admin session ──────────────────────────────────────────────────
route('GET', '/api/auth/me', withUser(currentUser));
route('POST', '/api/auth/logout', logout);
route('GET', '/api/dashboard', withUser(dashboard));
route('GET', '/api/computers', withUser(listComputers));
route('POST', '/api/computers', withUser(createComputer));
route('GET', '/api/computers/:id', withUser(getComputer));
route('DELETE', '/api/computers/:id', withUser(removeComputer));
route('PUT', '/api/computers/:id/room', withUser(updateComputerRoom));
route('POST', '/api/computers/:id/agent-token', withUser(issueAgentToken));
route('POST', '/api/computers/:id/student-token', withUser(issueStudentToken));
route('POST', '/api/computers/:id/device-code', withUser(issueDeviceCode));
route('GET', '/api/rooms', withUser(listRooms));
route('POST', '/api/rooms', withUser(createRoom));
route('DELETE', '/api/rooms/:id', withUser(removeRoom));
route('POST', '/api/rooms/:id/join-code', withUser(rotateRoomCode));
route('POST', '/api/devices/setup', withUser(provisionDevice));
route('POST', '/api/devices/enroll', withUser(enrollWithCode));
route('POST', '/api/enroll', withUser(enrollDevice));
route('GET', '/api/download-requests', withUser(listDownloads));
route('POST', '/api/download-requests/:id/decision', withUser(decideDownload));
route('GET', '/api/applications', withUser(listApplications));
route('GET', '/api/detected-games', withUser(listDetectedGames));
route('GET', '/api/application-requests', withUser(listApplicationRequests));
route('POST', '/api/application-requests', withUser(createApplicationRequest));
route('POST', '/api/application-requests/:id/decision', withUser(decideApplicationRequest));
route('GET', '/api/application-policies', withUser(listApplicationPolicies));
route('POST', '/api/application-policies', withUser(createApplicationPolicy));
route('PUT', '/api/application-policies/:id', withUser(updateApplicationPolicy));
route('DELETE', '/api/application-policies/:id', withUser(deleteApplicationPolicy));
route('POST', '/api/computers/:id/tasks', withUser(createTask));
route('GET', '/api/computers/:id/tasks', withUser(listTasks));
route('DELETE', '/api/computers/:id/tasks/:task_id', withUser(cancelTask));
route('GET', '/api/agent/tasks', withAgent(agentTasks));
route('POST', '/api/agent/tasks/:id/result', withAgent(agentTaskResult));
route('GET', '/api/device-events', withUser(listEvents));
route('POST', '/api/device-events/:id/acknowledge', withUser(acknowledgeEvent));
route('GET', '/api/screens/sessions', withUser(listScreenSessions));
route('POST', '/api/screens/sessions', withUser(createScreenSession));
route('DELETE', '/api/screens/sessions/:id', withUser(endScreenSession));
route('GET', '/api/screens/:computer_id/frame', withUser(getScreenFrame));
route('POST', '/api/screens/sessions/:id/control', withUser(sendScreenControl));

// ── Windows Agent (agent token) ──────────────────────────────────────────────
route('POST', '/api/agent/heartbeat', withAgent(agentHeartbeat));
route('POST', '/api/agent/downloads', withAgent(recordDownload));
route('POST', '/api/agent/events', withAgent(recordEvent));
route('POST', '/api/agent/applications', withAgent(syncApplications));
route('GET', '/api/agent/policies', withAgent(agentPolicies));
route('GET', '/api/agent/decisions', withAgent(agentDecisions));
route('POST', '/api/agent/decision-ack', withAgent(agentDecisionAck));

// ── Screen Client (screen token) ─────────────────────────────────────────────
route('GET', '/api/screen-client/sessions', withScreenClient(agentScreenSessions));
route('POST', '/api/screen-client/decision', withScreenClient(agentScreenDecision));
route('POST', '/api/screen-client/:session_id/frame', withScreenClient(agentScreenFrame));
route('GET', '/api/screen-client/:session_id/commands', withScreenClient(agentScreenCommands));

// ── Student channel (student device token) ───────────────────────────────────
route('GET', '/api/student/me', withStudent(async (_ctx, student) => json({ id: student.computer_id, hostname: student.hostname })));
route('GET', '/api/student/game-alerts', withStudent(studentGameAlerts));

function applyCors(req: Request, env: Env, response: Response): Response {
  const allowed = (env.CORS_ORIGINS ?? '*').split(',').map(value => value.trim()).filter(Boolean);
  const origin = req.headers.get('origin');
  const headers = new Headers(response.headers);
  if (allowed.includes('*')) {
    headers.set('access-control-allow-origin', '*');
  } else if (origin && allowed.includes(origin)) {
    headers.set('access-control-allow-origin', origin);
    headers.append('vary', 'Origin');
  }
  headers.set('access-control-allow-methods', 'GET, POST, PUT, DELETE, OPTIONS');
  headers.set('access-control-allow-headers', 'content-type, authorization');
  headers.set('access-control-max-age', '86400');
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

async function handle(req: Request, env: Env): Promise<Response> {
  const url = new URL(req.url);
  const length = Number(req.headers.get('content-length') ?? '0');
  if (Number.isFinite(length) && length > MAX_BODY_BYTES) throw new ApiError(413, 'Dữ liệu gửi lên vượt quá giới hạn 800 KB');
  const found = findRoute(req.method, url.pathname);
  if (!found) return json({ error: 'Không tìm thấy dữ liệu' }, 404);
  const ctx: Ctx = { req, env, url, params: found.params };
  return found.route.handler(ctx);
}

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    if (req.method === 'OPTIONS') {
      return applyCors(req, env, new Response(null, { status: 204 }));
    }
    try {
      return applyCors(req, env, await handle(req, env));
    } catch (error) {
      if (error instanceof ApiError) {
        return applyCors(req, env, json({ error: error.message }, error.status));
      }
      console.error('unhandled error', error);
      return applyCors(req, env, json({ error: 'Lỗi máy chủ. Xem nhật ký Worker để biết thêm chi tiết.' }, 500));
    }
  },
} satisfies ExportedHandler<Env>;
