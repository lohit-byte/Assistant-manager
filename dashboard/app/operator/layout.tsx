import AdminGuard from '@/components/player/admin-guard'
import OperatorShell from '@/components/operator-shell'
import { ToastProvider } from '@/lib/toast'

/**
 * The operator console: the same side rail and spacing as the server dashboard,
 * with a direct way back to the Player Pass product. Access is checked inside the
 * frame so the admin guard's states keep the console's main padding.
 */
export default function OperatorLayout({ children }: { children: React.ReactNode }) {
  return (
    <ToastProvider>
      <OperatorShell>
        <AdminGuard>{children}</AdminGuard>
      </OperatorShell>
    </ToastProvider>
  )
}
