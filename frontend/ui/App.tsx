import { useCallback, useEffect, useMemo, useState } from 'react'
import schoolLogo from '../assets/logo-thcskl.png'
import {
  Activity, AlertTriangle, AppWindow, ArrowDownAZ, Download,
  Check, ChevronLeft, ChevronRight, Clock3, Computer, DoorOpen, Gamepad2, LogOut,
  LayoutDashboard, ListFilter, Menu, Monitor, MoreHorizontal, Plus, RefreshCw,
  Search, ShieldAlert, ShieldCheck, Trash2, Users, Wifi, WifiOff, X, ClipboardCheck,
} from 'lucide-react'
import { api, clearAuth, configuredServerBase, getAuthToken, getCachedUser, getServerBase, resolveServerOrigin, saveAuth, saveServerBase, schoolApiBase, type ApplicationPolicy, type ApplicationPolicyInput, type ApplicationRequest, type AuthSession, type AuthUser, type Computer as Pc, type Dashboard, type Room, type DownloadRequest as DownloadItem, type DeviceEnrollment, type DeviceEvent, type DetectedGame, type InstalledApplication, type StudentComputer } from '../api'
import { ApplicationPoliciesView, ApplicationRequestsView, ApplicationsView, DetectedGamesView, SecurityAlertsView, StudentGameAlertsView } from './ApplicationControl'
import { ScreenSharingView } from './ScreenSharing'
import { RemoteTasks } from './RemoteTasks'
import { LessonReadinessView } from './LessonReadiness'
import { GlassDialog } from './GlassDialog'

type Page = 'Tổng quan' | 'Máy tính' | 'Phòng máy' | 'Màn hình lớp học' | 'Chuẩn bị tiết học' | 'Yêu cầu tải' | 'Nhật ký máy' | 'Ứng dụng' | 'Game đã phát hiện' | 'Chờ phê duyệt' | 'Danh sách chặn' | 'Cảnh báo bảo mật' | 'Chính sách'
const pageItems = [
  { title: 'Tổng quan', icon: LayoutDashboard },
  { title: 'Máy tính', icon: Monitor },
  { title: 'Phòng máy', icon: Users },
  { title: 'Màn hình lớp học', icon: Monitor },
  { title: 'Chuẩn bị tiết học', icon: ClipboardCheck },
  { title: 'Yêu cầu tải', icon: Download },
  { title: 'Nhật ký máy', icon: Activity },
  { title: 'Game đã phát hiện', icon: Gamepad2 },
] as const
const controlPageItems = [
  { title: 'Ứng dụng', icon: AppWindow },
  { title: 'Chờ phê duyệt', icon: Clock3 },
  { title: 'Danh sách chặn', icon: ShieldAlert },
  { title: 'Cảnh báo bảo mật', icon: AlertTriangle },
  { title: 'Chính sách', icon: ShieldCheck },
] as const
const emptyDashboard: Dashboard = {
  total_computers: 0, online_computers: 0, offline_computers: 0,
  detected_apps: 0, pending_apps: 0, security_alerts: 0,
  policy_violations: 0, recent_activity: [],
}
const pageSize = 10

