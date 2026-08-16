import { describe, expect, it } from 'bun:test'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import {
  classifyEventStartForWindow,
  cleanEventUrl,
  defaultOutputPath,
  eventIdFromUrl,
  isInsideDirectory,
  isLumaEventUrl,
  parseDateTime,
  parsePositiveInt,
  playwriterClientEnvironment,
  timestampForFile,
} from '../src/lib.ts'

describe('shared helpers', () => {
  it('normalizes Luma event URLs by removing search params and hashes', () => {
    expect(cleanEventUrl('https://luma.com/n72vxc3u?utm_source=test#details')).toBe(
      'https://luma.com/n72vxc3u',
    )
  })

  it('accepts only one-segment Luma event URLs', () => {
    expect(eventIdFromUrl('https://luma.com/n72vxc3u')).toBe('n72vxc3u')
    expect(eventIdFromUrl('https://luma.com/buenos-aires')).toBe('buenos-aires')
    expect(eventIdFromUrl('https://luma.com/user/icesarani')).toBeNull()
    expect(isLumaEventUrl('https://luma.com/n72vxc3u')).toBe(true)
    expect(isLumaEventUrl('https://luma.com/user/icesarani')).toBe(false)
  })

  it('rejects non-Luma URLs while normalizing', () => {
    expect(() => cleanEventUrl('https://example.com/event')).toThrow()
  })

  it('validates positive integer options', () => {
    expect(parsePositiveInt('--limit', '3')).toBe(3)
    expect(() => parsePositiveInt('--limit', '0')).toThrow()
    expect(() => parsePositiveInt('--limit', 'abc')).toThrow()
  })

  it('validates date-time options', () => {
    expect(parseDateTime('--start', '2026-07-06T00:00:00-03:00')).toBe(
      Date.parse('2026-07-06T00:00:00-03:00'),
    )
    expect(() => parseDateTime('--start', 'not-a-date')).toThrow()
  })

  it('classifies event start times against an inclusive-start exclusive-end window', () => {
    const start = Date.parse('2026-07-06T00:00:00-03:00')
    const end = Date.parse('2026-07-13T00:00:00-03:00')

    expect(
      classifyEventStartForWindow('2026-07-06T00:00:00-03:00', start, end),
    ).toBe('included')
    expect(
      classifyEventStartForWindow('2026-07-12T23:59:00-03:00', start, end),
    ).toBe('included')
    expect(
      classifyEventStartForWindow('2026-07-13T00:00:00-03:00', start, end),
    ).toBe('outside-window')
    expect(classifyEventStartForWindow(null, start, end)).toBe('missing-start')
  })

  it('builds stable output file names from timestamps', () => {
    const date = new Date('2026-07-06T12:34:56.789Z')
    expect(timestampForFile(date)).toBe('2026-07-06T12-34-56-789Z')
    expect(defaultOutputPath('/repo', date)).toBe(
      path.join('/repo', 'exports', 'luma-events-2026-07-06T12-34-56-789Z.jsonl'),
    )
  })

  it('checks whether paths are inside a directory', () => {
    expect(isInsideDirectory('/repo/exports/events.jsonl', '/repo')).toBe(true)
    expect(isInsideDirectory('/repo', '/repo')).toBe(true)
    expect(isInsideDirectory('/other/events.jsonl', '/repo')).toBe(false)
  })

  it('uses the shared local Playwriter relay without taking relay ownership', () => {
    expect(playwriterClientEnvironment({}).PLAYWRITER_HOST).toBe('127.0.0.1')
    expect(
      playwriterClientEnvironment({ PLAYWRITER_HOST: 'relay.internal' }).PLAYWRITER_HOST,
    ).toBe('relay.internal')
  })

  it('keeps the browser exporter on one carried page', () => {
    const script = readFileSync(
      new URL('../src/playwriter/export-luma-events.cjs', import.meta.url),
      'utf8',
    )
    expect(script).not.toContain('context.newPage(')
    expect(script).toContain('NO_PAGE: Playwriter provided no usable carried page')
  })
})
