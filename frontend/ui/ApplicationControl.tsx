import { useMemo, useState } from 'react'
import { AlertTriangle, AppWindow, Check, Clock3, Gamepad2, Plus, Search, ShieldAlert, ShieldCheck, Trash2, X } from 'lucide-react'
import type { ApplicationPolicy, ApplicationPolicyInput, ApplicationRequest, Computer, DetectedGame, DeviceEvent, InstalledApplication, Room } from '../api'
import { GlassDialog } from './GlassDialog'

function Heading({ eyebrow, title, description, action }: { eyebrow: string; title: string; description: string; action?: React.ReactNode }) {
  return <div className="page-head"><div><span className="eyebrow">{eyebrow}</span><h1>{title}</h1><p>{description}</p></div>{action}</div>
}

export function ApplicationsView({ apps, rooms, policies, requests, loading, onRequest }: { apps: InstalledApplication[]; rooms: Room[]; policies: ApplicationPolicy[]; requests: ApplicationRequest[]; loading: boolean; onRequest: (app?: InstalledApplication) => void }) {
  const [query, setQuery] = useState('')
  const [room, setRoom] = useState('all')
  const filtered = useMemo(() => apps.filter(app =>
    (room === 'all' || app.room === room) &&
    (!query.trim() || [app.name, app.publisher, app.version, app.hostname].some(value => value?.toLocaleLowerCase('vi-VN').includes(query.trim().toLocaleLowerCase('vi-VN'))))
  ), [apps, query, room])
  return <>
    <Heading eyebrow="KIỂM KÊ PHẦN MỀM" title="Ứng dụng" description="Danh sách phần mềm agent đã đọc từ registry Windows trên các máy đã đăng ký." action={<button className="btn primary" onClick={() => onRequest()}><Plus size={15} /> Gửi yêu cầu</button>} />
    <section className="panel computers-panel full-table-panel">
      <div className="table-toolbar app-toolbar"><label className="searchbox"><Search size={15} /><input value={query} onChange={e => setQuery(e.target.value)} placeholder="Tìm ứng dụng, nhà phát hành hoặc máy…" /></label><select value={room} onChange={e => setRoom(e.target.value)}><option value="all">Tất cả phòng</option>{rooms.map(item => <option key={item.id} value={item.name}>{item.name}</option>)}</select><span className="muted">{filtered.length} bản ghi đang cài</span></div>
      <div className="table-scroll"><table><thead><tr><th>ỨNG DỤNG</th><th>NHÀ PHÁT HÀNH</th><th>MÁY / PHÒNG</th><th>PHIÊN BẢN</th><th>CHÍNH SÁCH</th><th>ĐỒNG BỘ GẦN NHẤT</th><th></th></tr></thead><tbody>
        {filtered.length ? filtered.map((app, index) => { const state=applicationState(app,policies,requests); return <tr key={`${app.computer_id}:${app.name}:${app.version}:${index}`}><td><b>{app.name}</b></td><td>{app.publisher || '—'}</td><td><b>{app.hostname}</b><small>{app.room || 'Chưa phân phòng'}</small></td><td>{app.version || '—'}</td><td><span className={`app-policy-state ${state.tone}`}>{state.label}</span></td><td>{new Date(app.last_seen).toLocaleString('vi-VN')}</td><td><button className="btn secondary compact" onClick={() => onRequest(app)}>Yêu cầu cho phép</button></td></tr>}) : <tr><td colSpan={7}><div className="empty-state"><div className="empty-icon"><AppWindow /></div><b>{loading ? 'Đang đồng bộ danh sách' : 'Chưa có dữ liệu ứng dụng'}</b><span>Agent cần chạy và đồng bộ ít nhất một lần để hiển thị phần mềm đã cài.</span></div></td></tr>}
      </tbody></table></div>
    </section>
  </>
}

