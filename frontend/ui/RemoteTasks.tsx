import { useCallback, useEffect, useRef, useState } from 'react'
import { FolderOpen, Loader2, Play, RefreshCw, Square, Terminal } from 'lucide-react'
import { api, type RemoteTask } from '../api'


/**
 * #3 Chạy lệnh từ xa & #4 đọc cây thư mục máy học sinh — mở trong chi tiết máy.
 * Chỉ giáo viên/admin thấy; mọi task được ghi log phía server.
 */
export function RemoteTasks({ computerId, online }: { computerId: string; online: boolean }) {
  const [tasks, setTasks] = useState<RemoteTask[]>([])
  const [command, setCommand] = useState('')
  const [path, setPath] = useState('C:\\Users')
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const bottomRef = useRef<HTMLDivElement | null>(null)

  const load = useCallback(async () => {
    try { setTasks(await api.listTasks(computerId)); setError('') }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'Không tải được danh sách lệnh') }
  }, [computerId])

  useEffect(() => {
    void load()
    const timer = window.setInterval(() => {
      void load()
    }, 2500)
    return () => window.clearInterval(timer)
  }, [load])

  const run = async (kind: 'command' | 'list_dir', payload: { command?: string; path?: string }) => {
    setBusy(kind); setError('')
    try {
      await api.createTask(computerId, kind, payload)
      await load()
      bottomRef.current?.scrollIntoView({ behavior: 'smooth' })
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Không gửi được lệnh') }
    finally { setBusy('') }
  }

  const cancel = async (task: RemoteTask) => {
    setBusy(task.id); setError('')
    try { await api.cancelTask(computerId, task.id); await load() }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'Không hủy được lệnh') }
    finally { setBusy('') }
  }

  return (
    <section className="remote-tasks">
      <b><Terminal size={15} /> Lệnh từ xa &amp; thư mục</b>
      <p className="remote-tasks-hint">Chạy lệnh PowerShell hoặc đọc thư mục trên máy này. Học sinh không cần thao tác; mọi lệnh được ghi nhật ký hoạt động.</p>
      {!online && <div className="form-error">Máy đang offline — lệnh sẽ chờ đến khi máy lên mạng.</div>}
      {error && <div className="form-error">{error}</div>}

      <div className="remote-row">
        <input value={command} onChange={e => setCommand(e.target.value)} placeholder="VD: Get-Process | Sort-Object CPU -Descending | Select-Object -First 10" disabled={busy === 'command'} />
        <button type="button" className="btn primary compact" disabled={!command.trim() || busy === 'command'} onClick={() => void run('command', { command: command.trim() })}>
          {busy === 'command' ? <Loader2 size={14} className="spin" /> : <Play size={14} />} Chạy lệnh
        </button>
      </div>
      <div className="remote-row">
        <input value={path} onChange={e => setPath(e.target.value)} placeholder="Đường dẫn thư mục, ví dụ C:\Users" disabled={busy === 'list_dir'} />
        <button type="button" className="btn secondary compact" disabled={!path.trim() || busy === 'list_dir'} onClick={() => void run('list_dir', { path: path.trim() })}>
          {busy === 'list_dir' ? <Loader2 size={14} className="spin" /> : <FolderOpen size={14} />} Xem thư mục
        </button>
        <button type="button" className="btn secondary compact" onClick={() => void load()}><RefreshCw size={14} /> Làm mới</button>
      </div>

      <div className="remote-list">
        {[...tasks].reverse().map(task => (
          <article key={task.id} className={`remote-item ${task.status}`}>
            <header>
              <span className="remote-kind">{task.kind === 'command' ? 'LỆNH' : 'THƯ MỤC'}</span>
              <code className="remote-payload">{task.payload.command ?? task.payload.path}</code>
              <span className={`remote-status ${task.status}`}>{task.status === 'pending' ? 'CHỜ' : task.status === 'running' ? 'ĐANG CHẠY' : task.status === 'done' ? 'XONG' : task.status === 'cancelled' ? 'ĐÃ HỦY' : 'LỖI'}</span>
              {task.status === 'pending' && <button type="button" className="text-link" disabled={busy === task.id} onClick={() => void cancel(task)}><Square size={12} /> Hủy</button>}
            </header>
            {task.result?.entries && (
              <div className="remote-dir">
                {task.result.entries.map(entry => (
                  <button type="button" key={entry.name} className={`dir-entry ${entry.is_dir ? 'dir' : ''}`} disabled={!entry.is_dir}
                    onClick={() => { if (entry.is_dir) { const next = `${task.result?.path ?? ''}\\${entry.name}`.replace(/\\\\/g, '\\'); setPath(next); void run('list_dir', { path: next }) } }}>
                    <FolderOpen size={12} /> {entry.name}
                    {!entry.is_dir && <small>{formatSize(entry.size_bytes)}</small>}
                  </button>
                ))}
                {!task.result.entries.length && <small>Thư mục trống.</small>}
              </div>
            )}
            {task.result?.stdout && <pre className="remote-output">{task.result.stdout.slice(0, 4000)}{task.result.stdout.length > 4000 ? '…' : ''}</pre>}
            {task.result?.stderr && <pre className="remote-output error">{task.result.stderr.slice(0, 2000)}</pre>}
            {task.result?.error && <pre className="remote-output error">{task.result.error}</pre>}
            <footer>
              <small>{new Date(task.created_at).toLocaleString('vi-VN')} · {task.created_by}</small>
              {task.exit_code !== null && <small>exit {task.exit_code}</small>}
            </footer>
          </article>
        ))}
        {!tasks.length && <small className="remote-empty">Chưa có lệnh nào — thử chạy lệnh trên.</small>}
        <div ref={bottomRef} />
      </div>
    </section>
  )
}

function formatSize(bytes: number): string {
  if (bytes >= 1_000_000) return `${(bytes / 1_000_000).toFixed(1)} MB`
  if (bytes >= 1_000) return `${(bytes / 1_000).toFixed(1)} KB`
  return `${bytes} B`
}
