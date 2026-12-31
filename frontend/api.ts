import schoolApiOrigin from './school-api-origin.txt?raw'

export const schoolApiBase = schoolApiOrigin.trim()
const schoolWebBase = 'https://quanlihongmaythcskl.pages.dev'

export function resolveServerOrigin(origin: string) {
  return origin === schoolWebBase ? schoolApiBase : origin
}

export type Computer = {
  id: string
  hostname: string
  ip_address: string | null
  windows_user: string | null
  operating_system: string | null
  cpu: string | null
  memory_gb: number | null
  disk_gb: number | null
  room: string | null
  status: 'online' | 'offline'
  last_seen: string | null
  last_inventory_at: string | null
  policy_status: string
}

export type Activity = {
  id: number
  action: string
  subject: string
  created_at: string
}

export type Room = { id: string; name: string; computer_count: number; join_code?: string | null }
export type RemoteTask = {
  id: string; computer_id: string; kind: 'command' | 'list_dir'
  payload: { command?: string; path?: string }
  status: 'pending' | 'running' | 'done' | 'failed' | 'denied' | 'cancelled'
  result: { stdout?: string; stderr?: string; error?: string; path?: string; entries?: DirEntry[] } | null
  exit_code: number | null; created_by: string; created_at: string; completed_at: string | null
}
export type DirEntry = { name: string; is_dir: boolean; size_bytes: number }
export type ScreenSession = { id: string; computer_id: string; hostname: string; room: string | null; teacher: string; mode: 'view' | 'control'; status: 'pending' | 'active'; created_at: string; expires_at: string }
export type ScreenControlCommand = { kind: 'move' | 'click' | 'key' | 'scroll'; x?: number; y?: number; button?: 'left' | 'right'; key?: string; delta?: number }
export type DownloadRequest = {
  id: string; computer_id: string; hostname: string; file_name: string; original_path: string
  size_bytes: number; sha256: string; detected_at: string; scan_status: 'clean' | 'threat' | 'unavailable' | 'error'
  scan_detail: string | null; status: 'pending' | 'approved' | 'rejected'; reviewed_by: string | null; reviewed_at: string | null
}
export type InstalledApplication = { computer_id: string; hostname: string; room: string | null; name: string; version: string | null; publisher: string | null; installed: boolean; first_seen: string; last_seen: string }
export type DetectedGame = { computer_id: string; hostname: string; room: string | null; game_id: string; game_name: string; installed_name: string; version: string | null; publisher: string | null; first_seen: string; last_seen: string }
export type StudentComputer = { id: string; hostname: string }
export type DeviceEnrollment = { computer_id: string; hostname: string; room: string; device_code: string }
export type ApplicationRequest = {
  id: string; name: string; version: string | null; publisher: string | null; reason: string
  scope_type: 'school' | 'room' | 'computer'; scope_value: string | null; status: 'pending' | 'approved' | 'rejected'
  submitted_by: string; reviewed_by: string | null; review_note: string | null; submitted_at: string; reviewed_at: string | null
}
export type ApplicationPolicy = {
  id: string; name: string; app_name: string | null; app_version: string | null; publisher: string | null; sha256: string | null
  effect: 'allow' | 'block'; mode: 'audit' | 'warn' | 'block'; scope_type: 'school' | 'room' | 'computer'
  scope_value: string | null; enabled: boolean; reason: string | null; created_by: string; created_at: string; updated_at: string
}
export type ApplicationPolicyInput = Omit<ApplicationPolicy, 'id' | 'created_by' | 'created_at' | 'updated_at'>
export type DeviceEvent = {
  id: number; computer_id: string; hostname: string; event_type: string; severity: 'info' | 'warning' | 'critical'
  summary: string; details: string | null; created_at: string; acknowledged_by: string | null; acknowledged_at: string | null
}
export type AuthUser = { id: string; username: string; role: 'admin' | 'teacher' | 'student' }
export type AuthSession = { token: string; user: AuthUser }

export type Dashboard = {
  total_computers: number
  online_computers: number
  offline_computers: number
  detected_apps: number
  pending_apps: number
  security_alerts: number
  policy_violations: number
  recent_activity: Activity[]
}

declare global {
  interface Window {
    __TAURI__?: { core?: { invoke: (command: string, args?: Record<string, unknown>) => Promise<unknown> } }
  }
}

const tokenKey = 'sac.session.token'
const userKey = 'sac.session.user'
const serverKey = 'sac.server.base'

export function configuredServerBase() {
  const configured = (import.meta.env.VITE_API_BASE_URL || '').trim().replace(/\/$/, '')
  return resolveServerOrigin(configured || (window.__TAURI__?.core?.invoke ? schoolApiBase : ''))
}
export function getServerBase() {
  return (localStorage.getItem(serverKey) || configuredServerBase()).replace(/\/$/, '')
}
export function saveServerBase(value: string) {
  const base = value.trim().replace(/\/$/, '')
  if (base !== getServerBase()) clearAuth()
  localStorage.setItem(serverKey, base)
}

