import { useMemo, useState } from 'react'
import { AlertTriangle, Check, Clock3, Monitor, Search, WifiOff } from 'lucide-react'
import type { Computer, InstalledApplication, Room } from '../api'
import './lesson-readiness.css'

type Readiness = 'ready' | 'missing' | 'stale' | 'offline'

type ComputerReadiness = {
  computer: Computer
  state: Readiness
}

const inventoryFreshnessMs = 12 * 60 * 1000

export function LessonReadinessView({ computers, rooms, applications, loading }: {
  computers: Computer[]
  rooms: Room[]
  applications: InstalledApplication[]
  loading: boolean
}) {
  const [room, setRoom] = useState('all')
  const [requiredApp, setRequiredApp] = useState('')
  const [query, setQuery] = useState('')

  const appChoices = useMemo(() => [...new Set(applications.map(app => app.name))]
    .sort((left, right) => left.localeCompare(right, 'vi')), [applications])

  const roomComputers = useMemo(() => computers.filter(computer =>
    room === 'all' || (room === '__unassigned' ? !computer.room : computer.room === room)
  ), [computers, room])

  const results = useMemo<ComputerReadiness[]>(() => {
    const now = Date.now()
    return roomComputers.map(computer => {
      if (computer.status !== 'online') return { computer, state: 'offline' }

      const inventoryAt = computer.last_inventory_at ? new Date(computer.last_inventory_at).getTime() : 0
      if (!inventoryAt || !Number.isFinite(inventoryAt) || now - inventoryAt > inventoryFreshnessMs) {
        return { computer, state: 'stale' }
      }

      if (!requiredApp.trim()) return { computer, state: 'ready' }

      const hasApplication = applications.some(app =>
        app.computer_id === computer.id && app.installed && app.name.toLocaleLowerCase('vi-VN') === requiredApp.trim().toLocaleLowerCase('vi-VN')
      )
      return { computer, state: hasApplication ? 'ready' : 'missing' }
    })
  }, [roomComputers, applications, requiredApp])

  const visible = useMemo(() => {
    const normalized = query.trim().toLocaleLowerCase('vi-VN')
    if (!normalized) return results
    return results.filter(({ computer }) =>
      [computer.hostname, computer.room, computer.windows_user]
        .some(value => value?.toLocaleLowerCase('vi-VN').includes(normalized))
    )
  }, [results, query])

  const count = (state: Readiness) => results.filter(item => item.state === state).length
  const readyCount = count('ready')

  return <>
    <div className="page-head lesson-readiness-head">
      <div>
        <span className="eyebrow">TRƯỚC GIỜ VÀO LỚP</span>
        <h1>Chuẩn bị tiết học</h1>
        <p>Kiểm tra kết nối máy và phần mềm cần dùng trong phòng.</p>
      </div>
      <div className="lesson-readiness-filters">
        <label>Phòng máy
          <select value={room} onChange={event => setRoom(event.target.value)}>
            <option value="all">Tất cả phòng</option>
            {rooms.map(item => <option key={item.id} value={item.name}>{item.name}</option>)}
            <option value="__unassigned">Chưa phân phòng</option>
          </select>
        </label>
        <label>Ứng dụng cần có
          <input list="lesson-readiness-apps" value={requiredApp} onChange={event => setRequiredApp(event.target.value)} placeholder="Ví dụ: LibreOffice" />
          <datalist id="lesson-readiness-apps">{appChoices.map(name => <option key={name} value={name} />)}</datalist>
        </label>
      </div>
    </div>

    <div className="lesson-readiness-summary">
      <article className="lesson-readiness-stat ready"><span>Sẵn sàng</span><b>{readyCount}<small> / {results.length}</small></b></article>
      <article className="lesson-readiness-stat missing"><span>Thiếu ứng dụng</span><b>{count('missing')}</b></article>
      <article className="lesson-readiness-stat stale"><span>Chưa đồng bộ gần đây</span><b>{count('stale')}</b></article>
      <article className="lesson-readiness-stat offline"><span>Offline</span><b>{count('offline')}</b></article>
    </div>

    {!requiredApp.trim() && <div className="lesson-readiness-note"><AlertTriangle size={17} /><span>Chọn ứng dụng để kiểm tra phần mềm trên từng máy. Trạng thái sẵn sàng hiện chỉ xác nhận Agent online và inventory còn mới.</span></div>}
    {requiredApp.trim() && !appChoices.some(name => name.toLocaleLowerCase('vi-VN') === requiredApp.trim().toLocaleLowerCase('vi-VN')) && <div className="lesson-readiness-note"><Search size={17} /><span>Chưa thấy “{requiredApp.trim()}” trong inventory đã đồng bộ. Có thể nhập tên để kiểm tra sau khi Agent gửi dữ liệu.</span></div>}

    <section className="panel computers-panel full-table-panel lesson-readiness-panel">
      <div className="table-toolbar app-toolbar">
        <label className="searchbox"><Search size={15} /><input value={query} onChange={event => setQuery(event.target.value)} placeholder="Tìm máy hoặc người dùng…" /></label>
        <span className="muted">{visible.length} máy · kiểm kê ứng dụng cập nhật mỗi 5 phút</span>
      </div>
      <div className="table-scroll"><table><thead><tr><th>TRẠNG THÁI</th><th>MÁY TÍNH</th><th>PHÒNG MÁY</th><th>ỨNG DỤNG</th><th>HEARTBEAT</th><th>KIỂM KÊ PHẦN MỀM</th></tr></thead><tbody>
        {visible.length ? visible.map(({ computer, state }) => <tr key={computer.id}>
          <td><ReadinessBadge state={state} /></td>
          <td><b>{computer.hostname}</b><small>{computer.windows_user || 'Chưa rõ người dùng'}</small></td>
          <td>{computer.room || 'Chưa phân phòng'}</td>
          <td>{requiredApp.trim() || 'Chưa chọn ứng dụng'}</td>
          <td>{formatDate(computer.last_seen)}</td>
          <td>{formatDate(computer.last_inventory_at)}</td>
        </tr>) : <tr><td colSpan={6}><div className="empty-state"><div className="empty-icon"><Monitor /></div><b>{loading ? 'Đang tải danh sách máy' : 'Chưa có máy trong phạm vi này'}</b><span>Chọn phòng khác hoặc đăng ký máy trạm.</span></div></td></tr>}
      </tbody></table></div>
    </section>
  </>
}

function ReadinessBadge({ state }: { state: Readiness }) {
  if (state === 'ready') return <span className="lesson-readiness-badge ready"><Check size={14} /> Sẵn sàng</span>
  if (state === 'missing') return <span className="lesson-readiness-badge missing"><AlertTriangle size={14} /> Thiếu ứng dụng</span>
  if (state === 'stale') return <span className="lesson-readiness-badge stale"><Clock3 size={14} /> Chưa rõ trạng thái</span>
  return <span className="lesson-readiness-badge offline"><WifiOff size={14} /> Offline</span>
}

function formatDate(value: string | null) {
  if (!value) return 'Chưa có dữ liệu'
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? 'Chưa có dữ liệu' : date.toLocaleString('vi-VN')
}