export function ApplicationRequestsView({ requests, rooms, computers, isAdmin, initialApp, onSubmit, onDecision }: {
  requests: ApplicationRequest[]; rooms: Room[]; computers: Computer[]; isAdmin: boolean
  initialApp?: InstalledApplication | null
  onSubmit: (input: { name: string; version: string | null; publisher: string | null; reason: string; scope_type: string; scope_value: string | null }) => Promise<void>
  onDecision: (item: ApplicationRequest, decision: 'approved' | 'rejected', note: string | null) => Promise<void>
}) {
  const [name, setName] = useState(initialApp?.name || ''); const [version, setVersion] = useState(initialApp?.version || ''); const [publisher, setPublisher] = useState(initialApp?.publisher || ''); const [reason, setReason] = useState('')
  const [scopeType, setScopeType] = useState<'school' | 'room' | 'computer'>('school'); const [scopeValue, setScopeValue] = useState('')
  const [saving, setSaving] = useState(false); const [error, setError] = useState(''); const [busyId, setBusyId] = useState('')
  const submit = async (e: React.FormEvent) => { e.preventDefault(); setSaving(true); setError(''); try { await onSubmit({ name: name.trim(), version: version.trim() || null, publisher: publisher.trim() || null, reason: reason.trim(), scope_type: scopeType, scope_value: scopeType === 'school' ? null : scopeValue }); setName(''); setVersion(''); setPublisher(''); setReason('') } catch (cause) { setError(cause instanceof Error ? cause.message : 'Không gửi được yêu cầu') } finally { setSaving(false) } }
  const decide = async (item: ApplicationRequest, decision: 'approved' | 'rejected') => { const note = window.prompt(decision === 'approved' ? 'Ghi chú duyệt (có thể để trống):' : 'Lý do từ chối (có thể để trống):'); if (note === null) return; setBusyId(item.id); setError(''); try { await onDecision(item, decision, note.trim() || null) } catch (cause) { setError(cause instanceof Error ? cause.message : 'Không xử lý được yêu cầu') } finally { setBusyId('') } }
  return <>
    <Heading eyebrow="QUY TRÌNH PHÊ DUYỆT" title="Chờ phê duyệt" description={isAdmin ? 'Duyệt yêu cầu cho phép phần mềm. Khi chấp thuận, hệ thống tạo quy tắc allow theo đúng phạm vi đã yêu cầu.' : 'Gửi yêu cầu cho phép ứng dụng và theo dõi trạng thái xử lý.'} />
    <section className="panel app-form-panel"><div className="panel-head"><div><h2>Gửi yêu cầu ứng dụng</h2><p>Hệ thống không tự cài đặt phần mềm; yêu cầu được ghi nhận để quản trị viên xem xét.</p></div></div>
      <form onSubmit={e => void submit(e)} className="app-form-grid">
        <label>Tên ứng dụng <span>*</span><input required maxLength={255} value={name} onChange={e => setName(e.target.value)} placeholder="VD: GeoGebra Classic" /></label>
        <label>Phiên bản<input maxLength={128} value={version} onChange={e => setVersion(e.target.value)} placeholder="Không bắt buộc" /></label>
        <label>Nhà phát hành<input maxLength={255} value={publisher} onChange={e => setPublisher(e.target.value)} placeholder="VD: GeoGebra GmbH" /></label>
        <label>Phạm vi áp dụng<select value={scopeType} onChange={e => { setScopeType(e.target.value as typeof scopeType); setScopeValue('') }}><option value="school">Toàn trường</option><option value="room">Một phòng máy</option><option value="computer">Một máy tính</option></select></label>
        {scopeType !== 'school' && <label>{scopeType === 'room' ? 'Phòng máy' : 'Máy tính'} <span>*</span><select required value={scopeValue} onChange={e => setScopeValue(e.target.value)}><option value="">Chọn phạm vi</option>{scopeType === 'room' ? rooms.map(item => <option key={item.id} value={item.name}>{item.name}</option>) : computers.map(item => <option key={item.id} value={item.id}>{item.hostname}</option>)}</select></label>}
        <label className="app-form-wide">Lý do sử dụng <span>*</span><textarea required maxLength={1000} value={reason} onChange={e => setReason(e.target.value)} rows={3} placeholder="Môn học hoặc công việc cần ứng dụng này…" /></label>
        {error && <div className="form-error app-form-wide">{error}</div>}
        <div className="app-form-wide app-form-submit"><button className="btn primary" disabled={saving}>{saving ? 'Đang gửi…' : 'Gửi yêu cầu'}</button></div>
      </form>
    </section>
    <section className="panel computers-panel full-table-panel app-requests-panel"><div className="panel-head"><div><h2>{isAdmin ? 'Các yêu cầu ứng dụng' : 'Yêu cầu của tôi'}</h2><p>{requests.filter(item => item.status === 'pending').length} yêu cầu đang chờ</p></div></div>
      <div className="table-scroll"><table><thead><tr><th>ỨNG DỤNG / LÝ DO</th><th>NGƯỜI GỬI</th><th>PHẠM VI</th><th>THỜI GIAN</th><th>TRẠNG THÁI</th><th>GHI CHÚ</th>{isAdmin && <th>DUYỆT</th>}</tr></thead><tbody>
        {requests.length ? requests.map(item => <tr key={item.id}><td><b>{item.name}{item.version ? ` · ${item.version}` : ''}</b><small>{item.publisher || 'Chưa rõ nhà phát hành'} · {item.reason}</small></td><td>{item.submitted_by}</td><td>{scopeLabel(item.scope_type, item.scope_value, computers)}</td><td>{new Date(item.submitted_at).toLocaleString('vi-VN')}</td><td><span className={`request-status ${item.status}`}>{requestStatus(item.status)}</span>{item.reviewed_by && <small>{item.reviewed_by}</small>}</td><td>{item.review_note || '—'}</td>{isAdmin && <td>{item.status === 'pending' ? <div className="row-actions"><button className="btn primary compact" disabled={busyId === item.id} onClick={() => void decide(item, 'approved')}><Check size={14} /> Duyệt</button><button className="btn danger compact" disabled={busyId === item.id} onClick={() => void decide(item, 'rejected')}><X size={14} /> Từ chối</button></div> : '—'}</td>}</tr>) : <tr><td colSpan={isAdmin ? 7 : 6}><div className="empty-state"><div className="empty-icon"><Clock3 /></div><b>Chưa có yêu cầu</b><span>Các yêu cầu mới sẽ xuất hiện tại đây.</span></div></td></tr>}
      </tbody></table></div>
    </section>
  </>
}