function App() {
  const [user, setUser] = useState<AuthUser | null>(null)
  const [authLoading, setAuthLoading] = useState(() => Boolean(getAuthToken()))
  const [dashboard, setDashboard] = useState(emptyDashboard)
  const [computers, setComputers] = useState<Pc[]>([])
  const [rooms, setRooms] = useState<Room[]>([])
  const [downloadRequests, setDownloadRequests] = useState<DownloadItem[]>([])
  const [deviceEvents, setDeviceEvents] = useState<DeviceEvent[]>([])
  const [applications, setApplications] = useState<InstalledApplication[]>([])
  const [detectedGames, setDetectedGames] = useState<DetectedGame[]>([])
  const [studentAlerts, setStudentAlerts] = useState<DeviceEvent[]>([])
  const [applicationRequests, setApplicationRequests] = useState<ApplicationRequest[]>([])
  const [applicationPolicies, setApplicationPolicies] = useState<ApplicationPolicy[]>([])
  const [page, setPage] = useState<Page>('Tổng quan')
  const [loading, setLoading] = useState(true)
  const [serverOnline, setServerOnline] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [lastUpdated, setLastUpdated] = useState<Date | null>(null)
  const [search, setSearch] = useState('')
  const [statusFilter, setStatusFilter] = useState('all')
  const [roomFilter, setRoomFilter] = useState('all')
  const [sortAscending, setSortAscending] = useState(true)
  const [currentPage, setCurrentPage] = useState(1)
  const [mobileNavOpen, setMobileNavOpen] = useState(false)
  const [showAddComputer, setShowAddComputer] = useState(false)
  const [showEnrollComputer, setShowEnrollComputer] = useState(false)
  const [deviceSetupCode, setDeviceSetupCode] = useState<string | null>(null)
  const [showAddRoom, setShowAddRoom] = useState(false)
  const [roomCodeDialog, setRoomCodeDialog] = useState<{ roomName: string; code: string } | null>(null)
  const [selectedComputer, setSelectedComputer] = useState<Pc | null>(null)
  const [requestPrefill, setRequestPrefill] = useState<InstalledApplication | null>(null)

  const loadData = useCallback(async (silent = false) => {
    if (!silent) setLoading(true)
    try {
      const [health, summary, computerList, roomList, downloads, events, appList, gameList, appRequests, policies] = await Promise.all([
        api.health(), api.dashboard(), api.computers(), api.rooms(), api.downloads(), api.deviceEvents(),
        api.applications(), api.detectedGames(), api.applicationRequests(), api.applicationPolicies(),
      ])
      setServerOnline(health.status === 'ok')
      setDashboard(summary)
      setComputers(computerList)
      setRooms(roomList)
      setDownloadRequests(downloads)
      setDeviceEvents(events)
      setApplications(appList)
      setDetectedGames(gameList)
      setApplicationRequests(appRequests)
      setApplicationPolicies(policies)
      setLastUpdated(new Date())
      setError('')
    } catch (cause) {
      setServerOnline(false)
      setError(cause instanceof Error ? cause.message : 'Không thể kết nối máy chủ')
    } finally {
      if (!silent) setLoading(false)
    }
  }, [])

  const loadStudentAlerts = useCallback(async (silent = false) => {
    if (!silent) setLoading(true)
    try {
      const [health, alerts] = await Promise.all([api.health(), api.studentGameAlerts()])
      setServerOnline(health.status === 'ok')
      setStudentAlerts(alerts)
      setLastUpdated(new Date())
      setError('')
    } catch (cause) {
      setServerOnline(false)
      setError(cause instanceof Error ? cause.message : 'Không tải được cảnh báo của máy này')
    } finally { if (!silent) setLoading(false) }
  }, [])

  useEffect(() => {
    const expired = () => { setUser(null); setAuthLoading(false); setError('Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.') }
    window.addEventListener('sac-auth-expired', expired)
    return () => window.removeEventListener('sac-auth-expired', expired)
  }, [])

  useEffect(() => {
    const token = getAuthToken()
    if (!token) { setAuthLoading(false); return }
    const cached = getCachedUser()
    let active = true
    let retry: number | undefined
    const restore = async () => {
      try {
        const account = cached?.role === 'student'
          ? await api.studentMe().then((computer: StudentComputer) => ({ id: computer.id, username: computer.hostname, role: 'student' as const }))
          : await api.me()
        if (active && getAuthToken() === token) { setUser(account); setAuthLoading(false); setError('') }
      } catch {
        if (active && getAuthToken() === token) {
          setError('Đang chờ máy chủ để khôi phục phiên đăng nhập…')
          retry = window.setTimeout(() => void restore(), 5000)
        }
      }
    }
    void restore()
    return () => { active = false; window.clearTimeout(retry) }
  }, [])

  useEffect(() => {
    if (!user) { setLoading(false); return }
    if (user.role === 'student') {
      void loadStudentAlerts()
      const timer = window.setInterval(() => void loadStudentAlerts(true), 15_000)
      return () => window.clearInterval(timer)
    }
    void loadData()
    const timer = window.setInterval(() => void loadData(true), 15_000)
    return () => window.clearInterval(timer)
  }, [loadData, loadStudentAlerts, user])

  useEffect(() => {
    if (!notice) return
    const timer = window.setTimeout(() => setNotice(''), 3500)
    return () => window.clearTimeout(timer)
  }, [notice])

  const filteredComputers = useMemo(() => {
    const query = search.trim().toLocaleLowerCase('vi-VN')
    return computers
      .filter(pc => !query || [pc.hostname, pc.ip_address, pc.room, pc.windows_user]
        .some(value => value?.toLocaleLowerCase('vi-VN').includes(query)))
      .filter(pc => statusFilter === 'all' || pc.status === statusFilter)
      .filter(pc => roomFilter === 'all' || (roomFilter === '__unassigned' ? !pc.room : pc.room === roomFilter))
      .sort((a, b) => a.hostname.localeCompare(b.hostname, 'vi') * (sortAscending ? 1 : -1))
  }, [computers, search, statusFilter, roomFilter, sortAscending])
  const maxPage = Math.max(1, Math.ceil(filteredComputers.length / pageSize))
  const safePage = Math.min(currentPage, maxPage)
  const visibleComputers = filteredComputers.slice((safePage - 1) * pageSize, safePage * pageSize)
  const onlinePercent = dashboard.total_computers
    ? Math.round((dashboard.online_computers / dashboard.total_computers) * 100)
    : 0

  useEffect(() => setCurrentPage(1), [search, statusFilter, roomFilter])

  const addComputer = async (input: { hostname: string; ip_address: string | null; room: string | null }) => {
    await api.addComputer(input)
    setShowAddComputer(false)
    setNotice(`Đã thêm máy ${input.hostname}`)
    await loadData(true)
  }
  const addRoom = async (name: string) => {
    const room = await api.addRoom(name)
    setShowAddRoom(false)
    setNotice(`Đã tạo phòng ${name}`)
    if (room.join_code) setRoomCodeDialog({ roomName: room.name, code: room.join_code })
    await loadData(true)
  }
  const rotateRoomCode = async (room: Room) => {
    try {
      const result = await api.rotateRoomCode(room.id)
      setRoomCodeDialog({ roomName: room.name, code: result.join_code })
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Không thể cấp mã phòng')
    }
  }
  const enrollDevice = async (roomCode: string, hostname: string): Promise<DeviceEnrollment> => {
    const result = await api.enrollDevice(roomCode, hostname)
    setNotice(`Đã đăng ký ${result.hostname} vào ${result.room}`)
    await loadData(true)
    return result
  }
  const deleteComputer = async (pc: Pc) => {
    if (!window.confirm(`Xóa đăng ký máy “${pc.hostname}” khỏi hệ thống?`)) return
    try {
      await api.deleteComputer(pc.id)
      if (selectedComputer?.id === pc.id) setSelectedComputer(null)
      setNotice(`Đã xóa máy ${pc.hostname}`)
      await loadData(true)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Không thể xóa máy tính')
    }
  }
  const deleteRoom = async (room: Room) => {
    const suffix = room.computer_count
      ? ` ${room.computer_count} máy trong phòng sẽ được chuyển sang “Chưa phân phòng”.`
      : ''
    if (!window.confirm(`Xóa phòng “${room.name}”?${suffix}`)) return
    try {
      await api.deleteRoom(room.id)
      setNotice(`Đã xóa phòng ${room.name}`)
      await loadData(true)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Không thể xóa phòng máy')
    }
  }

  const startApplicationRequest = (app?: InstalledApplication) => { setRequestPrefill(app || null); setPage('Chờ phê duyệt') }
  const submitApplicationRequest = async (input: { name: string; version: string | null; publisher: string | null; reason: string; scope_type: string; scope_value: string | null }) => {
    await api.createApplicationRequest(input); setRequestPrefill(null); setNotice(`Đã gửi yêu cầu ${input.name}`); await loadData(true)
  }
  const decideApplicationRequest = async (item: ApplicationRequest, decision: 'approved' | 'rejected', note: string | null) => {
    await api.decideApplicationRequest(item.id, decision, note); setNotice(decision === 'approved' ? `Đã duyệt ${item.name}` : `Đã từ chối ${item.name}`); await loadData(true)
  }
  const saveApplicationPolicy = async (id: string | null, value: ApplicationPolicyInput) => {
    if (id) await api.updateApplicationPolicy(id, value); else await api.createApplicationPolicy(value)
    setNotice(id ? 'Đã cập nhật quy tắc' : 'Đã tạo quy tắc'); await loadData(true)
  }
  const deleteApplicationPolicy = async (policy: ApplicationPolicy) => {
    if (!window.confirm(`Xóa quy tắc “${policy.name}”?`)) return
    await api.deleteApplicationPolicy(policy.id); setNotice(`Đã xóa quy tắc ${policy.name}`); await loadData(true)
  }
  const acknowledgeDeviceEvent = async (event: DeviceEvent) => {
    await api.acknowledgeDeviceEvent(event.id); setNotice(`Đã đánh dấu xử lý cảnh báo trên ${event.hostname}`); await loadData(true)
  }

  const isAdmin = user?.role === 'admin'
  const canManage = user?.role === 'admin' || user?.role === 'teacher'
  const acceptSession = (session: AuthSession, remember: boolean) => { saveAuth(session, remember); setUser(session.user); setError('') }
  const signOut = async () => {
    const role = user?.role ?? getCachedUser()?.role
    if (role !== 'student') { try { await api.logout() } catch { /* Clear this device's token if the server is unavailable. */ } }
    clearAuth()
    setUser(null)
    setAuthLoading(false)
    setError('')
    setPage('Tổng quan')
  }

  if (authLoading) return <div className="auth-loading"><div className="brand-mark"><Monitor size={21} /></div><b>{error || 'Đang xác thực phiên làm việc…'}</b><button type="button" className="btn secondary" onClick={() => void signOut()}>Đăng xuất khỏi thiết bị này</button></div>
  if (!user) return <AuthScreen initialError={error} onSuccess={acceptSession} />
  if (user.role === 'student') return <div className="student-shell">
    <header className="student-topbar glass-surface"><div className="student-brand"><img className="school-brand-logo" src={schoolLogo} alt="Logo THCS Kim Liên" /><div><b>THCS Kim Liên</b><small>{user.username}</small></div></div><div className="top-actions"><span className={`connection ${serverOnline ? '' : 'offline'}`}><i />{serverOnline ? 'Đang kết nối' : 'Mất kết nối'}</span><button className="btn secondary refresh-btn" onClick={() => void loadStudentAlerts()} disabled={loading}><RefreshCw size={15} className={loading ? 'spin' : ''} />{loading ? 'Đang tải' : 'Cập nhật'}</button><button className="btn secondary signout-btn" onClick={() => void signOut()}><LogOut size={15} />Đăng xuất</button></div></header>
    <nav className="student-channel"><ShieldAlert size={17} /><span>Cảnh báo tải game</span></nav>
    <main className="student-content">{error && <div className="api-notice"><WifiOff size={18} /><div><b>Không tải được cảnh báo</b><span>{error}</span></div><button onClick={() => void loadStudentAlerts()} className="retry">Thử lại</button></div>}<StudentGameAlertsView events={studentAlerts} hostname={user.username} loading={loading} /></main>
  </div>

  return (
    <div className="shell">
      <a className="skip-link" href="#workspace-content" onClick={() => setMobileNavOpen(false)}>Đến nội dung chính</a>
      <aside id="workspace-navigation" className={`sidebar glass-surface ${mobileNavOpen ? 'open' : ''}`} onKeyDown={event => {
        if (event.key === 'Escape' && mobileNavOpen) {
          setMobileNavOpen(false)
          document.getElementById('workspace-menu')?.focus()
        }
      }}>
        <div className="brand">
          <img className="school-brand-logo" src={schoolLogo} alt="Logo Trường THCS Kim Liên" />
          <div><b>THCS Kim Liên</b><small>Quản lý phòng máy</small></div>
          <button className="icon-btn mobile-close" onClick={() => { setMobileNavOpen(false); document.getElementById('workspace-menu')?.focus() }} aria-label="Đóng menu" title="Đóng menu"><X /></button>
        </div>
        <nav aria-label="Điều hướng quản lý">
          <section><label>QUẢN LÝ</label>{pageItems.map(item => {
            const Icon = item.icon
            return <button key={item.title} aria-current={page === item.title ? 'page' : undefined} className={`nav-item ${page === item.title ? 'active' : ''}`} onClick={() => { setPage(item.title); setMobileNavOpen(false); document.getElementById('workspace-content')?.focus() }}>
              <Icon size={17} /><span>{item.title}</span>
            </button>
          })}</section>
          <section><label>KIỂM SOÁT ỨNG DỤNG</label>{controlPageItems.map(({ title, icon: Icon }) =>
            <button key={title} aria-current={page === title ? 'page' : undefined} className={`nav-item ${page === title ? 'active' : ''}`} onClick={() => { setPage(title); setMobileNavOpen(false); document.getElementById('workspace-content')?.focus() }}>
              <Icon size={17} /><span>{title}</span>
            </button>)}</section>
        </nav>
        <div className="sidebar-bottom">
          <div className={`server-card ${serverOnline ? 'connected' : 'disconnected'}`}>
            <span className="server-dot" /><div><b>{serverOnline ? 'Đã kết nối' : 'Mất kết nối'}</b><small>{getServerBase()}</small></div>
          </div>
          <div className="profile"><div className="avatar">{user.username.slice(0, 2).toUpperCase()}</div><div><b>{user.username}</b><small>{isAdmin ? 'Quản trị viên' : 'Giáo viên'}</small></div></div>
        </div>
      </aside>

      <main className="main">
        <header className="topbar glass-surface">
          <button id="workspace-menu" className="icon-btn mobile-menu" aria-controls="workspace-navigation" aria-expanded={mobileNavOpen} onClick={() => { setMobileNavOpen(true); requestAnimationFrame(() => document.querySelector<HTMLElement>('.mobile-close')?.focus()) }} aria-label="Mở menu" title="Mở menu"><Menu /></button>
          <div className="crumb"><span>Phòng máy</span><ChevronRight size={14} aria-hidden="true" /><b>{page}</b></div>
          <div className="top-actions">
            <span className={`connection ${serverOnline ? '' : 'offline'}`}><i />{serverOnline ? 'Đang kết nối API' : 'Mất kết nối API'}</span>
            <span className="last-updated">{lastUpdated ? `Cập nhật ${lastUpdated.toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' })}` : ''}</span>
            <button className="btn secondary refresh-btn" onClick={() => void loadData()} disabled={loading}><RefreshCw size={15} className={loading ? 'spin' : ''} />{loading ? 'Đang tải' : 'Đồng bộ'}</button>
            <button className="btn secondary signout-btn" onClick={() => void signOut()}><LogOut size={15} />Đăng xuất</button>
          </div>
        </header>

        <div id="workspace-content" className="content" tabIndex={-1}>
          {error && <div className="api-notice"><WifiOff size={18} /><div><b>Không tải được dữ liệu từ API</b><span>{error}. Kiểm tra server rồi chọn “Đồng bộ” để thử lại.</span></div><button onClick={() => void loadData()} className="retry">Thử lại</button></div>}
          {page === 'Tổng quan' && <DashboardView
            dashboard={dashboard} rooms={rooms} computers={computers} loading={loading}
            onlinePercent={onlinePercent} onNavigate={setPage} onAddComputer={canManage ? () => setShowAddComputer(true) : undefined}
          />}
          {page === 'Máy tính' && <ComputerView
            computers={visibleComputers} total={filteredComputers.length} loading={loading}
            search={search} onSearch={setSearch} statusFilter={statusFilter} onStatusFilter={setStatusFilter}
            roomFilter={roomFilter} rooms={rooms} onRoomFilter={setRoomFilter}
            page={safePage} maxPage={maxPage} onPage={setCurrentPage}
            onSort={() => setSortAscending(value => !value)} sortAscending={sortAscending}
            onAdd={canManage ? () => setShowAddComputer(true) : undefined}
            onEnroll={isAdmin ? () => setShowEnrollComputer(true) : undefined}
            onSetup={isAdmin ? () => setDeviceSetupCode('') : undefined}
            onSelect={setSelectedComputer} onDelete={canManage ? deleteComputer : undefined}
          />}
          {page === 'Phòng máy' && <RoomView
            rooms={rooms} computers={computers} loading={loading} onAdd={canManage ? () => setShowAddRoom(true) : undefined}
            onOpen={name => { setRoomFilter(name); setPage('Máy tính') }} onDelete={canManage ? deleteRoom : undefined} onRotate={canManage ? rotateRoomCode : undefined}
          />}
          {page === 'Màn hình lớp học' && <ScreenSharingView computers={computers} rooms={rooms} />}
          {page === 'Chuẩn bị tiết học' && <LessonReadinessView computers={computers} rooms={rooms} applications={applications} loading={loading} />}
          {page === 'Yêu cầu tải' && <DownloadRequestsView requests={downloadRequests} loading={loading} isAdmin={canManage} onDecision={async (item, decision) => { await api.decideDownload(item.id, decision); setNotice(decision === 'approved' ? `Đã cho phép ${item.file_name}` : `Đã từ chối và yêu cầu xóa ${item.file_name}`); await loadData(true) }} />}
          {page === 'Nhật ký máy' && <DeviceEventsView events={deviceEvents} loading={loading} />}
          {page === 'Ứng dụng' && <ApplicationsView apps={applications} rooms={rooms} policies={applicationPolicies} requests={applicationRequests} loading={loading} onRequest={startApplicationRequest} />}
          {page === 'Game đã phát hiện' && <DetectedGamesView games={detectedGames} rooms={rooms} loading={loading} />}
          {page === 'Chờ phê duyệt' && <ApplicationRequestsView requests={applicationRequests} rooms={rooms} computers={computers} isAdmin={canManage} initialApp={requestPrefill} onSubmit={submitApplicationRequest} onDecision={decideApplicationRequest} />}
          {page === 'Danh sách chặn' && <ApplicationPoliciesView policies={applicationPolicies.filter(item => item.effect === 'block')} rooms={rooms} computers={computers} isAdmin={canManage} onlyBlocked onSave={saveApplicationPolicy} onDelete={deleteApplicationPolicy} />}
          {page === 'Chính sách' && <ApplicationPoliciesView policies={applicationPolicies} rooms={rooms} computers={computers} isAdmin={canManage} onlyBlocked={false} onSave={saveApplicationPolicy} onDelete={deleteApplicationPolicy} />}
          {page === 'Cảnh báo bảo mật' && <SecurityAlertsView events={deviceEvents} isAdmin={canManage} onAcknowledge={acknowledgeDeviceEvent} />}
        </div>
      </main>
      {mobileNavOpen && <button className="scrim" onClick={() => setMobileNavOpen(false)} aria-label="Đóng menu" />}
      {showAddComputer && <AddComputerModal rooms={rooms} onClose={() => setShowAddComputer(false)} onSave={addComputer} />}
      {showEnrollComputer && <EnrollComputerModal rooms={rooms} onClose={() => setShowEnrollComputer(false)} onEnroll={enrollDevice}
        onSetup={isAdmin ? code => { setShowEnrollComputer(false); setDeviceSetupCode(code) } : undefined} />}
      {deviceSetupCode !== null && <DeviceSetupModal initialCode={deviceSetupCode} onClose={() => setDeviceSetupCode(null)} />}
      {showAddRoom && <AddRoomModal onClose={() => setShowAddRoom(false)} onSave={addRoom} />}
      {roomCodeDialog && <RoomCodeModal roomName={roomCodeDialog.roomName} code={roomCodeDialog.code} onClose={() => setRoomCodeDialog(null)} />}
      {selectedComputer && <ComputerDetails
        computer={selectedComputer} rooms={rooms} canManage={canManage} onClose={() => setSelectedComputer(null)}
        onDelete={canManage ? () => void deleteComputer(selectedComputer) : undefined}
        onSave={async room => { const updated = await api.updateComputerRoom(selectedComputer.id, room); setSelectedComputer(updated); await loadData(true); setNotice('Đã cập nhật phòng máy') }}
        onIssueCode={canManage ? () => api.issueDeviceCode(selectedComputer.id) : undefined}
        onSetup={isAdmin ? code => { setSelectedComputer(null); setDeviceSetupCode(code) } : undefined}
      />}
      {notice && <div className="toast success"><Check size={17} />{notice}</div>}
    </div>
  )
}

