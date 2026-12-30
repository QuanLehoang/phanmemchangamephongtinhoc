import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Camera, CircleStop, Expand, Monitor, MousePointer2, ShieldCheck, Wifi, WifiOff } from 'lucide-react'
import { api, type Computer, type Room, type ScreenSession } from '../api'
import './screens.css'
import { GlassDialog } from './GlassDialog'

export function ScreenSharingView({ computers, rooms }: { computers: Computer[]; rooms: Room[] }) {
  const [sessions, setSessions] = useState<ScreenSession[]>([])
  const [roomFilter, setRoomFilter] = useState('all')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState('')
  const [selected, setSelected] = useState<Computer | null>(null)
  const load = useCallback(async () => {
    try { setSessions(await api.screenSessions()); setError('') }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'Không tải được trạng thái chia sẻ') }
  }, [])
  useEffect(() => { void load(); const timer = window.setInterval(() => void load(), 1800); return () => window.clearInterval(timer) }, [load])

  const visible = useMemo(() => computers.filter(pc => roomFilter === 'all' || (roomFilter === '__unassigned' ? !pc.room : pc.room === roomFilter)), [computers, roomFilter])
  const request = async (pc: Computer, mode: 'view' | 'control') => {
    setBusy(pc.id); setError('')
    try { await api.createScreenSession(pc.id, mode); await load() }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'Không gửi được yêu cầu') }
    finally { setBusy('') }
  }
  const stop = async (session: ScreenSession) => {
    setBusy(session.computer_id); setError('')
    try { await api.endScreenSession(session.id); await load() }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'Không kết thúc được phiên') }
    finally { setBusy('') }
  }

  return <>
    <div className="page-head"><div><span className="eyebrow">GIÁM SÁT LỚP HỌC</span><h1>Màn hình lớp học</h1><p>Chọn phòng để xem thumbnail. Học sinh cần chấp thuận từng yêu cầu; quyền điều khiển hết hạn sau 30 phút.</p></div><label className="screen-room-filter">Phòng máy<select value={roomFilter} onChange={e => setRoomFilter(e.target.value)}><option value="all">Tất cả phòng</option>{rooms.map(room => <option key={room.id} value={room.name}>{room.name}</option>)}<option value="__unassigned">Chưa phân phòng</option></select></label></div>
    {error && <div className="form-error screen-error">{error}</div>}
    <div className="screen-summary"><span><Monitor size={17}/> {visible.length} máy trong danh sách</span><span><Wifi size={16}/> {visible.filter(pc => pc.status === 'online').length} máy online</span><span><ShieldCheck size={16}/> Quyền điều khiển cần học sinh chấp thuận</span></div>
    <div className="screen-wall">{visible.map(pc => {
      const session = sessions.find(item => item.computer_id === pc.id)
      return <article className="screen-card" key={pc.id}>
        <button className="screen-preview" onClick={() => setSelected(pc)} aria-label={`Mở màn hình ${pc.hostname}`}>
          <div className="screen-placeholder"><Monitor size={33}/><span>{session?.status === 'active' ? 'Đang phát · bấm để xem trực tiếp' : session?.status === 'pending' ? 'Đang chờ học sinh chấp thuận…' : pc.status === 'online' ? 'Chưa có phiên chia sẻ' : 'Máy đang offline'}</span></div>
          <span className={`screen-live ${session?.status === 'active' ? 'on' : ''}`}>{session?.status === 'active' ? 'ĐANG PHÁT' : session?.status === 'pending' ? 'ĐANG CHỜ' : 'CHƯA CHIA SẺ'}</span>
        </button>
        <div className="screen-card-meta"><div><b>{pc.hostname}</b><small>{pc.room || 'Chưa phân phòng'} · {pc.windows_user || 'Chưa rõ người dùng'}</small></div><span className={`health-dot ${pc.status === 'online' ? 'green' : 'slate'}`} title={pc.status === 'online' ? 'Online' : 'Offline'}/></div>
        <div className="screen-actions">{session ? <><span className="screen-mode">{session.mode === 'control' ? 'Điều khiển' : 'Chỉ xem'} · {session.status === 'pending' ? 'chờ duyệt' : 'đã cấp quyền'}</span><button className="btn secondary compact" disabled={busy === pc.id} onClick={() => void stop(session)}><CircleStop size={14}/> Kết thúc</button></> : <><button className="btn secondary compact" disabled={pc.status !== 'online' || busy === pc.id} onClick={() => void request(pc,'view')}><Camera size={14}/> Yêu cầu xem</button><button className="btn primary compact" disabled={pc.status !== 'online' || busy === pc.id} onClick={() => void request(pc,'control')}><MousePointer2 size={14}/> Điều khiển</button></>}</div>
      </article>
    })}</div>
    {!visible.length && <section className="panel screen-empty"><WifiOff size={26}/><b>Chưa có máy trong phòng này</b><span>Thêm máy trạm hoặc chọn phòng khác.</span></section>}
    {selected && <ScreenViewer computer={selected} session={sessions.find(item => item.computer_id === selected.id)} onClose={() => setSelected(null)} onStop={stop}/>}
  </>
}