export function ApplicationPoliciesView({ policies, rooms, computers, isAdmin, onlyBlocked, onSave, onDelete }: {
  policies: ApplicationPolicy[]; rooms: Room[]; computers: Computer[]; isAdmin: boolean; onlyBlocked: boolean
  onSave: (id: string | null, value: ApplicationPolicyInput) => Promise<void>; onDelete: (policy: ApplicationPolicy) => Promise<void>
}) {
  const [editing, setEditing] = useState<ApplicationPolicy | null | undefined>(undefined); const [error, setError] = useState('')
  const remove = async (policy: ApplicationPolicy) => { setError(''); try { await onDelete(policy) } catch (cause) { setError(cause instanceof Error ? cause.message : 'Không xóa được quy tắc') } }
  const visible = policies.filter(item => !onlyBlocked || item.effect === 'block')
  return <>
    <Heading eyebrow={onlyBlocked ? 'QUY TẮC TỪ CHỐI' : 'QUẢN TRỊ CHÍNH SÁCH'} title={onlyBlocked ? 'Danh sách chặn' : 'Chính sách'} description={onlyBlocked ? 'Danh mục game mặc định và các ứng dụng hoặc mã SHA-256 bị chặn theo phạm vi.' : 'Quy tắc cho phép/chặn theo trường, phòng máy hoặc máy tính.'} action={isAdmin && <button className="btn primary" onClick={() => setEditing(null)}><Plus size={15} /> Thêm quy tắc</button>} />
    <div className="api-notice policy-limit-notice"><ShieldAlert size={18} /><div><b>{onlyBlocked ? 'Bộ chặn game mặc định' : 'Cách áp dụng quy tắc'}</b><span>{onlyBlocked ? 'Agent tự từ chối file tải xuống có tên khớp danh mục và bộ cài Agent áp dụng AppLocker để chặn các tên EXE/MSI đã biết trước khi chạy. Danh mục bảo vệ các launcher và trò chơi phổ biến; file bị đổi tên hoặc game chưa có trong danh sách vẫn có thể lọt.' : 'Quy tắc game mặc định được bảo vệ và đồng bộ khi cài Agent. Các quy tắc tự tạo ở đây dùng để ghi nhận ứng dụng đã cài và tạo cảnh báo; chặn trước khi chạy hiện áp dụng cho danh mục game tích hợp.'}</span></div></div>
    {error && <div className="form-error alert-error">{error}</div>}
    <section className="panel computers-panel full-table-panel"><div className="table-scroll"><table><thead><tr><th>QUY TẮC</th><th>ỨNG DỤNG / NHÀ PHÁT HÀNH</th><th>HÀNH ĐỘNG</th><th>CHẾ ĐỘ</th><th>PHẠM VI</th><th>TRẠNG THÁI</th>{isAdmin && <th></th>}</tr></thead><tbody>
      {visible.length ? visible.map(item => { const builtIn = item.id.startsWith('builtin-game-'); return <tr key={item.id}><td><b>{item.name}</b><small>{item.reason || `Tạo bởi ${item.created_by}`}</small></td><td>{item.app_name || item.publisher || `SHA-256 ${item.sha256?.slice(0, 12)}…`}{(item.app_version || item.publisher) && <small>{[item.app_version, item.publisher].filter(Boolean).join(' · ')}</small>}</td><td><span className={`policy-rule-effect ${item.effect}`}>{item.effect === 'block' ? 'Chặn' : 'Cho phép'}</span></td><td>{item.effect === 'allow' && item.mode === 'block' ? 'Allowlist' : modeLabel(item.mode)}</td><td>{scopeLabel(item.scope_type, item.scope_value, computers)}</td><td><span className={`request-status ${item.enabled ? 'approved' : 'rejected'}`}>{item.enabled ? 'Đang áp dụng' : 'Tạm dừng'}</span>{builtIn && <small>Quy tắc tích hợp · AppLocker</small>}</td>{isAdmin && <td>{builtIn ? <span className="muted">Mặc định hệ thống</span> : <div className="row-actions"><button className="btn secondary compact" onClick={() => setEditing(item)}>Sửa</button><button className="icon-btn danger-hover" title="Xóa quy tắc" onClick={() => void remove(item)}><Trash2 size={15} /></button></div>}</td>}</tr>}) : <tr><td colSpan={isAdmin ? 7 : 6}><div className="empty-state"><div className="empty-icon"><ShieldCheck /></div><b>Chưa có quy tắc</b><span>{onlyBlocked ? 'Thêm quy tắc chặn để bắt đầu kiểm soát ứng dụng.' : 'Quy tắc được duyệt từ yêu cầu ứng dụng cũng hiển thị ở đây.'}</span></div></td></tr>}
    </tbody></table></div></section>
    {editing !== undefined && <PolicyModal initial={editing} rooms={rooms} computers={computers} onClose={() => setEditing(undefined)} onSave={onSave} onlyBlocked={onlyBlocked} />}
  </>
}

