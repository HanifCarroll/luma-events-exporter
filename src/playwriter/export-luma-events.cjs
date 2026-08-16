const fs = require('fs')

const DEFAULT_URL = 'https://luma.com/buenos-aires'
const LUMA_ORIGIN = 'https://luma.com'

// Verified on the Buenos Aires city page. This selector is only used to discover
// explicit Luma event links; event fields come from each event page's JSON-LD.
const LISTING_EVENT_LINK_SELECTOR = 'a.event-link.content-link[href^="/"]'
const EVENT_JSON_LD_SELECTOR = 'script[type="application/ld+json"]'
const PAGE_STATE_KEY = '__luma_export_page__'
const MAX_NAVIGATION_ATTEMPTS = 3

function isTransientBrowserError(error) {
  const message = error instanceof Error ? error.message : String(error)
  return /fetch failed|context was destroyed|execution context|err_aborted|closed|target page, context or browser has been closed|net::/i.test(message)
}

function executorPage() {
  // Playwriter supplies the currently attached tab as the `page` global.
  // `typeof` keeps local syntax checks safe outside the Playwriter executor.
  if (typeof page === 'undefined' || !page || page.isClosed()) return null
  return page
}

async function trackedPage(fallback = null) {
  const current = globalThis.state?.[PAGE_STATE_KEY]
  if (current && !current.isClosed()) return current

  const pages = await context.pages()
  const existing = pages.find((candidate) => !candidate.isClosed())
  if (existing) {
    globalThis.state[PAGE_STATE_KEY] = existing
    return existing
  }

  if (fallback && !fallback.isClosed()) {
    globalThis.state[PAGE_STATE_KEY] = fallback
    return fallback
  }

  throw new Error('NO_PAGE: Playwriter provided no usable carried page')
}

async function navigate(page, url, config) {
  let lastError
  for (let attempt = 1; attempt <= MAX_NAVIGATION_ATTEMPTS; attempt += 1) {
    try {
      await page.goto(url, {
        // commit returns as soon as the document is available and avoids
        // spending the relay's transport budget on every page's subresources.
        waitUntil: 'commit',
        timeout: config.navigationTimeoutMs,
      })
      try {
        await page.waitForLoadState('domcontentloaded', {
          timeout: Math.min(config.navigationTimeoutMs, 15000),
        })
      } catch (error) {
        if (!isTransientBrowserError(error)) throw error
      }
      return page
    } catch (error) {
      lastError = error
      if (!isTransientBrowserError(error) || attempt === MAX_NAVIGATION_ATTEMPTS) throw error
      globalThis.state[PAGE_STATE_KEY] = null
      page = await trackedPage(executorPage())
      await page.waitForTimeout(1000 * attempt)
    }
  }
  throw lastError || new Error('Navigation failed')
}

function readConfig() {
  if (globalThis.LUMA_EXPORT_CONFIG) {
    return globalThis.LUMA_EXPORT_CONFIG
  }

  const raw = process.env.LUMA_EXPORT_CONFIG_JSON
  if (!raw) {
    throw new Error('LUMA_EXPORT_CONFIG_JSON is required')
  }

  return JSON.parse(raw)
}