function AuthScreen({ initialError, onSuccess }: { initialError: string; onSuccess: (session: AuthSession, remember: boolean) => void }) {
  const [mode, setMode] = useState<'login' | 'register' | 'student'>('login')
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')
  const [studentToken, setStudentToken] = useState('')
  const [remember, setRemember] = useState(false)
  const [startup, setStartup] = useState(false)
  const [startupError, setStartupError] = useState('')
  const [startupBusy, setStartupBusy] = useState(false)
  const desktopAvailable = api.desktopAvailable()
  const [serverBase, setServerBase] = useState(getServerBase)
  const [serverOnline, setServerOnline] = useState(false)
  const [busy, setBusy] = useState(false)
  const [discovering, setDiscovering] = useState(false)
  const [checkingServer, setCheckingServer] = useState(false)
  const [error, setError] = useState(initialError)

  useEffect(() => {
    if (desktopAvailable) void api.startupEnabled().then(setStartup).catch(() => undefined)
  }, [desktopAvailable])

  async function changeStartup(enabled: boolean) {
    setStartupBusy(true)
    setStartupError('')
    try { await api.setStartupEnabled(enabled); setStartup(enabled) }
    catch (cause) { setStartupError(cause instanceof Error ? cause.message : 'Không cập nhật được tùy chọn khởi động.') }
    finally { setStartupBusy(false) }
  }

  const checkServer = async (candidate = serverBase) => {
    setError('')
    setServerOnline(false)
    const address = candidate.trim()
    let parsed: URL
    if (!address) {
      setError('Nhập địa chỉ máy chủ API, ví dụ URL HTTPS của Cloudflare Workers hoặc http://192.168.x.x:8787 khi chạy nội bộ.')
      return
    }
    try {
      parsed = new URL(isPrivateIpv4(address) ? `http://${address}:8787` : address)
    } catch {
      setError('Nhập URL máy chủ API, ví dụ https://school-app-control-api.ten-tai-khoan.workers.dev hoặc địa chỉ LAN dạng 192.168.x.x.')
      return
    }
    const local = ['localhost', '127.0.0.1', '[::1]'].includes(parsed.hostname)
    const privateLan = isPrivateIpv4(parsed.hostname)
    if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && (local || privateLan))) {
      setError('Máy chủ trên Internet phải dùng HTTPS; HTTP chỉ chấp nhận cho localhost hoặc IP LAN riêng.')
      return
    }
    const origin = resolveServerOrigin(parsed.origin)
    setCheckingServer(true)
    setServerBase(origin)
    try {
      await api.health(origin)
      saveServerBase(origin)
      setServerOnline(true)
    } catch (cause) {
      const detail = local || parsed.hostname.startsWith('127.')
        ? 'Địa chỉ này trỏ về chính máy đang mở ứng dụng. Trên máy trạm, hãy nhập địa chỉ máy chủ trung tâm (Cloudflare Workers hoặc máy chủ LAN).'
        : `Chưa kết nối được tới ${origin}. Kiểm tra kết nối Internet, backend đang chạy và địa chỉ đã nhập.`
      const serverMessage = cause instanceof Error && !(cause instanceof TypeError) && cause.name !== 'TimeoutError'
        ? ` ${cause.message}` : ''
      setError(detail + serverMessage)
    } finally {
      setCheckingServer(false)
    }
  }

  const discoverServer = async () => {
    setDiscovering(true)
    setError('')
    try {
      const discovered = await api.discoverCentralServer()
      await checkServer(discovered)
    } catch (cause) {
      setServerOnline(false)
      const message = typeof cause === 'string' ? cause : cause instanceof Error ? cause.message : 'Không tìm thấy máy chủ trong mạng LAN.'
      setError(`${message} Nếu dùng backend online, hãy nhập URL HTTPS của máy chủ rồi bấm Kiểm tra.`)
    } finally { setDiscovering(false) }
  }

  useEffect(() => {
    let active = true
    const check = () => {
      const saved = getServerBase()
      if (checkingServer || discovering || serverBase.trim() !== saved) return
      try {
        const parsed = new URL(saved)
        const local = ['localhost', '127.0.0.1', '[::1]'].includes(parsed.hostname)
        if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && (local || isPrivateIpv4(parsed.hostname)))) { setServerOnline(false); return }
      } catch { setServerOnline(false); return }
      void api.health(saved).then(() => { if (active) setServerOnline(true) }).catch(() => { if (active) setServerOnline(false) })
    }
    check()
    const timer = window.setInterval(check, 10_000)
    return () => { active = false; window.clearInterval(timer) }
  }, [checkingServer, discovering, serverBase])

  const submit = async (event: React.FormEvent) => {
    event.preventDefault()
    setError('')
    if (mode === 'register' && password !== confirmPassword) { setError('Mật khẩu nhập lại chưa khớp.'); return }
    setBusy(true)
    try {
      if (mode === 'student') {
        const computer = await api.studentLogin(studentToken.trim())
        onSuccess({ token: studentToken.trim(), user: { id: computer.id, username: computer.hostname, role: 'student' } }, remember)
      } else {
        const session = mode === 'login' ? await api.login(username, password, remember) : await api.register(username, password)
        onSuccess(session, mode === 'login' && remember)
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Không thể hoàn tất yêu cầu')
    } finally { setBusy(false) }
  }

  return <main className="auth-shell"><div className="auth-backdrop" />
    <section className="auth-card glass-surface">
      <div className="auth-brand"><img className="school-auth-logo" src={schoolLogo} alt="Logo Trường THCS Kim Liên" /><div><b>Hệ thống quản lí phòng máy THCSKL</b><span>TRƯỜNG THCS KIM LIÊN</span></div></div>
      <div className={`auth-server ${serverOnline ? 'ready' : ''}`}><i />{serverOnline ? 'Máy chủ sẵn sàng' : 'Đang chờ kết nối máy chủ'}</div>
      <div className="server-config">
        <label htmlFor="server-url">Địa chỉ API trung tâm</label>
        <div>
          <input id="server-url" value={serverBase} disabled={checkingServer || discovering || busy} onChange={event => { setServerBase(event.target.value); setServerOnline(false) }} placeholder="https://school-app-control-api.ten-tai-khoan.workers.dev" />
          <button type="button" className="btn secondary" disabled={checkingServer || discovering || busy} onClick={() => void checkServer()}>{checkingServer ? 'Đang kiểm tra…' : 'Kiểm tra'}</button>
        </div>
        <div className="server-discovery">
          {desktopAvailable && <button type="button" className="text-link" disabled={checkingServer || discovering || busy} onClick={() => void checkServer(schoolApiBase)}>Dùng máy chủ của trường</button>}
          {desktopAvailable && <button type="button" className="text-link" disabled={checkingServer || discovering || busy} onClick={() => void discoverServer()}>{discovering ? 'Đang tìm máy chủ trong LAN…' : 'Tự tìm máy chủ trong LAN (dự phòng)'}</button>}
        </div>
        <small>{configuredServerBase() ? 'Địa chỉ mặc định lấy từ VITE_API_BASE_URL. ' : ''}Nhập URL HTTPS của backend dùng chung (Cloudflare Workers) hoặc địa chỉ LAN khi chạy nội bộ.</small>
      </div>
      <div className="auth-heading"><h1>{mode === 'login' ? 'Đăng nhập' : mode === 'register' ? 'Tạo tài khoản giáo viên' : 'Đăng nhập học sinh'}</h1><p>{mode === 'student' ? 'Học sinh dùng mã đăng nhập do giáo viên cấp. Không tạo tên đăng nhập và mật khẩu ở đây.' : mode === 'login' ? 'Đăng nhập để tiếp tục đến hệ thống quản lý.' : 'Tài khoản đăng ký ở đây có quyền Giáo viên và truy cập các kênh quản lý.'}</p></div>
      <div className="auth-tabs"><button disabled={busy} className={mode === 'login' ? 'selected' : ''} onClick={() => { setMode('login'); setRemember(false); setError('') }}>Đăng nhập</button><button disabled={busy} className={mode === 'register' ? 'selected' : ''} onClick={() => { setMode('register'); setRemember(false); setError('') }}>Đăng ký giáo viên</button><button disabled={busy} className={mode === 'student' ? 'selected' : ''} onClick={() => { setMode('student'); setRemember(true); setError('') }}>Đăng nhập học sinh</button></div>
      <form onSubmit={event => void submit(event)}>
        {mode === 'student' ? <label>Mã máy trạm do giáo viên cấp<input required type="password" minLength={64} maxLength={64} autoComplete="off" value={studentToken} onChange={event => setStudentToken(event.target.value)} placeholder="Dán mã máy trạm 64 ký tự" /></label> : <>
          <label>Tên đăng nhập<input required minLength={3} maxLength={32} autoComplete="username" value={username} onChange={event => setUsername(event.target.value)} placeholder="Nhập tên đăng nhập" /></label>
          <label>Mật khẩu<input required minLength={mode === 'register' ? 12 : undefined} maxLength={128} type="password" autoComplete={mode === 'login' ? 'current-password' : 'new-password'} value={password} onChange={event => setPassword(event.target.value)} placeholder={mode === 'register' ? 'Ít nhất 12 ký tự' : 'Nhập mật khẩu'} /></label>
        </>}
        {mode === 'register' && <label>Nhập lại mật khẩu<input required minLength={12} maxLength={128} type="password" autoComplete="new-password" value={confirmPassword} onChange={event => setConfirmPassword(event.target.value)} placeholder="Nhập lại mật khẩu" /></label>}
        {mode !== 'register' && <label className="auth-option"><input type="checkbox" checked={remember} disabled={busy} onChange={event => setRemember(event.target.checked)} /> Giữ đăng nhập trên máy này{mode === 'login' ? ' trong 30 ngày' : ''}</label>}
        {desktopAvailable && <label className="auth-option"><input type="checkbox" checked={startup} disabled={startupBusy || busy} onChange={event => void changeStartup(event.target.checked)} /> Tự mở THCSKL khi đăng nhập Windows</label>}
        {startupError && <div className="auth-error" role="alert">{startupError}</div>}
        {error && <div className="auth-error"><AlertTriangle size={16} /><span>{error}</span></div>}
        <button className="btn primary auth-submit" disabled={busy || checkingServer || discovering || !serverOnline || serverBase.trim() !== getServerBase()}>{busy ? 'Đang xử lý…' : mode === 'login' ? 'Đăng nhập' : mode === 'register' ? 'Tạo tài khoản giáo viên' : 'Vào kênh cảnh báo'}</button>
      </form>
      {mode === 'register' && <div className="auth-hint"><Users size={15} /><span>Tài khoản này có quyền Giáo viên. Để đăng nhập học sinh, giáo viên cần cấp mã trong chi tiết máy trạm.</span></div>}
      <footer className="auth-footer">{mode === 'student' ? 'Giáo viên cấp mã tại Máy tính → chọn máy → Cấp mã máy trạm. Học sinh dùng mã để xem cảnh báo của máy đó.' : 'Phiên thông thường có thời hạn 12 giờ.'}</footer>
    </section>
  </main>
}