function PolicyModal({ initial, rooms, computers, onClose, onSave, onlyBlocked }: { initial: ApplicationPolicy | null; rooms: Room[]; computers: Computer[]; onClose: () => void; onSave: (id: string | null, value: ApplicationPolicyInput) => Promise<void>; onlyBlocked: boolean }) {
  const [name, setName] = useState(initial?.name || ''); const [appName, setAppName] = useState(initial?.app_name || ''); const [appVersion, setAppVersion] = useState(initial?.app_version || ''); const [publisher, setPublisher] = useState(initial?.publisher || ''); const [sha256, setSha256] = useState(initial?.sha256 || '')
  const [effect, setEffect] = useState<'allow' | 'block'>(onlyBlocked ? 'block' : initial?.effect || 'block'); const [mode, setMode] = useState<'audit' | 'warn' | 'block'>(initial?.mode || 'audit')
  const [scopeType, setScopeType] = useState<'school' | 'room' | 'computer'>(initial?.scope_type || 'school'); const [scopeValue, setScopeValue] = useState(initial?.scope_value || '')
  const [reason, setReason] = useState(initial?.reason || ''); const [enabled, setEnabled] = useState(initial?.enabled ?? true); const [busy, setBusy] = useState(false); const [error, setError] = useState('')
  const submit = async (e: React.FormEvent) => { e.preventDefault(); setBusy(true); setError(''); try { await onSave(initial?.id || null, { name: name.trim(), app_name: appName.trim() || null, app_version: appVersion.trim() || null, publisher: publisher.trim() || null, sha256: sha256.trim() || null, effect, mode, scope_type: scopeType, scope_value: scopeType === 'school' ? null : scopeValue, enabled, reason: reason.trim() || null }); onClose() } catch (cause) { setError(cause instanceof Error ? cause.message : 'Không lưu được quy tắc') } finally { setBusy(false) } }
  const title = initial ? 'Sửa quy tắc' : 'Thêm quy tắc ứng dụng'
  return <GlassDialog title={title} onClose={onClose}><section className="modal app-policy-modal"><div className="modal-head"><div><div className="modal-icon"><ShieldCheck /></div><h2>{title}</h2><p>Phạm vi và điều kiện khớp chính xác được đồng bộ với agent.</p></div><button type="button" className="icon-btn" onClick={onClose} aria-label="Đóng" title="Đóng"><X /></button></div>
    <form onSubmit={e => void submit(e)} className="app-form-grid">
      <label>Tên quy tắc <span>*</span><input required maxLength={255} value={name} onChange={e => setName(e.target.value)} placeholder="VD: Chặn trò chơi" /></label>
      <label>Ứng dụng<input maxLength={255} value={appName} onChange={e => setAppName(e.target.value)} placeholder="Tên hiển thị trong Windows" /></label>
      <label>Phiên bản<input maxLength={128} value={appVersion} onChange={e => setAppVersion(e.target.value)} placeholder="Không bắt buộc" /></label>
      <label>Nhà phát hành<input maxLength={255} value={publisher} onChange={e => setPublisher(e.target.value)} placeholder="Khớp chính xác nhà phát hành" /></label>
      <label>SHA-256<input maxLength={64} minLength={64} value={sha256} onChange={e => setSha256(e.target.value)} placeholder="64 ký tự hex (tùy chọn)" /></label>
      <label>Hành động<select value={effect} disabled={onlyBlocked} onChange={e => { const next=e.target.value as typeof effect; setEffect(next); if(next==='allow') setMode('audit') }}><option value="block">Chặn ứng dụng khớp</option>{!onlyBlocked && <option value="allow">Cho phép ứng dụng khớp</option>}</select></label>
      <label>{effect === 'allow' ? 'Chế độ cho phép' : 'Chế độ chặn'}<select value={mode} onChange={e => setMode(e.target.value as typeof mode)}><option value="audit">Chỉ ghi nhận</option><option value="warn">Cảnh báo</option><option value="block">{effect === 'allow' ? 'Allowlist: báo app ngoài danh sách' : 'Báo vi phạm nghiêm trọng'}</option></select></label>
      <label>Phạm vi<select value={scopeType} onChange={e => { setScopeType(e.target.value as typeof scopeType); setScopeValue('') }}><option value="school">Toàn trường</option><option value="room">Phòng máy</option><option value="computer">Máy tính</option></select></label>
      {scopeType !== 'school' && <label>{scopeType === 'room' ? 'Phòng máy' : 'Máy tính'} <span>*</span><select required value={scopeValue} onChange={e => setScopeValue(e.target.value)}><option value="">Chọn phạm vi</option>{scopeType === 'room' ? rooms.map(item => <option key={item.id} value={item.name}>{item.name}</option>) : computers.map(item => <option key={item.id} value={item.id}>{item.hostname}</option>)}</select></label>}
      <label className="app-form-wide">Lý do / ghi chú<textarea rows={2} maxLength={1000} value={reason} onChange={e => setReason(e.target.value)} /></label>
      <label className="app-checkbox app-form-wide"><input type="checkbox" checked={enabled} onChange={e => setEnabled(e.target.checked)} /> Kích hoạt quy tắc</label>
      {error && <div className="form-error app-form-wide">{error}</div>}
      <div className="modal-actions app-form-wide"><button className="btn secondary" type="button" onClick={onClose}>Hủy</button><button className="btn primary" disabled={busy}>{busy ? 'Đang lưu…' : 'Lưu quy tắc'}</button></div>
    </form>
  </section></GlassDialog>
}

