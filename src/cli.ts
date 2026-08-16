#!/usr/bin/env bun

import { spawnSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  DEFAULT_LUMA_URL,
  classifyEventStartForWindow,
  cleanEventUrl,
  defaultOutputPath,
  isLumaEventUrl,
  parseDateTime,
  parsePositiveInt,
  playwriterClientEnvironment,
} from './lib.ts'

const PLAYWRITER_BIN = process.env.PLAYWRITER_BIN || 'playwriter'
const PLAYWRITER_ENV = playwriterClientEnvironment(process.env)

interface CliOptions {
  url: string
  out: string
  browser?: string
  session?: string
  limit?: number
  start?: string
  end?: string
  maxScrolls: number
  stableRounds: number
  initialWaitMs: number
  scrollWaitMs: number
  detailWaitMs: number
  navigationTimeoutMs: number
  viewportWidth: number
  viewportHeight: number
  timeoutMs: number
  detailBatchSize: number
  detailConcurrency: number
  keepSession: boolean
}

function usage(): string {
  return [
    'Usage:',
    '  luma-events-exporter doctor',
    '  luma-events-exporter export [options]',
    '  luma-events-exporter [options]',
    '',
    'Options:',
    '  --url <url>                    Luma city page (default: Buenos Aires)',
    '  --out <path>                   JSONL output path',
    '  --browser <key>                Playwriter browser key; defaults to first extension Chrome',
    '  --session <id>                 Reuse an existing Playwriter session',
    '  --start <datetime>             Include events starting at/after this date-time',
    '  --end <datetime>               Include events starting before this date-time',
    '  --limit <n>                    Inspect only the first n discovered Luma event pages',
    '  --max-scrolls <n>              Max city-page scroll attempts (default: 30)',
    '  --stable-rounds <n>            Stop after n stable scroll rounds (default: 3)',
    '  --initial-wait-ms <n>          Initial city page wait (default: 4000)',
    '  --scroll-wait-ms <n>           Wait after each scroll (default: 1500)',
    '  --detail-wait-ms <n>           Wait after each detail navigation (default: 1500)',
    '  --navigation-timeout-ms <n>    Page navigation timeout (default: 60000)',
    '  --timeout-ms <n>               Playwriter file timeout, capped at 240000 (default: 240000)',
    '  --detail-batch-size <n>        Detail pages per Playwriter command (default: 1)',
    '  --detail-concurrency <n>       Must remain 1 because one tracked page is reused (default: 1)',
    '  --keep-session                 Keep auto-created Playwriter session',
    '  --help                         Show this help',
    '',
    'Environment:',
    '  PLAYWRITER_BIN                 Override the Playwriter binary',
    '  PLAYWRITER_HOST                Shared Playwriter relay host (default: 127.0.0.1)',
    '',
  ].join('\n')
}

function nextArg(args: string[], index: number, name: string): string {
  const value = args[index + 1]
  if (!value || value.startsWith('--')) {
    throw new Error(name + ' requires a value')
  }
  return value
}

function parseCommand(args: string[]): { command: 'doctor' | 'export'; args: string[] } {
  const [first, ...rest] = args
  if (first === 'doctor') return { command: 'doctor', args: rest }
  if (first === 'export') return { command: 'export', args: rest }
  return { command: 'export', args }
}

