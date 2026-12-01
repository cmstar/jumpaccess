import { useEffect, useRef } from 'react'

const day = 24 * 60 * 60 * 1000
const retryDelay = 5 * 60 * 1000

// 每个已登录的资产上下文独立计时。翻页、搜索和切换 Tab 只更新同步时使用的回调。
export function useDailyAssetSync(scope: object | null, synchronize: () => Promise<void>) {
  const latest = useRef(synchronize)
  latest.current = synchronize
  const markComplete = useRef<() => void>(() => {})

  useEffect(() => {
    if (!scope) return
    let due = Date.now() + day
    let running = false
    let disposed = false
    let timer: number

    function schedule() {
      window.clearTimeout(timer)
      timer = window.setTimeout(check, Math.max(0, Math.min(day, due - Date.now())))
    }

    async function check() {
      if (disposed || running) return
      if (Date.now() < due) {
        schedule()
        return
      }
      running = true
      try {
        await latest.current()
      } finally {
        running = false
        if (!disposed) {
          // 成功时由同步入口重置期限。失败、取消或同步仍被占用时稍后重试。
          if (due <= Date.now()) due = Date.now() + retryDelay
          schedule()
        }
      }
    }

    function onResume() {
      if (Date.now() >= due) void check()
    }
    function onVisibilityChange() {
      if (document.visibilityState === 'visible') onResume()
    }
    markComplete.current = () => {
      due = Date.now() + day
      schedule()
    }
    schedule()
    window.addEventListener('focus', onResume)
    window.addEventListener('online', onResume)
    document.addEventListener('visibilitychange', onVisibilityChange)
    return () => {
      disposed = true
      markComplete.current = () => {}
      window.clearTimeout(timer)
      window.removeEventListener('focus', onResume)
      window.removeEventListener('online', onResume)
      document.removeEventListener('visibilitychange', onVisibilityChange)
    }
  }, [scope])

  return () => markComplete.current()
}