export function getAuthToken() { return sessionStorage.getItem(tokenKey) ?? localStorage.getItem(tokenKey) }
export function getCachedUser(): AuthUser | null {
  try { const value = sessionStorage.getItem(userKey) ?? localStorage.getItem(userKey); return value ? JSON.parse(value) as AuthUser : null }
  catch { return null }
}
export function saveAuth(session: AuthSession, remember: boolean) {
  clearAuth()
  const storage = remember ? localStorage : sessionStorage
  storage.setItem(tokenKey, session.token)
  storage.setItem(userKey, JSON.stringify(session.user))
}
export function clearAuth() {
  for (const storage of [sessionStorage, localStorage]) {
    storage.removeItem(tokenKey)
    storage.removeItem(userKey)
  }
}

async function fetchApi(base: string, path: string, init?: RequestInit, token?: string | null) {
  if (base === schoolApiBase && window.__TAURI__?.core?.invoke) {
    const result = await desktopInvoke<ArrayBuffer | number[]>('request_school_api', {
      path,
      method: init?.method ?? 'GET',
      token: token || null,
      body: typeof init?.body === 'string' ? init.body : null,
    })
    const bytes = new Uint8Array(result as ArrayBuffer)
    if (bytes.byteLength < 2) throw new Error('Phản hồi API trung tâm không hợp lệ.')
    const status = new DataView(bytes.buffer, bytes.byteOffset).getUint16(0)
    const type = path.endsWith('/frame') && status === 200 ? 'image/jpeg' : 'application/json'
    return new Response(bytes.byteLength === 2 ? null : bytes.slice(2), {
      status,
      headers: { 'content-type': type },
    })
  }
  const headers = new Headers(init?.headers)
  if (typeof init?.body === 'string') headers.set('content-type', 'application/json')
  if (token) headers.set('authorization', `Bearer ${token}`)
  return fetch(`${base}${path}`, { ...init, headers })
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const token = getAuthToken()
  const base=getServerBase()
  if(!base) throw new Error('Chưa cấu hình địa chỉ máy chủ API. Đặt VITE_API_BASE_URL hoặc nhập địa chỉ máy chủ ở màn hình đăng nhập.')
  const response = await fetchApi(base, `/api${path}`, init, token)

  if (!response.ok) {
    const body = await response.json().catch(() => ({}))
    if (response.status === 401 && token && token === getAuthToken() && base === getServerBase() && path !== '/auth/login' && path !== '/auth/register' && path !== '/student/login') {
      clearAuth()
      window.dispatchEvent(new Event('sac-auth-expired'))
    }
    throw new Error(body.error ?? `Request failed (${response.status})`)
  }

  if (response.status === 204) return undefined as T
  return response.json() as Promise<T>
}