function parseArgs(args: string[], repoRoot: string): CliOptions {
  const options: CliOptions = {
    url: DEFAULT_LUMA_URL,
    out: defaultOutputPath(repoRoot),
    maxScrolls: 30,
    stableRounds: 3,
    initialWaitMs: 4000,
    scrollWaitMs: 1500,
    detailWaitMs: 1500,
    navigationTimeoutMs: 60000,
    viewportWidth: 1440,
    viewportHeight: 1000,
    timeoutMs: 240000,
    detailBatchSize: 1,
    detailConcurrency: 1,
    keepSession: false,
  }

  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]

    switch (arg) {
      case '--help':
      case '-h':
        console.log(usage())
        process.exit(0)
      case '--url':
        options.url = nextArg(args, index, arg)
        index += 1
        break
      case '--out':
        options.out = path.resolve(nextArg(args, index, arg))
        index += 1
        break
      case '--browser':
        options.browser = nextArg(args, index, arg)
        index += 1
        break
      case '--session':
        options.session = nextArg(args, index, arg)
        index += 1
        break
      case '--start':
        options.start = nextArg(args, index, arg)
        parseDateTime(arg, options.start)
        index += 1
        break
      case '--end':
        options.end = nextArg(args, index, arg)
        parseDateTime(arg, options.end)
        index += 1
        break
      case '--limit':
        options.limit = parsePositiveInt(arg, nextArg(args, index, arg))
        index += 1
        break
      case '--max-scrolls':
        options.maxScrolls = parsePositiveInt(arg, nextArg(args, index, arg))
        index += 1
        break
      case '--stable-rounds':
        options.stableRounds = parsePositiveInt(arg, nextArg(args, index, arg))
        index += 1
        break
      case '--initial-wait-ms':
        options.initialWaitMs = parsePositiveInt(arg, nextArg(args, index, arg))
        index += 1
        break
      case '--scroll-wait-ms':
        options.scrollWaitMs = parsePositiveInt(arg, nextArg(args, index, arg))
        index += 1
        break
      case '--detail-wait-ms':
        options.detailWaitMs = parsePositiveInt(arg, nextArg(args, index, arg))
        index += 1
        break
      case '--navigation-timeout-ms':
        options.navigationTimeoutMs = parsePositiveInt(arg, nextArg(args, index, arg))
        index += 1
        break
      case '--timeout-ms':
        options.timeoutMs = parsePositiveInt(arg, nextArg(args, index, arg))
        index += 1
        break
      case '--detail-batch-size':
        options.detailBatchSize = parsePositiveInt(arg, nextArg(args, index, arg))
        index += 1
        break
      case '--detail-concurrency':
        options.detailConcurrency = parsePositiveInt(arg, nextArg(args, index, arg))
        index += 1
        break
      case '--keep-session':
        options.keepSession = true
        break
      default:
        throw new Error('Unknown option: ' + arg)
    }
  }

  if (options.detailConcurrency !== 1) {
    throw new Error('--detail-concurrency must be 1; detail pages reuse one tracked Playwriter page')
  }

  return options
}

function runPlaywriter(args: string[]): string {
  const result = spawnSync(PLAYWRITER_BIN, args, {
    encoding: 'utf8',
    env: PLAYWRITER_ENV,
  })

  if (result.stdout) process.stdout.write(result.stdout)
  if (result.stderr) process.stderr.write(result.stderr)

  if (result.status !== 0) {
    throw new Error(
      'playwriter ' + args.join(' ') + ' failed with exit code ' + String(result.status),
    )
  }

  return result.stdout || ''
}

function runPlaywriterStreaming(args: string[]): void {
  const result = spawnSync(PLAYWRITER_BIN, args, {
    env: PLAYWRITER_ENV,
    stdio: ['inherit', 'inherit', 'pipe'],
  })

  if (result.error) throw result.error
  if (result.stderr) process.stderr.write(result.stderr)
  if (result.status !== 0) {
    const detail = result.stderr ? result.stderr.toString().trim() : ''
    throw new Error(
      'playwriter ' +
        args.join(' ') +
        ' failed with exit code ' +
        String(result.status) +
        (detail ? ': ' + detail : ''),
    )
  }
}

function progress(message: string): void {
  console.log('[luma-events-exporter] ' + message)
}

function detectBrowserKey(): string {
  const output = runPlaywriter(['browser', 'list'])
  const browserLine = output
    .split('\n')
    .map((line) => line.trim())
    .find((line) => /^\S+\s+extension\s+/.test(line))

  if (!browserLine) {
    throw new Error(
      'No extension-connected Playwriter browser found. Open Chrome with the Playwriter extension, or pass --browser <key>.',
    )
  }

  return browserLine.split(/\s+/)[0]
}

function createSession(browser: string): string {
  const output = runPlaywriter(['session', 'new', '--browser', browser])
  const match = output.match(/Session\s+(\S+)\s+created/)
  if (!match?.[1]) {
    throw new Error('Could not parse Playwriter session id')
  }
  return match[1]
}

function deleteSession(session: string): void {
  try {
    runPlaywriter(['session', 'delete', session])
  } catch (error) {
    console.warn(
      '[luma-events-exporter] Could not delete Playwriter session ' +
        session +
        ': ' +
        (error instanceof Error ? error.message : String(error)),
    )
  }
}

function doctor(): void {
  console.log('[doctor] Playwriter binary: ' + PLAYWRITER_BIN)
  console.log('[doctor] Shared relay host: ' + String(PLAYWRITER_ENV.PLAYWRITER_HOST))
  runPlaywriter(['--version'])
  runPlaywriter(['browser', 'list'])
}