function isPrivateIpv4(hostname: string) {
  const parts = hostname.split('.').map(Number)
  if (parts.length !== 4 || parts.some(value => !Number.isInteger(value) || value < 0 || value > 255)) return false
  return parts[0] === 10 || parts[0] === 127 || (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) || (parts[0] === 192 && parts[1] === 168)
}

async function copyText(value: string) {
  if (navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(value)
    return
  }
  const field = document.createElement('textarea')
  field.value = value
  field.setAttribute('readonly', '')
  field.style.position = 'fixed'
  field.style.opacity = '0'
  document.body.appendChild(field)
  field.select()
  document.execCommand('copy')
  field.remove()
}

function PageHeading({ eyebrow, title, description, action }: { eyebrow: string; title: string; description: string; action?: React.ReactNode }) {
  return <div className="page-head"><div><div className="eyebrow">{eyebrow}</div><h1>{title}</h1><p>{description}</p></div>{action && <div className="head-actions">{action}</div>}</div>
}

function DashboardView({ dashboard, rooms, computers, loading, onlinePercent, onNavigate, onAddComputer }: {
  dashboard: Dashboard; rooms: Room[]; computers: Pc[]; loading: boolean; onlinePercent: number
  onNavigate: (page: Page) => void; onAddComputer?: () => void
}) {
  const cards = [
    { label: 'Máy tính đã đăng ký', value: dashboard.total_computers, helper: `${dashboard.offline_computers} máy đang ghi nhận ngoại tuyến`, icon: Monitor, tone: 'blue' },
    { label: 'Phòng máy', value: rooms.length, helper: 'Nhóm quản lý trong hệ thống', icon: DoorOpen, tone: 'purple' },
    { label: 'Máy đang online', value: dashboard.online_computers, helper: 'Cần Agent gửi heartbeat', icon: Wifi, tone: 'green' },
    { label: 'Chưa đồng bộ Agent', value: dashboard.offline_computers, helper: 'Chưa nhận trạng thái trực tiếp', icon: WifiOff, tone: 'amber' },
  ]
  const recent = dashboard.recent_activity.slice(0, 5)
  return <>
    <PageHeading eyebrow="HỆ THỐNG" title="Tổng quan" description="Số liệu máy trạm và phòng máy đã đăng ký." action={onAddComputer && <button className="btn primary" onClick={onAddComputer}><Plus size={16} /> Thêm máy tính</button>} />
    <div className="stats-grid">{cards.map(({ label, value, helper, icon: Icon, tone }) => <article className="stat-card" key={label}>
      <div className="stat-top"><span>{label}</span><div className={`stat-icon ${tone}`}><Icon size={18} /></div></div>
      <div className="stat-value">{loading ? <span className="skeleton" /> : value.toLocaleString('vi-VN')}</div><div className="stat-foot"><span className="stat-desc">{helper}</span></div>
    </article>)}</div>
    <div className="dashboard-grid">
      <section className="panel status-panel"><div className="panel-head"><div><h2>Trạng thái máy trạm</h2><p>Số liệu hiện ghi trong cơ sở dữ liệu</p></div><button className="text-link" onClick={() => onNavigate('Máy tính')}>Danh sách máy <ChevronRight size={15} /></button></div>
        {computers.length ? <div className="status-content"><div className="status-donut" style={{ background: `conic-gradient(#4bd292 ${onlinePercent}%, #59677c ${onlinePercent}% 100%)` }}><div><b>{dashboard.total_computers}</b><span>máy</span></div></div><div className="status-breakdown"><div><i className="health-dot green" /><span>Đang online</span><b>{dashboard.online_computers}</b></div><div><i className="health-dot slate" /><span>Offline / chưa đồng bộ</span><b>{dashboard.offline_computers}</b></div><p>Trạng thái online chỉ cập nhật khi Agent được cài và gửi heartbeat.</p></div></div>
          : <EmptyState icon={<Monitor />} title="Chưa có máy tính" text="Đăng ký máy trạm để bắt đầu quản lý." action={onAddComputer && <button className="btn secondary small" onClick={onAddComputer}><Plus size={15} /> Thêm máy đầu tiên</button>} />}
      </section>
      <section className="panel activity-panel"><div className="panel-head"><div><h2>Hoạt động gần đây</h2><p>Lịch sử thao tác được lưu trên máy chủ</p></div><Activity size={18} className="panel-muted-icon" /></div>
        {recent.length ? <div className="activity-list">{recent.map(item => <div className="activity-row" key={item.id}><span className="activity-mark"><Activity size={14} /></span><div><b>{activityLabel(item.action)}</b><span>{item.subject}</span></div><time>{new Date(item.created_at).toLocaleString('vi-VN', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}</time></div>)}</div>
          : <EmptyState icon={<Clock3 />} title="Chưa có hoạt động" text="Các thao tác thêm, xóa và thay đổi phòng sẽ xuất hiện ở đây." />}
      </section>
    </div>
    <section className="panel computers-panel"><div className="panel-head"><div><h2>Máy tính mới cập nhật</h2><p>{computers.length} máy trong hệ thống</p></div><button className="text-link" onClick={() => onNavigate('Máy tính')}>Quản lý máy tính <ChevronRight size={15} /></button></div>
      <ComputerTable computers={computers.slice(0, 5)} loading={loading} onSelect={() => onNavigate('Máy tính')} emptyText="Thêm máy trạm đầu tiên để bắt đầu." />
    </section>
  </>
}

function ComputerView({ computers, total, loading, search, onSearch, statusFilter, onStatusFilter, roomFilter, rooms, onRoomFilter, page, maxPage, onPage, onSort, sortAscending, onAdd, onEnroll, onSetup, onSelect, onDelete }: {
  computers: Pc[]; total: number; loading: boolean; search: string; onSearch: (value: string) => void
  statusFilter: string; onStatusFilter: (value: string) => void; roomFilter: string; rooms: Room[]; onRoomFilter: (value: string) => void
  page: number; maxPage: number; onPage: (page: number) => void; onSort: () => void; sortAscending: boolean
  onAdd?: () => void; onEnroll?: () => void; onSetup?: () => void; onSelect: (pc: Pc) => void; onDelete?: (pc: Pc) => void
}) {
  const from = total ? (page - 1) * pageSize + 1 : 0
  const to = Math.min(page * pageSize, total)
  return <>
    <PageHeading eyebrow="QUẢN LÝ · MÁY TRẠM" title="Máy tính" description="Tìm kiếm, phân nhóm và quản lý máy tính đã đăng ký." action={<>{onSetup && <button className="btn secondary" onClick={onSetup}>Cài đặt bằng mã máy trạm</button>}{onEnroll && <button className="btn secondary" onClick={onEnroll}><Monitor size={16} /> Đăng ký bằng mã phòng</button>}{onAdd && <button className="btn primary" onClick={onAdd}><Plus size={16} /> Thêm máy tính</button>}</>} />
    <section className="panel computers-panel full-table-panel"><div className="table-toolbar">
      <label className="searchbox"><Search size={16} /><input value={search} onChange={event => onSearch(event.target.value)} placeholder="Tìm tên máy, IP, người dùng..." /></label>
      <div className="filter-group"><ListFilter size={16} /><select value={statusFilter} onChange={event => onStatusFilter(event.target.value)} aria-label="Lọc theo trạng thái"><option value="all">Mọi trạng thái</option><option value="online">Đang online</option><option value="offline">Offline</option></select>
        <select value={roomFilter} onChange={event => onRoomFilter(event.target.value)} aria-label="Lọc theo phòng"><option value="all">Mọi phòng</option><option value="__unassigned">Chưa phân phòng</option>{rooms.map(room => <option key={room.id} value={room.name}>{room.name}</option>)}</select>
        <button className="filter-btn" onClick={onSort} title="Đổi thứ tự sắp xếp"><ArrowDownAZ size={16} />{sortAscending ? 'A–Z' : 'Z–A'}</button>
      </div>
    </div>
      <div className="table-scroll"><table><thead><tr><th>TÊN MÁY TÍNH</th><th>ĐỊA CHỈ IP</th><th>PHÒNG MÁY</th><th>TRẠNG THÁI</th><th>CHÍNH SÁCH</th><th>ĐỒNG BỘ CUỐI</th><th>THAO TÁC</th></tr></thead>
        <tbody>{loading && computers.length === 0 ? <tr><td colSpan={7}><div className="table-loading">Đang tải danh sách máy…</div></td></tr> : computers.length ? computers.map(pc => <ComputerRow key={pc.id} pc={pc} showActions onSelect={() => onSelect(pc)} onDelete={onDelete ? () => onDelete(pc) : undefined} />) : <tr><td colSpan={7}><EmptyState icon={<Search />} title="Không tìm thấy máy phù hợp" text="Thử đổi nội dung tìm kiếm hoặc bộ lọc." /></td></tr>}</tbody>
      </table></div>
      <div className="table-footer"><span>Hiển thị <b>{from}–{to}</b> trong <b>{total}</b> máy</span><div className="pagination"><button disabled={page<=1} onClick={() => onPage(page-1)} aria-label="Trang trước"><ChevronLeft size={16} /></button><span>Trang {page} / {maxPage}</span><button disabled={page>=maxPage} onClick={() => onPage(page+1)} aria-label="Trang sau"><ChevronRight size={16} /></button></div></div>
    </section>
  </>
}

function RoomView({ rooms, computers, loading, onAdd, onOpen, onDelete, onRotate }: { rooms: Room[]; computers: Pc[]; loading: boolean; onAdd?: () => void; onOpen: (name: string) => void; onDelete?: (room: Room) => void; onRotate?: (room: Room) => void }) {
  const unassigned = computers.filter(pc => !pc.room).length
  return <>
    <PageHeading eyebrow="QUẢN LÝ · CẤU TRÚC PHÒNG" title="Phòng máy" description="Tạo phòng và xem các máy trạm được phân vào từng phòng." action={onAdd && <button className="btn primary" onClick={onAdd}><Plus size={16} /> Tạo phòng máy</button>} />
    {loading && rooms.length === 0 ? <div className="panel room-empty">Đang tải danh sách phòng…</div> : rooms.length ? <div className="room-grid">{rooms.map(room => <article className="room-card" key={room.id}>
      <div className="room-card-head"><span className="room-icon"><DoorOpen size={20} /></span>{onDelete && <button className="icon-btn danger-hover" onClick={() => onDelete(room)} aria-label={`Xóa phòng ${room.name}`} title="Xóa phòng"><Trash2 size={17} /></button>}</div>
      <h2>{room.name}</h2><p>{room.computer_count} máy tính đã phân phòng</p>
      <div className="room-card-footer"><span><Computer size={15} /> {room.computer_count} máy</span><button className="text-link" onClick={() => onOpen(room.name)}>Xem danh sách <ChevronRight size={15} /></button></div>
      {onRotate && <button className="room-code-button" onClick={() => onRotate(room)}><span>Mã tham gia</span><b>Cấp hoặc đổi mã</b></button>}
    </article>)}</div> : <div className="panel room-empty"><EmptyState icon={<DoorOpen />} title="Chưa có phòng máy" text="Tạo phòng trước, sau đó phân máy tính vào phòng." action={onAdd && <button className="btn primary" onClick={onAdd}><Plus size={16} /> Tạo phòng đầu tiên</button>} /></div>}
    <div className="unassigned-card"><span><Monitor size={17} /> Máy chưa phân phòng</span><b>{unassigned}</b><button className="text-link" onClick={() => onOpen('__unassigned')}>Xem máy <ChevronRight size={15} /></button></div>
  </>
}

function DownloadRequestsView({ requests, loading, isAdmin, onDecision }: { requests: DownloadItem[]; loading: boolean; isAdmin: boolean; onDecision: (item: DownloadItem, decision: 'approved' | 'rejected') => Promise<void> }) {
  const [busyId, setBusyId] = useState('')
  const [error, setError] = useState('')
  const act = async (item: DownloadItem, decision: 'approved' | 'rejected') => {
    const prompt = decision === 'approved'
      ? `Cho phép đưa “${item.file_name}” về thư mục Downloads của ${item.hostname}?`
      : `Từ chối và yêu cầu xóa “${item.file_name}” khỏi vùng cách ly?`
    if (!window.confirm(prompt)) return
    setBusyId(item.id); setError('')
    try { await onDecision(item, decision) }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'Không thể xử lý yêu cầu') }
    finally { setBusyId('') }
  }
  return <>
    <PageHeading eyebrow="KIỂM SOÁT TỆP THỰC THI" title="Yêu cầu tải file" description="File thực thi do agent cách ly, chờ quản trị viên xem kết quả quét và quyết định." />
    {error && <div className="api-notice"><AlertTriangle size={17} /><div><b>Không xử lý được yêu cầu</b><span>{error}</span></div></div>}
    <section className="panel computers-panel full-table-panel">
      <div className="panel-head"><div><h2>File chờ duyệt và lịch sử</h2><p>{requests.filter(item => item.status === 'pending').length} yêu cầu đang chờ · file chỉ được trả về Downloads sau khi agent nhận quyết định</p></div></div>
      <div className="table-scroll"><table><thead><tr><th>TỆP</th><th>MÁY / NGƯỜI DÙNG</th><th>THỜI GIAN</th><th>DUNG LƯỢNG</th><th>QUÉT VIRUS</th><th>TRẠNG THÁI</th>{isAdmin && <th>DUYỆT</th>}</tr></thead><tbody>
        {requests.length ? requests.map(item => <tr key={item.id}>
          <td><b>{item.file_name}</b><small className="request-hash">SHA-256: {item.sha256}</small><details className="request-path"><summary>Đường dẫn ban đầu</summary>{item.original_path}</details></td>
          <td><b>{item.hostname}</b></td><td>{new Date(item.detected_at).toLocaleString('vi-VN')}</td><td>{formatBytes(item.size_bytes)}</td>
          <td><span className={`scan-badge ${item.scan_status}`}>{scanLabel(item.scan_status)}</span>{item.scan_detail && <small className="request-hash">{item.scan_detail}</small>}</td>
          <td><span className={`request-status ${item.status}`}>{requestStatusLabel(item.status)}</span>{item.reviewed_by && <small className="request-hash">{item.reviewed_by}</small>}</td>
          {isAdmin && <td>{item.status === 'pending' ? <div className="approval-actions"><button className="btn primary" disabled={busyId === item.id || item.scan_status !== 'clean'} title={item.scan_status !== 'clean' ? 'Chỉ duyệt được file đã quét sạch' : ''} onClick={() => void act(item, 'approved')}>Cho phép</button><button className="btn danger" disabled={busyId === item.id} onClick={() => void act(item, 'rejected')}>Từ chối</button></div> : <span className="muted">Đã xử lý</span>}</td>}
        </tr>) : <tr><td colSpan={isAdmin ? 7 : 6}><EmptyState icon={<Download />} title={loading ? 'Đang tải yêu cầu' : 'Chưa có file bị cách ly'} text="Máy trạm chỉ gửi yêu cầu khi đã cài và kết nối Windows Agent." /></td></tr>}
      </tbody></table></div>
    </section>
  </>
}