function ScreenImage({ computerId, alt }: { computerId: string; alt: string }) {
  const [url, setUrl] = useState('')
  const [fresh, setFresh] = useState(false)
  useEffect(() => {
    let live = true; let oldUrl = ''
    const update = async () => {
      try { const next = await api.screenFrame(computerId); if (!live) { URL.revokeObjectURL(next); return }; oldUrl && URL.revokeObjectURL(oldUrl); oldUrl = next; setUrl(next); setFresh(true) }
      catch { if (live) setFresh(false) }
    }
    void update(); const timer = window.setInterval(() => void update(), 1000)
    return () => { live = false; window.clearInterval(timer); oldUrl && URL.revokeObjectURL(oldUrl) }
  }, [computerId])
  return url ? <img className="screen-frame" src={url} alt={alt} /> : <div className="screen-placeholder"><Monitor size={33}/><span>{fresh ? 'Đang nhận hình ảnh…' : 'Chờ khung hình đầu tiên…'}</span></div>
}

function ScreenViewer({ computer, session, onClose, onStop }: { computer: Computer; session?: ScreenSession; onClose: () => void; onStop: (session: ScreenSession) => Promise<void> }) {
  const control = session?.mode === 'control' && session.status === 'active'
  const lastMove = useRef(0)
  const send = (command: Parameters<typeof api.sendScreenControl>[1]) => { if (session && control) void api.sendScreenControl(session.id, command).catch(() => undefined) }
  const pointer = (event: React.MouseEvent<HTMLImageElement>) => {
    if (!control) return
    if (Date.now()-lastMove.current < 180) return
    lastMove.current = Date.now()
    const rect = event.currentTarget.getBoundingClientRect()
    const image = event.currentTarget.querySelector('img')
    if (!image?.naturalWidth || !image.naturalHeight) return
    const scale = Math.min(rect.width/image.naturalWidth,rect.height/image.naturalHeight)
    const shownWidth = image.naturalWidth*scale, shownHeight = image.naturalHeight*scale
    const offsetX = (rect.width-shownWidth)/2, offsetY = (rect.height-shownHeight)/2
    const x = Math.max(0,Math.min(10000,Math.round((event.clientX-rect.left-offsetX)/shownWidth*10000)))
    const y = Math.max(0,Math.min(10000,Math.round((event.clientY-rect.top-offsetY)/shownHeight*10000)))
    send({kind:'move',x,y})
  }
  return <GlassDialog className="screen-modal-backdrop" title={`Màn hình ${computer.hostname}`} onClose={onClose}><section className="screen-modal">
    <header><div><span className="eyebrow">{computer.room || 'CHƯA PHÂN PHÒNG'}</span><h2>{computer.hostname}</h2><p>{session?.status === 'pending' ? 'Đang chờ học sinh chấp thuận trên máy.' : control ? 'Điều khiển được cấp quyền; thao tác được gửi khi học sinh đồng ý.' : session?.status === 'active' ? 'Đang xem màn hình theo phiên được chấp thuận.' : 'Chưa có phiên chia sẻ.'}</p></div><button className="btn secondary" onClick={onClose}><Expand size={15}/> Thu nhỏ</button></header>
    {session?.status === 'active' ? <div className={`screen-viewer-image ${control?'remote-control-enabled':''}`} onMouseMove={pointer} onClick={() => { if(control)send({kind:'click',button:'left'}) }} onContextMenu={e => {if(control){e.preventDefault();send({kind:'click',button:'right'})}}} onWheel={e => {if(control){e.preventDefault();send({kind:'scroll',delta:-Math.sign(e.deltaY)*120})}}}>
      <ScreenImage computerId={computer.id} alt={`Màn hình đang phát từ ${computer.hostname}`} />
    </div> : <div className="screen-viewer-wait"><Monitor size={40}/><b>{session?.status === 'pending' ? 'Chờ học sinh chấp thuận yêu cầu' : 'Chưa bắt đầu chia sẻ màn hình'}</b><span>Yêu cầu chia sẻ sẽ hiển thị trên máy học sinh để xác nhận.</span></div>}
    {control && <div className="screen-key-controls"><span>Nhấn vào ảnh để gửi thao tác chuột</span>{['ENTER','ESC','TAB','SPACE','UP','DOWN','LEFT','RIGHT','BACKSPACE'].map(key=><button className="btn secondary compact" key={key} onClick={()=>send({kind:'key',key})}>{key}</button>)}</div>}
    <footer>{session && <span>Mã phiên {session.id.slice(0,8)} · hết hạn {new Date(session.expires_at).toLocaleTimeString('vi-VN',{hour:'2-digit',minute:'2-digit'})}</span>}{session && <button className="btn danger compact" onClick={() => void onStop(session)}><CircleStop size={14}/> Kết thúc phiên</button>}</footer>
  </section></GlassDialog>
}