function jsonlRowCount(filePath: string): number {
  return readFileSync(filePath, 'utf8')
    .split('\n')
    .filter((line) => line.trim().length > 0).length
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function readJsonFile(filePath: string): Record<string, unknown> {
  const value: unknown = JSON.parse(readFileSync(filePath, 'utf8'))
  if (!isRecord(value)) {
    throw new Error('Expected a JSON object in ' + filePath)
  }
  return value
}

function readJsonlRecords(filePath: string): Record<string, unknown>[] {
  return readFileSync(filePath, 'utf8')
    .split('\n')
    .filter((line) => line.trim().length > 0)
    .map((line, index) => {
      const value: unknown = JSON.parse(line)
      if (!isRecord(value)) {
        throw new Error('Expected a JSON object on line ' + String(index + 1) + ' in ' + filePath)
      }
      return value
    })
}

function stringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return value.filter((item): item is string => typeof item === 'string')
}

function recordArray(value: unknown): Record<string, unknown>[] {
  if (!Array.isArray(value)) return []
  return value.filter(isRecord)
}

function numberValue(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0
}

function chunk<T>(items: T[], size: number): T[][] {
  const chunks: T[][] = []
  for (let index = 0; index < items.length; index += size) {
    chunks.push(items.slice(index, index + size))
  }
  return chunks
}

function dateWindow(options: CliOptions): { startMs: number | null; endMs: number | null } {
  const startMs = options.start ? parseDateTime('--start', options.start) : null
  const endMs = options.end ? parseDateTime('--end', options.end) : null

  if (startMs !== null && endMs !== null && endMs <= startMs) {
    throw new Error('--end must be after --start')
  }

  return { startMs, endMs }
}

function filterRecordsForDateWindow(
  records: Record<string, unknown>[],
  startMs: number | null,
  endMs: number | null,
): {
  records: Record<string, unknown>[]
  eventsInTimeRange: number
  skippedOutsideTimeRange: number
  skippedMissingStartTime: number
} {
  if (startMs === null && endMs === null) {
    return {
      records,
      eventsInTimeRange: records.length,
      skippedOutsideTimeRange: 0,
      skippedMissingStartTime: 0,
    }
  }

  const included: Record<string, unknown>[] = []
  let skippedOutsideTimeRange = 0
  let skippedMissingStartTime = 0

  for (const record of records) {
    const result = classifyEventStartForWindow(record.starts_at, startMs, endMs)
    if (result === 'included') {
      included.push(record)
    } else if (result === 'outside-window') {
      skippedOutsideTimeRange += 1
    } else {
      skippedMissingStartTime += 1
    }
  }

  return {
    records: included,
    eventsInTimeRange: included.length,
    skippedOutsideTimeRange,
    skippedMissingStartTime,
  }
}

function runBrowserScript(
  session: string,
  browserScript: string,
  config: Record<string, unknown>,
  timeoutMs: number,
): void {
  const embeddedScriptPath = path.join(
    os.tmpdir(),
    'luma-events-exporter-' + String(process.pid) + '-' + String(Date.now()) + '.cjs',
  )
  writeFileSync(
    embeddedScriptPath,
    'globalThis.LUMA_EXPORT_CONFIG = ' +
      JSON.stringify(config) +
      ';\n' +
      readFileSync(browserScript, 'utf8'),
  )

  try {
    // Playwriter 0.4.0 has an observed transport ceiling near 300 seconds.
    // Keep every invocation below it even when a caller supplies a larger value.
    runPlaywriterStreaming([
      '-s',
      session,
      '-f',
      embeddedScriptPath,
      '--timeout',
      String(Math.min(timeoutMs, 240_000)),
    ])
  } finally {
    rmSync(embeddedScriptPath, { force: true })
  }
}

function isTransientPlaywriterError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error)
  return /fetch failed|context was destroyed|execution context|err_aborted|closed|transport|timeout|timed out/i.test(
    message,
  )
}

function resetSession(session: string): void {
  progress('resetting Playwriter session ' + session + ' before retry')
  runPlaywriter(['session', 'reset', session])
}

function runPhaseWithRecovery(
  currentSession: () => string,
  recoverSession: () => void,
  browserScript: string,
  config: Record<string, unknown>,
  timeoutMs: number,
  phase: string,
): void {
  let lastError: unknown
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    try {
      runBrowserScript(currentSession(), browserScript, config, timeoutMs)
      return
    } catch (error) {
      lastError = error
      if (!isTransientPlaywriterError(error) || attempt === 3) throw error
      progress(
        phase + ' failed on attempt ' + String(attempt) + '; preserving checkpoints and retrying',
      )
      recoverSession()
    }
  }
  throw lastError instanceof Error ? lastError : new Error(String(lastError))
}