function DeviceEventsView({ events, loading }: { events: DeviceEvent[]; loading: boolean }) {
  return <>
    <PageHeading eyebrow="GIÁM SÁT THIẾT BỊ" title="Nhật ký máy" description="Sự kiện và thay đổi thông tin thiết bị do Windows Agent gửi về." />
    <section className="panel computers-panel full-table-panel"><div className="panel-head"><div><h2>Sự kiện gần đây</h2><p>{events.length} sự kiện mới nhất được lưu</p></div></div>
      <div className="table-scroll"><table><thead><tr><th>THỜI GIAN</th><th>MÁY</th><th>MỨC ĐỘ</th><th>SỰ KIỆN</th><th>CHI TIẾT</th></tr></thead><tbody>
        {events.length ? events.map(event => <tr key={event.id}><td>{new Date(event.created_at).toLocaleString('vi-VN')}</td><td><b>{event.hostname}</b></td><td><span className={`severity ${event.severity}`}>{severityLabel(event.severity)}</span></td><td>{event.summary}</td><td>{event.details || '—'}</td></tr>) : <tr><td colSpan={5}><EmptyState icon={<Activity />} title={loading ? 'Đang tải nhật ký' : 'Chưa nhận sự kiện'} text="Agent gửi sự kiện cài đặt, thay đổi cấu hình và tình trạng máy về đây." /></td></tr>}
      </tbody></table></div>
    </section>
  </>
}

