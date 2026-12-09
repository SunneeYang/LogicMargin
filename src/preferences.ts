export interface UserPreferences {
  mode?: 'system' | 'light' | 'dark'
  locale?: 'zh-CN' | 'en'
  codeSplit?: boolean
  showMinimap?: boolean
  showNodeCode?: boolean
  shortcuts?: Record<string, string>
  sidebarLeft?: number
  sidebarRight?: number
}

export async function fetchServerPreferences(signal?: AbortSignal): Promise<UserPreferences | null> {
  const response = await fetch('/api/preferences', { cache: 'no-store', signal })
  if (!response.ok) return null
  const data: unknown = await response.json()
  if (!data || typeof data !== 'object' || Array.isArray(data)) return null
  return data as UserPreferences
}

export async function saveServerPreferences(payload: UserPreferences): Promise<boolean> {
  const response = await fetch('/api/preferences', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  })
  return response.ok
}