function isRecord(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function normalizeMultiline(value) {
  return String(value || '')
    .replace(/\r\n/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

function cleanEventUrl(rawUrl) {
  const url = new URL(rawUrl, LUMA_ORIGIN)
  if (url.origin !== LUMA_ORIGIN) {
    throw new Error('Expected a luma.com event URL, received: ' + rawUrl)
  }

  url.search = ''
  url.hash = ''
  return url.href
}

function eventIdFromUrl(rawUrl) {
  const url = new URL(rawUrl, LUMA_ORIGIN)
  if (url.origin !== LUMA_ORIGIN) return null

  const segments = url.pathname.split('/').filter(Boolean)
  return segments.length === 1 ? segments[0] : null
}

function isLumaEventUrl(rawUrl) {
  try {
    return eventIdFromUrl(rawUrl) !== null
  } catch {
    return false
  }
}

function firstString(value) {
  if (typeof value === 'string' && value.trim().length > 0) return value
  if (!Array.isArray(value)) return null
  return value.find((item) => typeof item === 'string' && item.trim().length > 0) || null
}

function structuredVenue(location) {
  if (!isRecord(location)) return null

  const address = location.address
  const addressRecord = isRecord(address) ? address : null
  const parts = addressRecord
    ? [
        addressRecord.streetAddress,
        addressRecord.addressLocality,
        addressRecord.addressRegion,
        addressRecord.postalCode,
        addressRecord.addressCountry,
      ].filter((part) => typeof part === 'string' && part.trim().length > 0)
    : []
  const geo = isRecord(location.geo) ? location.geo : null

  return {
    name: typeof location.name === 'string' ? location.name : null,
    address:
      typeof address === 'string'
        ? address
        : parts.length > 0
          ? parts.join(', ')
          : null,
    raw_address: address || null,
    latitude:
      typeof location.latitude === 'number'
        ? location.latitude
        : typeof geo?.latitude === 'number'
          ? geo.latitude
          : null,
    longitude:
      typeof location.longitude === 'number'
        ? location.longitude
        : typeof geo?.longitude === 'number'
          ? geo.longitude
          : null,
  }
}

async function collectEventUrls(page) {
  const urls = await page.evaluate((selector) => {
    return Array.from(document.querySelectorAll(selector))
      .map((anchor) => anchor.getAttribute('href'))
      .filter((href) => typeof href === 'string' && href.length > 0)
      .map((href) => new URL(href, window.location.origin).href)
  }, LISTING_EVENT_LINK_SELECTOR)

  return Array.from(
    new Set(urls.map(cleanEventUrl).filter(isLumaEventUrl)),
  )
}

async function getResultMetrics(page) {
  const eventUrls = await collectEventUrls(page)
  const pageMetrics = await page.evaluate(() => ({
    height: document.documentElement.scrollHeight,
    y: window.scrollY,
  }))

  return {
    eventLinkCount: eventUrls.length,
    height: pageMetrics.height,
    y: pageMetrics.y,
  }
}

async function discoverEventUrls(page, config) {
  await page.setViewportSize({
    width: config.viewportWidth,
    height: config.viewportHeight,
  })
  page = await navigate(page, config.url, config)
  await page.waitForTimeout(config.initialWaitMs)

  let stableRounds = 0
  let previousSignature = ''
  const scrollLog = []

  for (let iteration = 0; iteration < config.maxScrolls; iteration += 1) {
    const metrics = await getResultMetrics(page)
    const signature = [metrics.eventLinkCount, metrics.height].join(':')
    scrollLog.push({ iteration, ...metrics })

    if (signature === previousSignature) {
      stableRounds += 1
    } else {
      stableRounds = 0
      previousSignature = signature
    }

    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight))
    await page.waitForTimeout(config.scrollWaitMs)

    if (stableRounds >= config.stableRounds) break
  }

  return {
    urls: await collectEventUrls(page),
    scrollLog,
  }
}

async function extractStructuredEvent(page) {
  return await page.evaluate((selector) => {
    const warnings = []
    const eventRecords = []
    let invalidJsonLdScripts = 0

    for (const node of Array.from(document.querySelectorAll(selector))) {
      let parsed
      try {
        parsed = JSON.parse(node.textContent || 'null')
      } catch {
        invalidJsonLdScripts += 1
        continue
      }

      if (parsed && !Array.isArray(parsed) && parsed['@type'] === 'Event') {
        eventRecords.push(parsed)
      }
    }

    if (invalidJsonLdScripts > 0) {
      warnings.push('invalid-json-ld-script')
    }

    if (eventRecords.length === 0) {
      return {
        event: null,
        warnings,
        error: 'No Event JSON-LD record found on this Luma event page.',
      }
    }

    if (eventRecords.length > 1) {
      return {
        event: null,
        warnings,
        error: 'Multiple Event JSON-LD records found; the event data contract is ambiguous.',
      }
    }

    return {
      event: eventRecords[0],
      warnings,
      error: null,
    }
  }, EVENT_JSON_LD_SELECTOR)
}

function canonicalUrl(event, warnings) {
  if (typeof event.url !== 'string' || event.url.trim().length === 0) {
    warnings.push('structured-canonical-url-missing')
    return null
  }

  try {
    return cleanEventUrl(event.url)
  } catch {
    warnings.push('structured-canonical-url-invalid')
    return null
  }
}

function recordFromStructuredEvent(event, url, sourceUrl, exportedAt, warnings) {
  const venue = structuredVenue(event.location)
  const title = typeof event.name === 'string' && event.name.trim().length > 0 ? event.name : null
  const description =
    typeof event.description === 'string' && event.description.trim().length > 0
      ? normalizeMultiline(event.description)
      : null
  const startsAt =
    typeof event.startDate === 'string' && event.startDate.trim().length > 0
      ? event.startDate
      : null

  if (!title) warnings.push('structured-title-missing')
  if (!startsAt) warnings.push('structured-start-time-missing')
  if (!description) warnings.push('structured-description-missing')

  return {
    exported_at: exportedAt,
    source_platform: 'luma',
    source_url: sourceUrl,
    event_id: eventIdFromUrl(url),
    title,
    url,
    canonical_url: canonicalUrl(event, warnings),
    starts_at: startsAt,
    ends_at:
      typeof event.endDate === 'string' && event.endDate.trim().length > 0
        ? event.endDate
        : null,
    timezone: null,
    event_status:
      typeof event.eventStatus === 'string' && event.eventStatus.trim().length > 0
        ? event.eventStatus
        : null,
    attendance_mode:
      typeof event.eventAttendanceMode === 'string' &&
      event.eventAttendanceMode.trim().length > 0
        ? event.eventAttendanceMode
        : null,
    description,
    organizer: event.organizer || null,
    venue,
    offers: event.offers || null,
    image_url: firstString(event.image),
    warnings,
  }
}

async function exportOneEvent(url, index, total, config, exportedAt) {
  try {
    let detailPage = await trackedPage(executorPage())
    detailPage = await navigate(detailPage, url, config)
    await detailPage.waitForTimeout(config.detailWaitMs)

    const extracted = await extractStructuredEvent(detailPage)
    const warnings = [...extracted.warnings]
    if (!extracted.event) {
      const error = extracted.error || 'Luma Event JSON-LD extraction failed.'
      return {
        ok: false,
        url,
        error,
        line: JSON.stringify({
          exported_at: exportedAt,
          source_platform: 'luma',
          source_url: config.url,
          event_id: eventIdFromUrl(url),
          title: null,
          url,
          canonical_url: null,
          starts_at: null,
          ends_at: null,
          timezone: null,
          event_status: null,
          attendance_mode: null,
          description: null,
          organizer: null,
          venue: null,
          offers: null,
          image_url: null,
          warnings: [...warnings, 'event-structured-data-not-extracted'],
          error,
        }),
      }
    }

    console.log(
      '[luma-events-exporter] ' + String(index + 1) + '/' + String(total) + ' ' + url,
    )
    return {
      ok: true,
      url,
      line: JSON.stringify(
        recordFromStructuredEvent(extracted.event, url, config.url, exportedAt, warnings),
      ),
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    return {
      ok: false,
      url,
      error: message,
      line: JSON.stringify({
        exported_at: exportedAt,
        source_platform: 'luma',
        source_url: config.url,
        event_id: eventIdFromUrl(url),
        title: null,
        url,
        canonical_url: null,
        starts_at: null,
        ends_at: null,
        timezone: null,
        event_status: null,
        attendance_mode: null,
        description: null,
        organizer: null,
        venue: null,
        offers: null,
        image_url: null,
        warnings: ['event-detail-page-failed'],
        error: message,
      }),
    }
  }
}

function reusableCheckpoint(row) {
  const warnings = Array.isArray(row.warnings) ? row.warnings : []
  return !row.error &&
    !warnings.includes('event-detail-page-failed') &&
    !warnings.includes('event-structured-data-not-extracted')
}

async function exportEventDetails(urls, config, exportedAt) {
  const byUrl = new Map()
  try {
    if (fs.existsSync(config.out)) {
      for (const line of fs.readFileSync(config.out, 'utf8').split('\n')) {
        if (!line.trim()) continue
        try {
          const row = JSON.parse(line)
          if (row && typeof row.url === 'string' && reusableCheckpoint(row)) {
            byUrl.set(row.url, { line, ok: true, error: null })
          }
        } catch {
          // Ignore a torn final line; completed rows remain usable checkpoints.
        }
      }
    }
  } catch {
    // A missing or unreadable checkpoint is equivalent to an empty batch.
  }
  const errors = []
  const reusableLines = urls
    .map((url) => byUrl.get(url)?.line)
    .filter(Boolean)
  // Normalize once so retries keep only one successful row per requested URL;
  // failed or torn prior rows are retried below.
  fs.writeFileSync(
    config.out,
    reusableLines.join('\n') + (reusableLines.length ? '\n' : ''),
  )

  for (let index = 0; index < urls.length; index += 1) {
    if (byUrl.has(urls[index])) continue
    const result = await exportOneEvent(urls[index], index, urls.length, config, exportedAt)
    byUrl.set(result.url, result)
    fs.appendFileSync(config.out, result.line + '\n')
    if (!result.ok) errors.push({ url: result.url, error: result.error })
  }

  const finalResults = urls.map((url) => byUrl.get(url)).filter(Boolean)
  fs.writeFileSync(
    config.out,
    finalResults.map((result) => result.line).join('\n') + (finalResults.length ? '\n' : ''),
  )
  return {
    exported: finalResults.filter((result) => result.ok).length,
    errors,
  }
}

const config = {
  url: DEFAULT_URL,
  out: '',
  mode: 'export',
  maxScrolls: 30,
  stableRounds: 3,
  initialWaitMs: 4000,
  scrollWaitMs: 1500,
  detailWaitMs: 1500,
  navigationTimeoutMs: 60000,
  viewportWidth: 1440,
  viewportHeight: 1000,
  detailConcurrency: 1,
  urls: null,
  batchIndex: null,
  batchTotal: null,
  ...readConfig(),
}

if (!config.out) throw new Error('Output path is required')

const exportedAt = new Date().toISOString()

async function runDiscovery(config) {
  const listPage = await trackedPage(executorPage())
  const discovery = await discoverEventUrls(listPage, config)
  const payload = {
      out: config.out,
      source_url: config.url,
      exported_at: exportedAt,
      discovered_events: discovery.urls.length,
      urls: discovery.urls,
      listing_selector: LISTING_EVENT_LINK_SELECTOR,
      scroll_log: discovery.scrollLog,
    }

  fs.writeFileSync(config.out, JSON.stringify(payload, null, 2))
  console.log('[luma-events-exporter] wrote ' + config.out)
  return payload
}

async function runDetails(config) {
  const urls = Array.isArray(config.urls)
    ? config.urls.map(cleanEventUrl).filter(isLumaEventUrl)
    : []
  const result = await exportEventDetails(urls, config, exportedAt)
  const summary = {
    out: config.out,
    source_url: config.url,
    written_events: urls.length,
    exported_events: result.exported,
    successful_detail_events: result.exported,
    failed_detail_events: result.errors.length,
    batch_index: config.batchIndex,
    batch_total: config.batchTotal,
    detail_errors: result.errors,
  }

  fs.writeFileSync(config.out + '.summary.json', JSON.stringify(summary, null, 2))
  console.log('[luma-events-exporter] wrote ' + config.out)
  console.log('[luma-events-exporter] wrote ' + config.out + '.summary.json')
  return summary
}

if (config.mode === 'discover') {
  await runDiscovery(config)
} else if (config.mode === 'details') {
  await runDetails(config)
} else {
  throw new Error('Unsupported mode: ' + config.mode)
}
