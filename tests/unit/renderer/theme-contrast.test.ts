import { readFileSync } from 'node:fs'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

const themeCss = readFileSync('src/renderer/src/styles/theme.css', 'utf8')

function resolveColor(style: CSSStyleDeclaration, property: string): string {
  const value = style.getPropertyValue(property).trim()
  const reference = /^var\((--[\w-]+)\)$/.exec(value)
  return reference ? style.getPropertyValue(reference[1]).trim() : value
}

function luminance(hex: string): number {
  const rgb = /^#([\da-f]{2})([\da-f]{2})([\da-f]{2})$/i.exec(hex)
  if (!rgb) throw new Error(`Expected a six-digit hex color, received ${hex}`)
  return rgb.slice(1).reduce((sum, channel, index) => {
    const value = Number.parseInt(channel, 16) / 255
    const linear = value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4
    return sum + linear * [0.2126, 0.7152, 0.0722][index]
  }, 0)
}

let styleElement: HTMLStyleElement
beforeEach(() => {
  styleElement = document.createElement('style')
  styleElement.textContent = themeCss
  document.head.append(styleElement)
})

afterEach(() => {
  styleElement.remove()
  document.documentElement.classList.remove('dark')
})

describe('primary action contrast', () => {
  it.each(['light', 'dark'])('meets 4.5:1 in %s for both normal and hover backgrounds', (theme) => {
    document.documentElement.classList.toggle('dark', theme === 'dark')
    const style = getComputedStyle(document.documentElement)
    const foreground = luminance(resolveColor(style, '--mt-primary-action-ink'))

    for (const token of ['--mt-primary-action', '--mt-primary-action-hover']) {
      const background = luminance(resolveColor(style, token))
      const contrast =
        (Math.max(foreground, background) + 0.05) / (Math.min(foreground, background) + 0.05)
      expect(contrast, token).toBeGreaterThanOrEqual(4.5)
    }
  })
})
