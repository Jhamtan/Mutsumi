#!/usr/bin/env node
/**
 * Extracts the CHANGELOG.md section for a release tag so the publish job can use
 * it as the GitHub Release body.
 *
 * Usage: node scripts/extract-changelog.mjs <tag> [outputPath] [changelogPath]
 *
 * The tag may be written as v1.0.0 or 1.0.0; both resolve to the "## [1.0.0]"
 * section. The section runs until the next level-two heading, so the trailing
 * link reference definitions at the bottom of the file are never included.
 *
 * changelogPath defaults to CHANGELOG.md in the working directory. CI passes a
 * copy taken from the tag itself, because the checked-out tooling comes from the
 * default branch while the notes must describe what that tag actually shipped.
 */
import { readFileSync, writeFileSync } from 'node:fs'

const REPOSITORY = process.env.GITHUB_REPOSITORY ?? 'Jhamtan/Mutsumi'
const DEFAULT_CHANGELOG_PATH = 'CHANGELOG.md'

const tag = process.argv[2]
const outputPath = process.argv[3] ?? 'release-notes.md'
const changelogPath = process.argv[4] ?? DEFAULT_CHANGELOG_PATH

if (!tag) {
  console.error('Usage: node scripts/extract-changelog.mjs <tag> [outputPath]')
  process.exit(2)
}

const version = tag.replace(/^v/, '')
const escaped = version.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
// Matches "## [1.0.0]" and "## 1.0.0", with or without a trailing date.
const headingPattern = new RegExp(`^##\\s+\\[?${escaped}\\]?(?:\\s|$)`)

const lines = readFileSync(changelogPath, 'utf8').split(/\r?\n/)
const start = lines.findIndex((line) => headingPattern.test(line))

if (start === -1) {
  console.error(
    `No "${version}" section found in ${changelogPath}. ` +
      `Add a "## [${version}] - YYYY-MM-DD" heading before releasing.`
  )
  process.exit(1)
}

let end = lines.length
for (let index = start + 1; index < lines.length; index += 1) {
  // Stop at the next version heading or at the trailing link definitions.
  if (/^##\s/.test(lines[index]) || /^\[[^\]]+\]:\s/.test(lines[index])) {
    end = index
    break
  }
}

const body = lines
  .slice(start + 1, end)
  .join('\n')
  .replace(/^\s+|\s+$/g, '')

if (!body) {
  console.error(`The "${version}" section in ${changelogPath} is empty.`)
  process.exit(1)
}

const notes = `${body}\n\n**Full Changelog**: https://github.com/${REPOSITORY}/commits/${tag}\n`
writeFileSync(outputPath, notes, 'utf8')

const headings = body.split('\n').filter((line) => line.startsWith('### ')).length
console.log(`Wrote ${outputPath} from ${changelogPath} (${version}, ${headings} groups).`)