function formatBytes(bytes: number) {
  if (bytes < 1024) return `${bytes} B`
  const units = ['KB', 'MB', 'GB', 'TB']; let value = bytes / 1024; let unit = 0
  while (value >= 1024 && unit < units.length - 1) { value /= 1024; unit++ }
  return `${value.toLocaleString('vi-VN', { maximumFractionDigits: 1 })} ${units[unit]}`
}
function scanLabel(status: DownloadItem['scan_status']) { return ({ clean: 'Sạch', threat: 'Phát hiện nguy cơ', unavailable: 'Không có trình quét', error: 'Lỗi quét' } as const)[status] }
function requestStatusLabel(status: DownloadItem['status']) { return ({ pending: 'Chờ duyệt', approved: 'Đã cho phép', rejected: 'Đã từ chối' } as const)[status] }
function severityLabel(level: DeviceEvent['severity']) { return ({ info: 'Thông tin', warning: 'Cảnh báo', critical: 'Nghiêm trọng' } as const)[level] }

function ComputerTable({ computers, loading, onSelect, emptyText }: { computers: Pc[]; loading: boolean; onSelect: (pc: Pc) => void; emptyText: string }) {
  return <div className="table-scroll"><table><thead><tr><th>TÊN MÁY</th><th>ĐỊA CHỈ IP</th><th>PHÒNG</th><th>TRẠNG THÁI</th><th>CHÍNH SÁCH</th><th>ĐỒNG BỘ CUỐI</th></tr></thead><tbody>
    {computers.length ? computers.map(pc => <ComputerRow key={pc.id} pc={pc} onSelect={() => onSelect(pc)} />) : <tr><td colSpan={6}><EmptyState icon={<Monitor />} title={loading ? 'Đang tải danh sách' : 'Chưa có máy tính'} text={emptyText} /></td></tr>}
  </tbody></table></div>
}