export function SecurityAlertsView({ events, isAdmin, onAcknowledge }: { events: DeviceEvent[]; isAdmin: boolean; onAcknowledge: (event: DeviceEvent) => Promise<void> }) {
  const [filter, setFilter] = useState<'open' | 'all' | 'critical'>('open'); const [busyId, setBusyId] = useState<number | null>(null); const [error, setError] = useState('')
  const alerts = events.filter(item => item.severity !== 'info').filter(item => filter === 'all' || (filter === 'critical' ? item.severity === 'critical' : !item.acknowledged_at))
  const acknowledge = async (event: DeviceEvent) => { setBusyId(event.id); setError(''); try { await onAcknowledge(event) } catch (cause) { setError(cause instanceof Error ? cause.message : 'Không cập nhật được cảnh báo') } finally { setBusyId(null) } }
  return <>
    <Heading eyebrow="GIÁM SÁT BẢO MẬT" title="Cảnh báo bảo mật" description="Sự kiện agent gửi về, gồm vi phạm chính sách, file nguy hiểm và máy mất kết nối." />
    {error && <div className="form-error alert-error">{error}</div>}
    <section className="panel computers-panel full-table-panel"><div className="table-toolbar app-toolbar"><select value={filter} onChange={e => setFilter(e.target.value as typeof filter)}><option value="open">Chưa xử lý</option><option value="critical">Nghiêm trọng</option><option value="all">Tất cả cảnh báo</option></select><span className="muted">{alerts.length} cảnh báo</span></div>
      <div className="table-scroll"><table><thead><tr><th>MỨC ĐỘ</th><th>CẢNH BÁO</th><th>MÁY</th><th>THỜI GIAN</th><th>TRẠNG THÁI</th>{isAdmin && <th></th>}</tr></thead><tbody>
        {alerts.length ? alerts.map(event => <tr key={event.id}><td><span className={`severity-pill ${event.severity}`}>{event.severity === 'critical' ? 'Nghiêm trọng' : 'Cảnh báo'}</span></td><td><b>{event.summary}</b>{event.details && <details className="alert-details"><summary>Chi tiết</summary><pre>{prettyDetails(event.details)}</pre></details>}</td><td><b>{event.hostname}</b></td><td>{new Date(event.created_at).toLocaleString('vi-VN')}</td><td>{event.acknowledged_at ? <span className="request-status approved">Đã xử lý · {event.acknowledged_by}</span> : <span className="request-status pending">Chưa xử lý</span>}</td>{isAdmin && <td>{!event.acknowledged_at && <button className="btn secondary compact" disabled={busyId === event.id} onClick={() => void acknowledge(event)}><Check size={14} /> Đã xử lý</button>}</td>}</tr>) : <tr><td colSpan={isAdmin ? 6 : 5}><div className="empty-state"><div className="empty-icon"><AlertTriangle /></div><b>Không có cảnh báo</b><span>Agent sẽ gửi sự kiện khi có thay đổi hoặc vi phạm.</span></div></td></tr>}
      </tbody></table></div>
    </section>
  </>
}

