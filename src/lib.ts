import path from 'node:path'

export const DEFAULT_LUMA_URL = 'https://luma.com/buenos-aires'
export const LUMA_ORIGIN = 'https://luma.com'
export const DEFAULT_PLAYWRITER_HOST = '127.0.0.1'

export function playwriterClientEnvironment(
  environment: NodeJS.ProcessEnv,
): NodeJS.ProcessEnv {
  return {
    ...environment,
    PLAYWRITER_HOST: environment.PLAYWRITER_HOST || DEFAULT_PLAYWRITER_HOST,
  }
}

export type EventStartWindowResult = 'included' | 'outside-window' | 'missing-start'

export function parsePositiveInt(name: string, value: string): number {
  const parsed = Number.parseInt(value, 10)
  if (!Number.isFinite(parsed) || parsed <= 0) {
    throw new Error(name + ' must be a positive integer')
  }
  return parsed
}

export function parseDateTime(name: string, value: string): number {
  const parsed = Date.parse(value)
  if (!Number.isFinite(parsed)) {
    throw new Error(name + ' must be a valid date/time')
  }
  return parsed
}

export function classifyEventStartForWindow(
  startsAt: unknown,
  startMs: number | null,
  endMs: number | null,
): EventStartWindowResult {
  if (startMs === null && endMs === null) return 'included'
  if (typeof startsAt !== 'string' || startsAt.trim().length === 0) return 'missing-start'

  const startsAtMs = Date.parse(startsAt)
  if (!Number.isFinite(startsAtMs)) return 'missing-start'
  if (startMs !== null && startsAtMs < startMs) return 'outside-window'
  if (endMs !== null && startsAtMs >= endMs) return 'outside-window'

  return 'included'
}

export function timestampForFile(date = new Date()): string {
  return date.toISOString().replace(/[:.]/g, '-')
}

export function defaultOutputPath(repoRoot: string, date = new Date()): string {
  return path.join(repoRoot, 'exports', 'luma-events-' + timestampForFile(date) + '.jsonl')
}

export function cleanEventUrl(rawUrl: string): string {
  const url = new URL(rawUrl, LUMA_ORIGIN)
  if (url.origin !== LUMA_ORIGIN) {
    throw new Error('Expected a luma.com event URL, received: ' + rawUrl)
  }

  url.search = ''
  url.hash = ''
  return url.href
}

export function eventIdFromUrl(rawUrl: string): string | null {
  const url = new URL(rawUrl, LUMA_ORIGIN)
  if (url.origin !== LUMA_ORIGIN) return null

  const segments = url.pathname.split('/').filter(Boolean)
  return segments.length === 1 ? segments[0] : null
}

export function isLumaEventUrl(rawUrl: string): boolean {
  try {
    return eventIdFromUrl(rawUrl) !== null
  } catch {
    return false
  }
}

export function isInsideDirectory(candidatePath: string, parentPath: string): boolean {
  const relative = path.relative(parentPath, candidatePath)
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative))
}