function ComputerRow({ pc, onSelect, onDelete, showActions = false }: { pc: Pc; onSelect: () => void; onDelete?: () => void; showActions?: boolean }) {
  return <tr><td><button className="pc-cell pc-button" onClick={onSelect}><span className="pc-icon"><Monitor size={17} /></span><span><b>{pc.hostname}</b><small>{pc.operating_system || 'Windows · Chưa đồng bộ Agent'}</small></span></button></td>
    <td className="mono">{pc.ip_address || '—'}</td><td>{pc.room || <span className="muted">Chưa phân phòng</span>}</td>
    <td><span className={`badge ${pc.status === 'online' ? 'online' : 'offline'}`}><i />{pc.status === 'online' ? 'Đang online' : 'Offline'}</span></td>
    <td><span className={`policy ${pc.policy_status === 'violation' ? 'warn' : ''}`}><ShieldCheck size={14} />{pc.policy_status === 'violation' ? 'Vi phạm' : pc.policy_status === 'not_assigned' ? 'Chưa áp dụng' : 'Tuân thủ'}</span></td>
    <td className="muted">{pc.last_seen ? new Date(pc.last_seen).toLocaleString('vi-VN') : 'Chưa đồng bộ'}</td>
    {showActions && <td><div className="row-actions"><button className="icon-btn" onClick={onSelect} title="Xem chi tiết" aria-label={`Xem ${pc.hostname}`}><MoreHorizontal size={17} /></button>{onDelete && <button className="icon-btn danger-hover" onClick={onDelete} title="Xóa máy" aria-label={`Xóa ${pc.hostname}`}><Trash2 size={16} /></button>}</div></td>}
  </tr>
}

function EmptyState({ icon, title, text, action }: { icon: React.ReactNode; title: string; text: string; action?: React.ReactNode }) {
  return <div className="empty-state"><div className="empty-icon">{icon}</div><b>{title}</b><span>{text}</span>{action}</div>
}

function AddComputerModal({ rooms, onClose, onSave }: { rooms: Room[]; onClose: () => void; onSave: (input: { hostname: string; ip_address: string | null; room: string | null }) => Promise<void> }) {
  const [hostname, setHostname] = useState('')
  const [ip, setIp] = useState('')
  const [room, setRoom] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const submit = async (event: React.FormEvent) => {
    event.preventDefault(); setSaving(true); setError('')
    try { await onSave({ hostname: hostname.trim(), ip_address: ip.trim() || null, room: room || null }) }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'Không thể thêm máy tính') }
    finally { setSaving(false) }
  }
  return <Modal title="Thêm máy tính" description="Đăng ký máy trạm vào danh sách quản lý." onClose={onClose}>
    <form onSubmit={event => void submit(event)}>
      <label>Tên máy tính <span>*</span><input required maxLength={128} value={hostname} onChange={event => setHostname(event.target.value)} placeholder="VD: PC-PM1-01" autoFocus /></label>
      <label>Địa chỉ IP<input value={ip} onChange={event => setIp(event.target.value)} placeholder="VD: 192.168.1.101" /></label>
      <label>Phòng máy<select value={room} onChange={event => setRoom(event.target.value)}><option value="">Chưa phân phòng</option>{rooms.map(item => <option key={item.id} value={item.name}>{item.name}</option>)}</select></label>
      {!rooms.length && <p className="form-hint">Chưa có phòng nào. Có thể tạo phòng sau trong mục “Phòng máy”.</p>}
      {error && <div className="form-error">{error}</div>}
      <div className="modal-actions"><button className="btn secondary" type="button" onClick={onClose}>Hủy</button><button className="btn primary" disabled={saving}>{saving ? 'Đang lưu…' : 'Thêm máy tính'}</button></div>
    </form>
  </Modal>
}

function EnrollComputerModal({ rooms, onClose, onEnroll, onSetup }: {
  rooms: Room[]
  onClose: () => void
  onEnroll: (roomCode: string, hostname: string) => Promise<DeviceEnrollment>
  onSetup?: (code: string) => void
}) {
  const [roomCode, setRoomCode] = useState('')
  const [hostname, setHostname] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [enrollment, setEnrollment] = useState<DeviceEnrollment | null>(null)

  useEffect(() => {
    void api.machineHostname().then(setHostname).catch(() => undefined)
  }, [])

  const submit = async (event: React.FormEvent) => {
    event.preventDefault()
    setBusy(true)
    setError('')
    try {
      setEnrollment(await onEnroll(roomCode.trim(), hostname.trim()))
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Không thể đăng ký máy trạm')
    } finally { setBusy(false) }
  }

  return <Modal title="Đăng ký máy trạm" description="Nhập mã phòng để gắn máy vào đúng phòng và cấp mã máy trạm." onClose={onClose}>
    {!enrollment ? <form onSubmit={event => void submit(event)}>
      <label>Mã phòng <span>*</span><input required inputMode="numeric" pattern="[0-9]{10}" minLength={10} maxLength={10} value={roomCode} onChange={event => setRoomCode(event.target.value.replace(/\D/g, ''))} placeholder="10 chữ số do giáo viên cấp" autoFocus /></label>
      <label>Tên máy Windows <span>*</span><input required maxLength={128} value={hostname} onChange={event => setHostname(event.target.value)} placeholder="Ví dụ: PC-PM1-01" /></label>
      {rooms.length > 0 && <p className="form-hint">Mã phòng hiện không được lưu lại trong danh sách. Nếu chưa có mã, mở mục Phòng máy và chọn “Cấp hoặc đổi mã”.</p>}
      {error && <div className="form-error">{error}</div>}
      <div className="modal-actions"><button className="btn secondary" type="button" onClick={onClose}>Hủy</button><button className="btn primary" disabled={busy}>{busy ? 'Đang đăng ký…' : 'Đăng ký máy'}</button></div>
    </form> : <div className="enrollment-result">
      <div className="success-callout"><Check size={17} /><span><b>{enrollment.hostname}</b> đã vào phòng <b>{enrollment.room}</b>.</span></div>
      <DeviceCodeValue code={enrollment.device_code} />
      <div className="modal-actions">
        <button className="btn secondary" type="button" onClick={onClose}>Đóng</button>
        {onSetup && <button className="btn primary" type="button" onClick={() => onSetup(enrollment.device_code)}>Cài đặt trên máy này</button>}
      </div>
    </div>}
  </Modal>
}

function DeviceCodeValue({ code }: { code: string }) {
  return <div className="enrollment-token">
    <div><span>Mã máy trạm</span><code>{code}</code><small>Sao chép mã để cài đặt hoặc đăng nhập học sinh trên đúng máy.</small></div>
    <button type="button" className="text-link" onClick={() => void copyText(code)}>Sao chép</button>
  </div>
}

