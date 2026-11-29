import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'

const root = new URL('../../', import.meta.url)

function rule(css, selector) {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return css.match(new RegExp(`(?:^|\\})\\s*${escaped}\\s*\\{([^}]+)`, 'm'))?.[1] ?? ''
}

function declaration(block, property) {
  return block.match(new RegExp(`^\\s*${property}:\\s*([^;]+);`, 'm'))?.[1] ?? ''
}

// The `#rrggbb` and `rgb(r g b / a%)` colours in a CSS value, as [red, green, blue, alpha].
function colours(value) {
  return [...value.matchAll(/#([\da-f]{6})\b|rgb\((\d+) (\d+) (\d+) \/ (\d+)%\)/gi)]
    .map(([, hex, red, green, blue, alpha]) => (hex
      ? [0, 2, 4].map((index) => parseInt(hex.slice(index, index + 2), 16)).concat(1)
      : [Number(red), Number(green), Number(blue), Number(alpha) / 100]))
}

function over([red, green, blue, alpha], backdrop) {
  return [red, green, blue].map((channel, index) => (
    alpha * channel + (1 - alpha) * backdrop[index]
  ))
}

function contrast(...pair) {
  const [lighter, darker] = pair.map((rgb) => {
    const [red, green, blue] = rgb.map((channel) => {
      const value = channel / 255
      return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4
    })
    return 0.2126 * red + 0.7152 * green + 0.0722 * blue
  }).sort((first, second) => second - first)
  return (lighter + 0.05) / (darker + 0.05)
}

test('MVP controls retain target sizes and visible focus treatment', async () => {
  const css = await readFile(new URL('src/style.css', root), 'utf8')

  assert.match(rule(css, 'button'), /min-height:\s*44px/)
  assert.match(rule(css, '.settings-field select'), /min-height:\s*44px/)
  assert.match(rule(css, '.game-button'), /min-width:\s*44px/)
  assert.match(rule(css, '.game-button'), /min-height:\s*44px/)
  assert.match(rule(css, '.campaign-map__node'), /min-width:\s*44px/)
  assert.match(rule(css, '.campaign-map__node'), /min-height:\s*44px/)
  assert.match(rule(css, 'button:focus-visible'), /outline:\s*3px\s+solid/)
  assert.match(rule(css, 'select:focus-visible'), /outline:\s*3px\s+solid/)
})

test('route map glyphs, locked borders and stage numerals keep their contrast', async () => {
  const css = await readFile(new URL('src/style.css', root), 'utf8')
  const [glow, base] = colours(declaration(rule(css, '.campaign-map__viewport'), 'background'))
  const node = (state) => rule(css, `.campaign-map__node[data-state="${state}"]`)

  for (const state of ['locked', 'bypassed']) {
    const [fill] = colours(declaration(node(state), 'background'))
    const [glyph] = colours(declaration(node(state), 'color'))
    assert.ok(contrast(over(glyph, fill), fill) >= 3, `${state} glyph`)
  }
  // A node's background runs under its border, so the locked border blends over the node's fill.
  const [lockedFill] = colours(declaration(node('locked'), 'background'))
  const [border] = colours(declaration(node('locked'), 'border-color'))
  const [numeral] = colours(declaration(rule(css, '.campaign-map__stage'), 'color'))
  const [band] = colours(declaration(rule(css, '.campaign-map__band'), 'fill'))
  // The map's darkest point and the brightest point of its glow, each with and without a band.
  for (const backdrop of [base, over(glow, base)].flatMap((map) => [map, over(band, map)])) {
    assert.ok(contrast(over(border, lockedFill), backdrop) >= 3, 'locked border')
    assert.ok(contrast(over(numeral, backdrop), backdrop) >= 4.5, 'stage numeral')
  }
})

test('card-art status block stays hidden when the Settings screen hides it', async () => {
  const css = await readFile(new URL('src/style.css', root), 'utf8')

  assert.match(rule(css, '.card-art-status'), /display:\s*grid/)
  assert.match(rule(css, '.card-art-status[hidden]'), /display:\s*none/)
  for (const selector of ['.card-art-status__progress', '.menu-button']) {
    assert.doesNotMatch(rule(css, selector), /display:/)
  }
})

test('document language and viewport support the declared accessible layout baseline', async () => {
  const html = await readFile(new URL('index.html', root), 'utf8')

  assert.match(html, /<html\s+lang="en">/)
  assert.match(html, /name="viewport"[^>]+viewport-fit=cover/)
})

test('phone footer keeps readable rows within its battlefield reserve', async () => {
  const css = await readFile(new URL('src/style.css', root), 'utf8')
  const portrait = '.screen--game[data-layout-mode="phone-portrait"]'
  const grid = rule(css, `${portrait} .game-hud`)
  const heights = [...grid.matchAll(/"(?:opponent|player|piles|status)"\s+(\d+)px/g)]
    .map((match) => Number(match[1]))
  assert.deepEqual(heights, [42, 42, 28, 36])
  assert.equal(heights.reduce((sum, height) => sum + height, 0), 148)
  assert.match(grid, /calc\(var\(--hud-footer-reserve,\s*210px\)\s*-\s*148px\)/)
  const labels = rule(css, `${portrait}\n  :is(.zone-panel, .hud-metrics--piles) .hud-metric dt`)
  assert.match(labels, /font-size:\s*0\.75rem/)
  assert.match(labels, /white-space:\s*nowrap/)
  assert.match(css, /phone-portrait"\]\s+\.game-status,[^{]+\{\s*font-size:\s*0\.75rem/)
  const warning = rule(css,
    `${portrait}\n  .game-hud:has(.game-save-warning:not([hidden])) .game-feedback`)
  assert.match(warning, /grid-row:\s*piles-start\s*\/\s*status-end/)
})