export const api = {
  discoverCentralServer: (roomCode?: string) => desktopInvoke<string>('discover_central_server', { roomCode: roomCode || null }),
  machineHostname: () => desktopInvoke<string>('machine_hostname'),
  desktopAvailable: () => Boolean(window.__TAURI__?.core?.invoke),
  startupEnabled: () => desktopInvoke<boolean>('startup_enabled'),
  setStartupEnabled: (enabled: boolean) => desktopInvoke<void>('set_startup_enabled', { enabled }),
  checkAgentInstaller: () => desktopInvoke<void>('check_agent_installer'),
  installStudentAgent: (apiBase: string, agentToken: string, screenToken: string) => desktopInvoke<void>('install_student_agent', { apiBase, agentToken, screenToken }),
  health: async (base = getServerBase()) => {
    if (!base) throw new Error('Chưa nhập địa chỉ API trung tâm.')
    const response = await fetchApi(base, '/api/health', {
      cache: 'no-store',
      redirect: 'error',
      signal: AbortSignal.timeout(5000),
    })
    if (!response.ok) throw new Error(`Máy chủ trả về HTTP ${response.status}.`)
    const health = await response.json()
    if (health?.status !== 'ok' || health?.service !== 'school-app-control') {
      throw new Error('Địa chỉ này không trả về trạng thái của máy chủ THCSKL.')
    }
    return { status: 'ok', service: 'school-app-control' }
  },
  login: (username: string, password: string, remember: boolean) => request<AuthSession>('/auth/login', { method: 'POST', body: JSON.stringify({ username, password, remember }) }),
  register: (username: string, password: string) => request<AuthSession>('/auth/register', { method: 'POST', body: JSON.stringify({ username, password }) }),
  me: () => request<AuthUser>('/auth/me', { signal: AbortSignal.timeout(8000) }),
  studentLogin: (student_token: string) => request<StudentComputer>('/student/login', { method: 'POST', body: JSON.stringify({ student_token }) }),
  studentMe: () => request<StudentComputer>('/student/me', { signal: AbortSignal.timeout(8000) }),
  studentGameAlerts: () => request<DeviceEvent[]>('/student/game-alerts'),
  logout: () => request<void>('/auth/logout', { method: 'POST', signal: AbortSignal.timeout(5000) }),
  dashboard: () => request<Dashboard>('/dashboard'),
  computers: () => request<Computer[]>('/computers'),
  computer: (id: string) => request<Computer>(`/computers/${id}`),
  rooms: () => request<Room[]>('/rooms'),
  downloads: () => request<DownloadRequest[]>('/download-requests'),
  decideDownload: (id: string, decision: 'approved' | 'rejected') => request<void>(`/download-requests/${id}/decision`, { method: 'POST', body: JSON.stringify({ decision }) }),
  applications: () => request<InstalledApplication[]>('/applications'),
  detectedGames: () => request<DetectedGame[]>('/detected-games'),
  applicationRequests: () => request<ApplicationRequest[]>('/application-requests'),
  createApplicationRequest: (body: { name: string; version: string | null; publisher: string | null; reason: string; scope_type: string; scope_value: string | null }) => request<ApplicationRequest>('/application-requests', { method: 'POST', body: JSON.stringify(body) }),
  decideApplicationRequest: (id: string, decision: 'approved' | 'rejected', review_note: string | null) => request<void>(`/application-requests/${id}/decision`, { method: 'POST', body: JSON.stringify({ decision, review_note }) }),
  applicationPolicies: () => request<ApplicationPolicy[]>('/application-policies'),
  createApplicationPolicy: (body: ApplicationPolicyInput) => request<ApplicationPolicy>('/application-policies', { method: 'POST', body: JSON.stringify(body) }),
  updateApplicationPolicy: (id: string, body: ApplicationPolicyInput) => request<ApplicationPolicy>(`/application-policies/${id}`, { method: 'PUT', body: JSON.stringify(body) }),
  deleteApplicationPolicy: (id: string) => request<void>(`/application-policies/${id}`, { method: 'DELETE' }),
  deviceEvents: () => request<DeviceEvent[]>('/device-events'),
  acknowledgeDeviceEvent: (id: number) => request<void>(`/device-events/${id}/acknowledge`, { method: 'POST' }),
  issueDeviceCode: (computerId: string) => request<{ device_code: string }>(`/computers/${computerId}/device-code`, { method: 'POST' }),
  setupDevice: (device_code: string, hostname: string) => request<{ agent_token: string; screen_token: string }>('/devices/setup', { method: 'POST', body: JSON.stringify({ device_code, hostname }) }),
  createTask: (computerId: string, kind: 'command' | 'list_dir', payload: { command?: string; path?: string }) =>
    request<RemoteTask>(`/computers/${computerId}/tasks`, { method: 'POST', body: JSON.stringify({ kind, payload }) }),
  listTasks: (computerId: string) => request<RemoteTask[]>(`/computers/${computerId}/tasks`),
  cancelTask: (computerId: string, taskId: string) => request<void>(`/computers/${computerId}/tasks/${taskId}`, { method: 'DELETE' }),
  screenSessions: () => request<ScreenSession[]>('/screens/sessions'),
  createScreenSession: (computer_id: string, mode: 'view' | 'control') => request<ScreenSession>('/screens/sessions', { method: 'POST', body: JSON.stringify({ computer_id, mode }) }),
  endScreenSession: (id: string) => request<void>(`/screens/sessions/${id}`, { method: 'DELETE' }),
  screenFrame: async (computerId: string) => {
    const response = await fetchApi(getServerBase(), `/api/screens/${encodeURIComponent(computerId)}/frame`, { cache: 'no-store' }, getAuthToken())
    if (!response.ok) throw new Error(`Không nhận được ảnh màn hình (${response.status})`)
    return URL.createObjectURL(await response.blob())
  },
  sendScreenControl: (sessionId: string, command: ScreenControlCommand) => request<{ id: string }>(`/screens/sessions/${sessionId}/control`, { method: 'POST', body: JSON.stringify(command) }),
  addRoom: (name: string) => request<Room>('/rooms', { method: 'POST', body: JSON.stringify({ name }) }),
  rotateRoomCode: (id: string) => request<{ join_code: string }>(`/rooms/${id}/join-code`, { method: 'POST' }),
  deleteRoom: (id: string) => request<void>(`/rooms/${id}`, { method: 'DELETE' }),
  updateComputerRoom: (id: string, room: string | null) =>
    request<Computer>(`/computers/${id}/room`, { method: 'PUT', body: JSON.stringify({ room }) }),
  addComputer: (body: Partial<Computer> & { hostname: string }) =>
    request<Computer>('/computers', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  enrollDevice: (room_code: string, hostname: string) => request<DeviceEnrollment>('/devices/enroll', { method: 'POST', body: JSON.stringify({ room_code, hostname }) }),
  deleteComputer: (id: string) =>
    request<void>(`/computers/${id}`, { method: 'DELETE' }),
}

async function desktopInvoke<T>(command: string, args?: Record<string, unknown>): Promise<T> {
  const invoke=window.__TAURI__?.core?.invoke
  if(!invoke) throw new Error('Chức năng này cần chạy trong THCSKL.exe trên Windows.')
  try { return await invoke(command, args) as T }
  catch (cause) { if (typeof cause === 'string') throw new Error(cause); throw cause }
}