export function DetectedGamesView({ games, rooms, loading }: { games: DetectedGame[]; rooms: Room[]; loading: boolean }) {
  const [query, setQuery] = useState('')
  const [room, setRoom] = useState('all')
  const filtered = useMemo(() => games.filter(game =>
    (room === 'all' || game.room === room) &&
    (!query.trim() || [game.game_name, game.installed_name, game.publisher, game.hostname, game.room].some(value => value?.toLocaleLowerCase('vi-VN').includes(query.trim().toLocaleLowerCase('vi-VN'))))
  ), [games, query, room])
  const computers = new Set(filtered.map(game => game.computer_id)).size
  const gameTypes = new Set(filtered.map(game => `${game.game_id}:${game.installed_name.toLocaleLowerCase('vi-VN')}`)).size
  return <>
    <Heading eyebrow="KIỂM KÊ TRÒ CHƠI" title="Game đã phát hiện" description="Danh sách game và launcher được tìm thấy trên các máy có Agent. Agent quét danh sách ứng dụng ngay khi khởi động, rồi cập nhật định kỳ." />
    <div className="stats-grid game-stats"><article className="stat-card"><div className="stat-top"><span>Bản cài phát hiện</span><div className="stat-icon purple"><Gamepad2 size={18} /></div></div><div className="stat-value">{filtered.length}</div><div className="stat-foot"><span className="stat-desc">Các mục đang cài theo lần đồng bộ gần nhất</span></div></article><article className="stat-card"><div className="stat-top"><span>Máy có game</span><div className="stat-icon amber"><AlertTriangle size={18} /></div></div><div className="stat-value">{computers}</div><div className="stat-foot"><span className="stat-desc">Trong phạm vi lọc hiện tại</span></div></article><article className="stat-card"><div className="stat-top"><span>Tên game / launcher</span><div className="stat-icon blue"><AppWindow size={18} /></div></div><div className="stat-value">{gameTypes}</div><div className="stat-foot"><span className="stat-desc">Ứng dụng được xếp vào nhóm game</span></div></article></div>
    <div className="api-notice game-coverage"><Gamepad2 size={18} /><div><b>Phạm vi kiểm kê</b><span>Đọc danh sách gỡ cài đặt Windows (máy và các hồ sơ người dùng đang nạp) cùng gói ứng dụng AppX. Game portable, file bị đổi tên hoặc phần mềm chưa được nhận diện có thể không xuất hiện; nhóm cần phân loại được gắn nhãn riêng để giáo viên rà soát.</span></div></div>
    <section className="panel computers-panel full-table-panel"><div className="table-toolbar app-toolbar"><label className="searchbox"><Search size={15} /><input value={query} onChange={event => setQuery(event.target.value)} placeholder="Tìm game, máy, nhà phát hành…" /></label><select value={room} onChange={event => setRoom(event.target.value)}><option value="all">Tất cả phòng</option>{rooms.map(item => <option key={item.id} value={item.name}>{item.name}</option>)}</select><span className="muted">{filtered.length} mục</span></div>
      <div className="table-scroll"><table><thead><tr><th>NHÓM / ỨNG DỤNG</th><th>NHÀ PHÁT HÀNH</th><th>MÁY / PHÒNG</th><th>PHIÊN BẢN</th><th>PHÁT HIỆN ĐẦU</th><th>ĐỒNG BỘ GẦN NHẤT</th></tr></thead><tbody>
        {filtered.length ? filtered.map((game, index) => <tr key={`${game.computer_id}:${game.installed_name}:${index}`}><td><b>{game.installed_name}</b><small>{game.game_name}</small></td><td>{game.publisher || '—'}</td><td><b>{game.hostname}</b><small>{game.room || 'Chưa phân phòng'}</small></td><td>{game.version || '—'}</td><td>{new Date(game.first_seen).toLocaleString('vi-VN')}</td><td>{new Date(game.last_seen).toLocaleString('vi-VN')}</td></tr>) : <tr><td colSpan={6}><div className="empty-state"><div className="empty-icon"><Gamepad2 /></div><b>{loading ? 'Đang đồng bộ kiểm kê' : 'Chưa tìm thấy game'}</b><span>Kiểm kê sẽ hiện sau khi Agent trên máy trạm gửi danh sách phần mềm.</span></div></td></tr>}
      </tbody></table></div>
    </section>
  </>
}

