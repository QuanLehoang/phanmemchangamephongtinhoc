import { useEffect, useId, useRef, type ReactNode } from 'react'

type GlassDialogProps = {
  title: string
  children: ReactNode
  onClose: () => void
  className?: string
}

export function GlassDialog({ title, children, onClose, className }: GlassDialogProps) {
  const dialogRef = useRef<HTMLDialogElement>(null)
  const titleId = useId()

  useEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) return
    const trigger = document.activeElement
    dialog.showModal()
    return () => {
      dialog.close()
      if (trigger instanceof HTMLElement && trigger.isConnected) trigger.focus()
    }
  }, [])

  return <dialog
    ref={dialogRef}
    className={`modal-backdrop ${className ?? ''}`}
    aria-labelledby={titleId}
    onCancel={event => { event.preventDefault(); onClose() }}
    onClick={event => { if (event.target === event.currentTarget) onClose() }}
  >
    <span className="dialog-label" id={titleId}>{title}</span>
    {children}
  </dialog>
}
