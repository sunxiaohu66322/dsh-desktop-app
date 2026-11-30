/**
 * Semantic fingerprint for profile inputs.
 *
 * The reload watcher compares inputs to decide whether a change is worth a
 * recomposition. Comparing raw file bytes makes every cosmetic edit — a comment,
 * a blank line, a reordered key — look like a new configuration, and a
 * recomposition disposes every plugin (and every agent inside them). Folding the
 * parsed patch list into a canonical digest keeps the watcher sensitive to real
 * configuration changes and insensitive to formatting.
 */
import { createHash } from 'node:crypto'

/**
 * Deterministic serialization of a parsed configuration value.
 *
 * Object keys are sorted because YAML mappings are unordered; array order is
 * preserved because rows of a patch list are ordered and order is meaningful.
 * @param value Parsed configuration value.
 * @returns A canonical string that is equal for semantically equal inputs.
 */
export function canonicalize(value: unknown): string {
  return JSON.stringify(normalize(value))
}

function normalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(normalize)
  if (value === null || typeof value !== 'object') return value
  // A `Date` or other exotic node still round-trips through its own JSON form.
  if (value instanceof Date) return value.toISOString()
  const record = value as Record<string, unknown>
  const sorted: Record<string, unknown> = {}
  for (const key of Object.keys(record).sort()) sorted[key] = normalize(record[key])
  return sorted
}

/**
 * SHA-256 of a canonical form.
 * @param value Parsed configuration value, or a string already canonicalized.
 * @returns Lowercase hex digest.
 */
export function digest(value: unknown): string {
  const canonical = typeof value === 'string' ? value : canonicalize(value)
  return createHash('sha256').update(canonical).digest('hex')
}