function requireJsonlSummary(
  jsonlPath: string,
  playwriterError?: Error,
): Record<string, unknown> {
  const summaryPath = jsonlPath + '.summary.json'
  if (!existsSync(jsonlPath) || !existsSync(summaryPath)) {
    if (playwriterError) throw playwriterError
    throw new Error('Playwriter did not create expected output: ' + jsonlPath)
  }

  const summary = readJsonFile(summaryPath)
  const expectedRows = summary.written_events
  if (typeof expectedRows === 'number') {
    const actualRows = jsonlRowCount(jsonlPath)
    if (actualRows !== expectedRows) {
      throw new Error(
        'Output row count mismatch: summary expected ' +
          String(expectedRows) +
          ', JSONL has ' +
          String(actualRows),
      )
    }
  }

  if (playwriterError) {
    console.warn(
      '[luma-events-exporter] Playwriter exited non-zero after writing output: ' +
        playwriterError.message,
    )
  }

  return summary
}

function runExport(options: CliOptions, repoRoot: string, browserScript: string): void {
  mkdirSync(path.dirname(options.out), { recursive: true })
  const { startMs, endMs } = dateWindow(options)
  const tempDir = path.join(
    repoRoot,
    '.luma-events-exporter',
    'run-' + String(process.pid) + '-' + String(Date.now()),
  )
  mkdirSync(tempDir, { recursive: true })

  progress('starting export to ' + options.out)
  progress(
    'window ' +
      (options.start || 'unbounded') +
      ' to ' +
      (options.end || 'unbounded') +
      '; source ' +
      options.url,
  )
  if (!options.session) progress('detecting an extension-connected browser')
  const browser = options.browser || (options.session ? undefined : detectBrowserKey())
  if (!options.session) progress('creating Playwriter session with browser ' + String(browser))
  let session = options.session || createSession(browser as string)
  const createdSession = !options.session
  const ownedSessions = new Set<string>(createdSession ? [session] : [])
  progress((createdSession ? 'created' : 'reusing') + ' Playwriter session ' + session)
  const commonConfig = {
    url: options.url,
    maxScrolls: options.maxScrolls,
    stableRounds: options.stableRounds,
    initialWaitMs: options.initialWaitMs,
    scrollWaitMs: options.scrollWaitMs,
    detailWaitMs: options.detailWaitMs,
    navigationTimeoutMs: options.navigationTimeoutMs,
    viewportWidth: options.viewportWidth,
    viewportHeight: options.viewportHeight,
    detailConcurrency: options.detailConcurrency,
  }

  let cleanedUp = false
  let completed = false
  function cleanup(): void {
    if (cleanedUp) return
    cleanedUp = true

    if (!options.keepSession) {
      for (const ownedSession of ownedSessions) {
        progress('deleting Playwriter session ' + ownedSession)
        deleteSession(ownedSession)
      }
    }

    if (completed) {
      rmSync(tempDir, { recursive: true, force: true })
    }
  }

  process.once('SIGINT', () => {
    cleanup()
    process.exit(130)
  })

  process.once('SIGTERM', () => {
    cleanup()
    process.exit(143)
  })

  function recoverSession(): void {
    try {
      resetSession(session)
      return
    } catch (error) {
      console.warn(
        '[luma-events-exporter] Could not reset Playwriter session ' +
          session +
          '; creating a replacement: ' +
          (error instanceof Error ? error.message : String(error)),
      )
    }

    const replacementBrowser = options.browser || detectBrowserKey()
    session = createSession(replacementBrowser)
    ownedSessions.add(session)
    progress('created replacement Playwriter session ' + session)
  }

  try {
    const discoveryPath = path.join(tempDir, 'discovery.json')
    let discoveryError: Error | undefined
    progress('discovering Luma events')
    try {
      runPhaseWithRecovery(
        () => session,
        recoverSession,
        browserScript,
        { ...commonConfig, mode: 'discover', out: discoveryPath },
        options.timeoutMs,
        'discovery',
      )
    } catch (error) {
      discoveryError = error instanceof Error ? error : new Error(String(error))
      if (!existsSync(discoveryPath)) throw discoveryError
      console.warn(
        '[luma-events-exporter] Playwriter exited non-zero after writing discovery: ' +
          discoveryError.message,
      )
    }

    const discovery = readJsonFile(discoveryPath)
    const discoveredUrls = Array.from(
      new Set(
        stringArray(discovery.urls)
          .map(cleanEventUrl)
          .filter(isLumaEventUrl),
      ),
    )
    const urls = options.limit ? discoveredUrls.slice(0, options.limit) : discoveredUrls
    const batches = chunk(urls, options.detailBatchSize)
    progress(
      'discovered ' +
        discoveredUrls.length +
        ' events; ' +
        urls.length +
        ' queued across ' +
        batches.length +
        ' detail batches',
    )
    const detailRecords: Record<string, unknown>[] = []
    const detailErrors: Record<string, unknown>[] = []
    let successfulDetailEvents = 0
    let failedDetailEvents = 0

    for (const [batchIndex, batchUrls] of batches.entries()) {
      const batchNumber = batchIndex + 1
      const batchOut = path.join(tempDir, 'batch-' + String(batchNumber).padStart(3, '0') + '.jsonl')
      let batchError: Error | undefined

      progress(
        'starting detail batch ' +
          batchNumber +
          '/' +
          batches.length +
          ' (' +
          batchUrls.length +
          ' events)',
      )

      try {
        runPhaseWithRecovery(
          () => session,
          recoverSession,
          browserScript,
          {
            ...commonConfig,
            mode: 'details',
            out: batchOut,
            urls: batchUrls,
            batchIndex: batchNumber,
            batchTotal: batches.length,
          },
          options.timeoutMs,
          'detail batch ' + String(batchNumber),
        )
      } catch (error) {
        batchError = error instanceof Error ? error : new Error(String(error))
      }

      const batchSummary = requireJsonlSummary(batchOut, batchError)
      detailRecords.push(...readJsonlRecords(batchOut))
      successfulDetailEvents += numberValue(batchSummary.successful_detail_events)
      failedDetailEvents += numberValue(batchSummary.failed_detail_events)
      detailErrors.push(...recordArray(batchSummary.detail_errors))
      progress(
        'finished detail batch ' +
          batchNumber +
          '/' +
          batches.length +
          '; ' +
          successfulDetailEvents +
          ' succeeded and ' +
          failedDetailEvents +
          ' failed so far',
      )
    }

    const dateFiltered = filterRecordsForDateWindow(detailRecords, startMs, endMs)
    progress(
      'date filtering kept ' +
        dateFiltered.eventsInTimeRange +
        ' events; writing final JSONL and summary',
    )
    const output = dateFiltered.records.map((record) => JSON.stringify(record)).join('\n')
    writeFileSync(options.out, output + (output ? '\n' : ''))

    const summary = {
      out: options.out,
      source_url: options.url,
      discovered_events: discoveredUrls.length,
      attempted_detail_events: urls.length,
      events_in_time_range: dateFiltered.eventsInTimeRange,
      skipped_outside_time_range: dateFiltered.skippedOutsideTimeRange,
      skipped_missing_start_time: dateFiltered.skippedMissingStartTime,
      written_events: dateFiltered.records.length,
      successful_detail_events: successfulDetailEvents,
      failed_detail_events: failedDetailEvents,
      limited_to: options.limit || null,
      date_window: {
        start: options.start || null,
        end: options.end || null,
      },
      detail_batch_size: options.detailBatchSize,
      detail_concurrency: options.detailConcurrency,
      listing_selector:
        typeof discovery.listing_selector === 'string' ? discovery.listing_selector : null,
      scroll_log: Array.isArray(discovery.scroll_log) ? discovery.scroll_log : [],
      detail_errors: detailErrors,
    }

    writeFileSync(options.out + '.summary.json', JSON.stringify(summary, null, 2))
    console.log('[luma-events-exporter] JSONL: ' + options.out)
    console.log('[luma-events-exporter] Summary: ' + options.out + '.summary.json')

    if (failedDetailEvents > 0) {
      console.warn(
        '[luma-events-exporter] ' +
          String(failedDetailEvents) +
          ' detail pages failed; check summary.detail_errors and per-row warnings.',
      )
    }

    if (dateFiltered.skippedMissingStartTime > 0) {
      console.warn(
        '[luma-events-exporter] ' +
          String(dateFiltered.skippedMissingStartTime) +
          ' event pages lacked a valid structured start time and were skipped by the date window.',
      )
    }

    completed = true
  } finally {
    cleanup()
  }
}

const scriptDir = path.dirname(fileURLToPath(import.meta.url))
const repoRoot = path.resolve(scriptDir, '..')
const browserScript = path.join(repoRoot, 'src', 'playwriter', 'export-luma-events.cjs')

try {
  const parsed = parseCommand(process.argv.slice(2))

  if (parsed.args.includes('--help') || parsed.args.includes('-h')) {
    console.log(usage())
    process.exit(0)
  }

  if (parsed.command === 'doctor') {
    doctor()
  } else {
    runExport(parseArgs(parsed.args, repoRoot), repoRoot, browserScript)
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error))
  process.exit(1)
}