export function StudentGameAlertsView({ events, hostname, loading }: { events: DeviceEvent[]; hostname: string; loading: boolean }) {
  return <>
    <Heading eyebrow="MÁY HỌC SINH" title="Cảnh báo tải game" description={`Thông báo tải game và game đã cài ghi nhận trên máy ${hostname}.`} />
    <section className="panel student-alert-panel"><div className="panel-head"><div><h2>Cảnh báo trên máy này</h2><p>Chỉ máy giáo viên đã cấp mã này mới xem được kênh.</p></div><ShieldAlert size={18} className="panel-muted-icon" /></div>
      {events.length ? <div className="student-alert-list">{events.map(event => <article className="student-alert-item" key={event.id}><span className={`severity-pill ${event.severity}`}>{event.event_type === 'game_file_auto_blocked' ? 'Tải game bị chặn' : 'Game đã cài'}</span><div><b>{event.summary}</b>{event.details && <details className="alert-details"><summary>Chi tiết</summary><pre>{prettyDetails(event.details)}</pre></details>}<time>{new Date(event.created_at).toLocaleString('vi-VN')}</time></div></article>)}</div>
        : <div className="empty-state"><div className="empty-icon"><Check /></div><b>{loading ? 'Đang tải cảnh báo' : 'Chưa có cảnh báo game'}</b><span>Thông báo sẽ xuất hiện khi máy ghi nhận game đã cài hoặc Agent chặn bộ cài game.</span></div>}
    </section>
  </>
}