function DeviceSetupModal({ initialCode, onClose }: { initialCode: string; onClose: () => void }) {
  const [code, setCode] = useState(initialCode)
  const [busy, setBusy] = useState(false)
  const [installed, setInstalled] = useState(false)
  const [error, setError] = useState('')

  async function install(event: React.FormEvent) {
    event.preventDefault()
    if (busy) return
    setBusy(true)
    setError('')
    try {
      await api.checkAgentInstaller()
      const hostname = await api.machineHostname()
      const base = getServerBase()
      const credentials = await api.setupDevice(code.trim(), hostname)
      await api.installStudentAgent(base, credentials.agent_token, credentials.screen_token)
      setInstalled(true)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Không thể cài đặt máy trạm.')
    } finally { setBusy(false) }
  }

  return <Modal title="Cài đặt bằng mã máy trạm" description="Mở chức năng này trên máy Windows cần cài. Khi cài lại, Agent và Screen Client sẽ nhận thông tin kết nối mới." onClose={() => { if (!busy) onClose() }}>
    {installed ? <>
      <div className="success-callout" role="status"><Check size={17} /> Đã cài Agent và Screen Client. Học sinh có thể dùng mã này để đăng nhập.</div>
      <div className="modal-actions"><button type="button" className="btn primary" onClick={onClose}>Đóng</button></div>
    </> : <form onSubmit={event => void install(event)}>
      <label>Mã máy trạm<input required type="password" autoComplete="off" pattern="[0-9A-Fa-f]{64}" value={code} onChange={event => setCode(event.target.value.trim())} disabled={busy} autoFocus /></label>
      {error && <div className="form-error" role="alert">{error}</div>}
      <div className="modal-actions">
        <button type="button" className="btn secondary" onClick={onClose} disabled={busy}>Hủy</button>
        <button className="btn primary" disabled={busy}>{busy ? 'Đang cài đặt…' : 'Cài Agent và Screen Client'}</button>
      </div>
    </form>}
  </Modal>
}

function RoomCodeModal({ roomName, code, onClose }: { roomName: string; code: string; onClose: () => void }) {
  return <Modal title="Mã tham gia phòng" description={`Dùng mã này để đăng ký máy vào ${roomName}.`} onClose={onClose}>
    <div className="room-code-display"><span>MÃ PHÒNG</span><code>{code}</code><small>Mã có 10 chữ số và có hiệu lực cho đến khi bạn cấp mã mới.</small></div>
    <div className="modal-actions"><button className="btn secondary" type="button" onClick={() => void copyText(code)}>Sao chép mã</button><button className="btn primary" type="button" onClick={onClose}>Đóng</button></div>
  </Modal>
}

function AddRoomModal({ onClose, onSave }: { onClose: () => void; onSave: (name: string) => Promise<void> }) {
  const [name, setName] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const submit = async (event: React.FormEvent) => {
    event.preventDefault(); setSaving(true); setError('')
    try { await onSave(name.trim()) }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'Không thể tạo phòng máy') }
    finally { setSaving(false) }
  }
  return <Modal title="Tạo phòng máy" description="Tạo một nhóm để quản lý máy tính theo phòng." onClose={onClose}>
    <form onSubmit={event => void submit(event)}><label>Tên phòng <span>*</span><input required maxLength={80} value={name} onChange={event => setName(event.target.value)} placeholder="VD: Phòng Tin học 1" autoFocus />{error && <small className="field-error">{error}</small>}</label>
      <div className="modal-actions"><button className="btn secondary" type="button" onClick={onClose}>Hủy</button><button className="btn primary" disabled={saving}>{saving ? 'Đang lưu…' : 'Tạo phòng'}</button></div>
    </form>
  </Modal>
}

function ComputerDetails({ computer, rooms, canManage, onClose, onDelete, onSave, onIssueCode, onSetup }: {
  computer: Pc
  rooms: Room[]
  canManage: boolean
  onClose: () => void
  onDelete?: () => void
  onSave: (room: string | null) => Promise<void>
  onIssueCode?: () => Promise<{ device_code: string }>
  onSetup?: (code: string) => void
}) {
  const [room, setRoom] = useState(computer.room || '')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [deviceCode, setDeviceCode] = useState('')
  const [issuingCode, setIssuingCode] = useState(false)
  const [codeError, setCodeError] = useState('')

  async function issueCode() {
    if (!onIssueCode || issuingCode) return
    if (!window.confirm('Cấp mã máy trạm sẽ thay mã đăng nhập học sinh đã cấp trước đó. Bạn muốn tiếp tục?')) return
    setIssuingCode(true)
    setCodeError('')
    try { setDeviceCode((await onIssueCode()).device_code) }
    catch (cause) { setCodeError(cause instanceof Error ? cause.message : 'Không cấp được mã máy trạm.') }
    finally { setIssuingCode(false) }
  }
  const submit = async (event: React.FormEvent) => {
    event.preventDefault(); setSaving(true); setError('')
    try { await onSave(room || null) }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'Không thể cập nhật phòng') }
    finally { setSaving(false) }
  }
  return <Modal title={computer.hostname} description="Thông tin máy trạm đã lưu trong hệ thống." onClose={onClose}>
    <div className="detail-grid"><div><span>Trạng thái</span><b>{computer.status === 'online' ? 'Đang online' : 'Offline / chưa đồng bộ'}</b></div><div><span>Địa chỉ IP</span><b>{computer.ip_address || 'Chưa có'}</b></div><div><span>Người dùng Windows</span><b>{computer.windows_user || 'Chưa đồng bộ Agent'}</b></div><div><span>Hệ điều hành</span><b>{computer.operating_system || 'Chưa đồng bộ Agent'}</b></div><div><span>CPU</span><b>{computer.cpu || 'Chưa đồng bộ Agent'}</b></div><div><span>RAM</span><b>{computer.memory_gb ? `${computer.memory_gb} GB` : 'Chưa đồng bộ Agent'}</b></div><div><span>Dung lượng ổ đĩa</span><b>{computer.disk_gb ? `${computer.disk_gb} GB` : 'Chưa đồng bộ Agent'}</b></div><div><span>Đồng bộ gần nhất</span><b>{computer.last_seen ? new Date(computer.last_seen).toLocaleString('vi-VN') : 'Chưa từng đồng bộ'}</b></div></div>
    {canManage ? <form onSubmit={event => void submit(event)} className="room-assignment"><label>Phòng máy<select value={room} onChange={event => setRoom(event.target.value)}><option value="">Chưa phân phòng</option>{rooms.map(item => <option key={item.id} value={item.name}>{item.name}</option>)}</select></label>{error && <div className="form-error">{error}</div>}<div className="modal-actions spread">{onDelete ? <button type="button" className="btn danger" onClick={onDelete}><Trash2 size={15} /> Xóa máy</button> : <span/>}<div><button className="btn secondary" type="button" onClick={onClose}>Đóng</button><button className="btn primary" disabled={saving || room === (computer.room || '')}>{saving ? 'Đang lưu…' : 'Lưu phòng'}</button></div></div>
      {onIssueCode && <div className="agent-enrollment">
        <b>Mã máy trạm</b>
        <p>Học sinh dùng mã để đăng nhập. Quản trị viên dùng cùng mã để cài Agent và Screen Client.</p>
        <button type="button" className="btn secondary" disabled={issuingCode} onClick={() => void issueCode()}>
          {issuingCode ? 'Đang cấp…' : deviceCode ? 'Cấp lại mã máy trạm' : 'Cấp mã máy trạm'}
        </button>
        {deviceCode && <DeviceCodeValue code={deviceCode} />}
        {deviceCode && onSetup && <div className="modal-actions"><button type="button" className="btn primary" disabled={issuingCode} onClick={() => onSetup(deviceCode)}>Cài đặt trên máy này</button></div>}
        {codeError && <div className="form-error" role="alert">{codeError}</div>}
      </div>}
    </form> : <div className="read-only-room">Phòng máy: <b>{computer.room || 'Chưa phân phòng'}</b><button className="btn secondary" onClick={onClose}>Đóng</button></div>}
    <RemoteTasks computerId={computer.id} online={computer.status === 'online'} />
  </Modal>
}

function Modal({ title, description, onClose, children }: { title: string; description: string; onClose: () => void; children: React.ReactNode }) {
  return <GlassDialog title={title} onClose={onClose}><section className="modal"><div className="modal-head"><div><div className="modal-icon"><Monitor /></div><h2>{title}</h2><p>{description}</p></div><button type="button" className="icon-btn" onClick={onClose} aria-label="Đóng" title="Đóng"><X /></button></div>{children}</section></GlassDialog>
}

function activityLabel(action: string) {
  const labels: Record<string, string> = {
    computer_added: 'Đã thêm máy tính', computer_removed: 'Đã xóa máy tính',
    computer_room_updated: 'Đã chuyển phòng máy', room_added: 'Đã tạo phòng máy', room_removed: 'Đã xóa phòng máy',
    user_registered: 'Đã tạo tài khoản giáo viên',
    download_quarantined: 'Đã cách ly file tải xuống', download_approved: 'Đã cho phép tải file',
    download_rejected: 'Đã từ chối file tải xuống', inventory_changed: 'Thông tin máy đã thay đổi',
    game_download_auto_rejected: 'Đã tự động từ chối file game',
    agent_reconnected: 'Agent đã kết nối lại', agent_disconnected: 'Agent mất kết nối',
  }
  return labels[action] || action
}

export default App