function scopeLabel(type: string, value: string | null, computers: Computer[]) { return type === 'school' ? 'Toàn trường' : type === 'room' ? `Phòng ${value || ''}` : computers.find(item => item.id === value)?.hostname || 'Máy đã xóa' }
function applicationState(app: InstalledApplication, policies: ApplicationPolicy[], requests: ApplicationRequest[]) {
  const scoped=policies.filter(rule=>rule.enabled&&(rule.scope_type==='school'||(rule.scope_type==='room'&&rule.scope_value===app.room)||(rule.scope_type==='computer'&&rule.scope_value===app.computer_id)))
  const matches=(rule:ApplicationPolicy)=>Boolean((rule.app_name||rule.publisher)&&(!rule.app_name||rule.app_name.toLocaleLowerCase('vi-VN')===app.name.toLocaleLowerCase('vi-VN'))&&(!rule.app_version||rule.app_version.toLocaleLowerCase('vi-VN')===(app.version||'').toLocaleLowerCase('vi-VN'))&&(!rule.publisher||rule.publisher.toLocaleLowerCase('vi-VN')===(app.publisher||'').toLocaleLowerCase('vi-VN')))
  const blockRule=scoped.find(rule=>rule.effect==='block'&&matches(rule))
  if(blockRule){if(blockRule.mode==='audit')return {label:'Khớp quy tắc · audit',tone:'unknown'};if(blockRule.mode==='warn')return {label:'Có cảnh báo',tone:'pending'};return {label:'Vi phạm quy tắc chặn',tone:'blocked'}}
  const strict=scoped.filter(rule=>rule.effect==='allow'&&rule.mode==='block').sort((a,b)=>scopeRank(b.scope_type)-scopeRank(a.scope_type))[0]
  if(strict){const allowed=scoped.some(rule=>rule.effect==='allow'&&rule.scope_type===strict.scope_type&&rule.scope_value===strict.scope_value&&matches(rule));if(!allowed)return {label:'Ngoài allowlist',tone:'blocked'}}
  if(scoped.some(rule=>rule.effect==='allow'&&matches(rule))) return {label:'Được cho phép',tone:'allowed'}
  if(requests.some(item=>item.status==='pending'&&item.name.toLocaleLowerCase('vi-VN')===app.name.toLocaleLowerCase('vi-VN')&&(!item.version||item.version===app.version)&&(!item.publisher||item.publisher===app.publisher))) return {label:'Chờ phê duyệt',tone:'pending'}
  return {label:'Chưa có quy tắc',tone:'unknown'}
}
function scopeRank(type:ApplicationPolicy['scope_type']){return type==='computer'?2:type==='room'?1:0}
function requestStatus(status: ApplicationRequest['status']) { return ({ pending: 'Chờ duyệt', approved: 'Đã duyệt', rejected: 'Từ chối' } as const)[status] }
function modeLabel(mode: ApplicationPolicy['mode']) { return ({ audit: 'Chỉ ghi nhận', warn: 'Cảnh báo', block: 'Chặn / báo vi phạm' } as const)[mode] }
function prettyDetails(value: string) { try { return JSON.stringify(JSON.parse(value), null, 2) } catch { return value } }
