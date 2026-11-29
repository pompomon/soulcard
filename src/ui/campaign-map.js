import { MAP_BOX_SIZE } from './campaign-map-layout.js'

// Draws the Campaign route map in the Campaign overlay: an aria-hidden SVG chart of stage bands,
// stars and links under one native button per node. The DOM is built once per map and patched in
// place, so focus and scroll survive renders. CSS places every node from its layout fractions and
// picks the orientation. Inspecting a node is UI state only; one tap on an open node travels.

const SVG_NS = 'http://www.w3.org/2000/svg'
const ORIENTATIONS = Object.freeze(['landscape', 'portrait'])

// Original 24×24 stroke glyphs, one per kind of stop and fight tier.
const NODE_GLYPHS = Object.freeze({
  fight: 'M4 4L19 19M20 4L5 19M13 17L17 13M7 13L11 17',
  elite: 'M12 3L19 6V11C19 16 15.5 19.5 12 21C8.5 19.5 5 16 5 11V6ZM9 9L12 12L15 9M9 13L12 16L15 13',
  boss: 'M4 17V7L8.5 11L12 4L15.5 11L20 7V17ZM4 20.5H20',
  shop: 'M9 3.5H15L13.5 7C17.5 8.5 20 12 20 15.5C20 19 16.5 21 12 21C7.5 21 4 19 4 15.5C4 12 6.5 8.5 10.5 7ZM10.5 7H13.5',
  event: 'M8.5 9C8.5 6.5 10 5 12 5C14 5 15.5 6.5 15.5 8.5C15.5 11 12 11.5 12 14.5M12 18.5V18.6',
  rest: 'M15.5 4A8.5 8.5 0 1 0 20 16.5A7 7 0 0 1 15.5 4Z',
})
const CHECK_PATH = 'M7 12.5L10.5 16L17 8.5'
const CROSS_PATH = 'M8 8L16 16M16 8L8 16'
const ROMAN_NUMERALS = Object.freeze([
  [1000, 'M'], [900, 'CM'], [500, 'D'], [400, 'CD'], [100, 'C'], [90, 'XC'],
  [50, 'L'], [40, 'XL'], [10, 'X'], [9, 'IX'], [5, 'V'], [4, 'IV'], [1, 'I'],
])

// Roman numerals end at 3999; any later stage a valid map may number shows its digits.
function stageNumeral(stage) {
  if (stage > 3999) return String(stage)
  let rest = stage
  let text = ''
  for (const [amount, numeral] of ROMAN_NUMERALS) {
    for (; rest >= amount; rest -= amount) text += numeral
  }
  return text
}

function glyphKey({ kind, tier }) {
  if (kind === 'fight') return tier === 'normal' ? 'fight' : tier
  return kind
}

function roundCoordinate(value) {
  return Math.round(value * 10) / 10
}

function htmlElement(tagName, className) {
  const element = document.createElement(tagName)
  element.className = className
  return element
}

function svgElement(tagName, attributes) {
  const element = document.createElementNS(SVG_NS, tagName)
  for (const [name, value] of Object.entries(attributes)) element.setAttribute(name, String(value))
  return element
}

function decorativeSvg(className) {
  return svgElement('svg', { class: className, viewBox: '0 0 24 24', 'aria-hidden': 'true' })
}

function setStyleProperty(element, name, value) {
  element.style?.setProperty?.(name, String(value))
}

function setOptionalAttribute(element, name, value) {
  if (value === null) element.removeAttribute(name)
  else element.setAttribute(name, value)
}

function clearChildren(element) {
  if (typeof element.replaceChildren === 'function') {
    element.replaceChildren()
  } else if (Array.isArray(element.children)) {
    element.children.length = 0
  }
}

// Every other stage gets a faint band, drawn past the node box so it fills the margins.
function stageBands(layout, orientation) {
  const half = layout.stageCount === 1 ? 0.5 : 0.5 / (layout.stageCount - 1)
  const size = roundCoordinate(2 * half * MAP_BOX_SIZE)
  return layout.stages.filter((_, index) => index % 2 === 0).map(({ along }) => {
    const start = roundCoordinate((along - half) * MAP_BOX_SIZE)
    const box = orientation === 'landscape'
      ? { x: start, y: -MAP_BOX_SIZE, width: size, height: 3 * MAP_BOX_SIZE }
      : { x: -MAP_BOX_SIZE, y: MAP_BOX_SIZE - start - size, width: 3 * MAP_BOX_SIZE, height: size }
    return svgElement('rect', { class: 'campaign-map__band', ...box })
  })
}

function linkKey({ from, to }) {
  return `${from}>${to}`
}

// A built map bakes in its layout and each stop's ID, kind, tier and name, so it builds again
// when any of them changes, even under the same map ID. Everything else patches in place.
function buildKey({ mapId, layout, nodes }) {
  return JSON.stringify([mapId, layout, nodes.map(({ nodeId, kind, tier, name }) => [
    nodeId,
    kind,
    tier,
    name,
  ])])
}

function bounds(boxes) {
  const left = Math.min(...boxes.map((box) => box.left))
  const right = Math.max(...boxes.map((box) => box.right))
  const top = Math.min(...boxes.map((box) => box.top))
  const bottom = Math.max(...boxes.map((box) => box.bottom))
  return { left, top, right, bottom, width: right - left, height: bottom - top }
}

export function createCampaignMap({ onChooseRoute } = {}) {
  if (typeof onChooseRoute !== 'function') {
    throw new TypeError('onChooseRoute must be a function')
  }

  const element = htmlElement('div', 'campaign-map')
  element.dataset.campaignMap = ''
  element.hidden = true

  let built = null
  let latestView = null
  let enabled = false
  let boundaryKey = null
  let inspectedNodeId = null
  let centrePending = false
  let stopsKey = null
  let observer = null

  function buildChart(layout, links) {
    const chart = svgElement('svg', {
      class: 'campaign-map__chart',
      viewBox: `0 0 ${MAP_BOX_SIZE} ${MAP_BOX_SIZE}`,
      preserveAspectRatio: 'none',
      'aria-hidden': 'true',
    })
    for (const orientation of ORIENTATIONS) {
      const bands = svgElement('g', { class: `campaign-map__bands campaign-map__${orientation}` })
      bands.append(...stageBands(layout, orientation))
      chart.append(bands)
    }
    const stars = svgElement('g', { class: 'campaign-map__stars' })
    for (const { x, y, size } of layout.stars) {
      stars.append(svgElement('path', {
        class: 'campaign-map__star',
        d: `M${x} ${y}h0`,
        'stroke-width': size,
      }))
    }
    chart.append(stars)
    for (const orientation of ORIENTATIONS) {
      const group = svgElement('g', { class: `campaign-map__links campaign-map__${orientation}` })
      for (const link of layout.links) {
        const path = svgElement('path', { class: 'campaign-map__link', d: link[orientation] })
        links.get(linkKey(link)).push(path)
        group.append(path)
      }
      chart.append(group)
    }
    return chart
  }

  function buildNode(node, { along, across }) {
    const item = htmlElement('li', 'campaign-map__item')
    setStyleProperty(item, '--along', along)
    setStyleProperty(item, '--across', across)
    const button = htmlElement('button', 'campaign-map__node')
    button.type = 'button'
    button.dataset.routeNode = node.nodeId
    button.dataset.kind = node.kind
    if (node.tier !== null) button.dataset.tier = node.tier
    const detail = htmlElement('p', 'campaign-map__detail')
    detail.id = `campaign-route-${node.nodeId}-detail`
    detail.hidden = true
    button.setAttribute('aria-describedby', detail.id)

    const glyph = decorativeSvg('campaign-map__glyph')
    glyph.append(svgElement('path', { d: NODE_GLYPHS[glyphKey(node)] ?? NODE_GLYPHS.event }))
    const badge = decorativeSvg('campaign-map__badge')
    badge.append(
      svgElement('circle', { class: 'campaign-map__badge-disc', cx: 12, cy: 12, r: 11 }),
      svgElement('path', { class: 'campaign-map__check', d: CHECK_PATH }),
      svgElement('path', { class: 'campaign-map__cross', d: CROSS_PATH }),
    )
    const name = htmlElement('span', 'campaign-map__name')
    name.setAttribute('aria-hidden', 'true')
    name.textContent = node.name
    const here = htmlElement('span', 'campaign-map__here')
    here.setAttribute('aria-hidden', 'true')
    here.textContent = 'You are here'
    button.append(glyph, badge, name, here)
    button.addEventListener('click', () => chooseNode(node.nodeId))
    item.append(button, detail)
    return { item, button, detail, overhangs: [name, here, badge] }
  }

  function build(view, key) {
    const { layout } = view
    const viewport = htmlElement('div', 'campaign-map__viewport')
    const plane = htmlElement('div', 'campaign-map__plane')
    setStyleProperty(plane, '--map-stages', layout.stageCount)
    setStyleProperty(plane, '--map-lanes', layout.maxLanes)

    const links = new Map(layout.links.map((link) => [linkKey(link), []]))
    const chart = buildChart(layout, links)

    const numerals = htmlElement('div', 'campaign-map__stages')
    numerals.setAttribute('aria-hidden', 'true')
    for (const { stage, along } of layout.stages) {
      const numeral = htmlElement('span', 'campaign-map__stage')
      numeral.textContent = stageNumeral(stage)
      setStyleProperty(numeral, '--along', along)
      numerals.append(numeral)
    }

    const list = htmlElement('ol', 'campaign-map__nodes')
    list.setAttribute('aria-label', 'Route stops')
    const positions = new Map(layout.nodes.map((node) => [node.id, node]))
    const nodes = new Map()
    for (const node of view.nodes) {
      const parts = buildNode(node, positions.get(node.nodeId))
      nodes.set(node.nodeId, parts)
      list.append(parts.item)
    }

    plane.append(chart, numerals, list)
    viewport.append(plane)
    const stops = htmlElement('div', 'campaign-map__stops')
    stops.dataset.campaignRouteStops = ''
    clearChildren(element)
    element.append(viewport, stops)
    built = { key, viewport, nodes, links, stops }
    inspectedNodeId = null
    stopsKey = null
    observe(viewport)
  }

  function inspectedNode() {
    return latestView.nodes.find(({ nodeId, available }) => (
      nodeId === inspectedNodeId && !available
    )) ?? null
  }

  function renderStops() {
    const inspected = inspectedNode()
    const entries = [
      ...(inspected === null ? [] : [inspected]),
      ...latestView.nodes.filter(({ available }) => available),
    ]
    const summary = latestView.summary.join(' · ')
    const key = JSON.stringify([summary, entries.map(({ nodeId, title, detail }) => [
      nodeId,
      title,
      detail,
    ])])
    if (key === stopsKey) return
    stopsKey = key
    const { stops } = built
    clearChildren(stops)
    const line = htmlElement('p', 'campaign-map__summary')
    line.textContent = summary
    stops.append(line)
    for (const node of entries) {
      const entry = htmlElement('section', 'campaign-map__entry')
      entry.dataset.routeEntry = node.nodeId
      entry.dataset.state = node.state
      const title = htmlElement('h3', 'campaign-map__entry-title')
      title.textContent = node.title
      const detail = htmlElement('p', 'campaign-map__entry-detail')
      detail.textContent = node.detail
      entry.append(title, detail)
      stops.append(entry)
    }
    // Changed entries start at the top, where an inspected stop appears.
    stops.scrollTop = 0
  }

  function patch() {
    const inspected = inspectedNode()
    for (const node of latestView.nodes) {
      const { button, detail } = built.nodes.get(node.nodeId)
      button.dataset.state = node.state
      button.setAttribute('aria-label', node.label)
      setOptionalAttribute(button, 'aria-current', node.current ? 'location' : null)
      setOptionalAttribute(button, 'aria-pressed', node.available
        ? null
        : String(node.nodeId === inspected?.nodeId))
      detail.textContent = node.detail
      button.disabled = node.available && !enabled
    }
    for (const link of latestView.links) {
      for (const path of built.links.get(linkKey(link)) ?? []) {
        path.setAttribute('data-state', link.state)
      }
    }
    renderStops()
  }

  // Scrolls the map viewport, never the page, to the open stops, and to the current node too
  // when both fit. A stop's box takes in the name, badge and "You are here" token that overhang
  // its node while they show. Fake documents have no layout, so centring waits for a real one.
  function centreView() {
    const { viewport, nodes } = built
    const width = viewport.clientWidth
    const height = viewport.clientHeight
    if (typeof viewport.getBoundingClientRect !== 'function' || !(width > 0 && height > 0)) return
    const boxOf = ({ nodeId }) => {
      const { item, overhangs } = nodes.get(nodeId)
      const shown = overhangs.map((part) => part.getBoundingClientRect())
        .filter((box) => box.width > 0 && box.height > 0)
      return bounds([item.getBoundingClientRect(), ...shown])
    }
    const open = latestView.nodes.filter(({ available }) => available)
    let target = bounds((open.length > 0 ? open : latestView.nodes.slice(0, 1)).map(boxOf))
    const current = latestView.nodes.find((node) => node.current && !node.available)
    if (current !== undefined) {
      const both = bounds([...open, current].map(boxOf))
      if (both.width <= width && both.height <= height) target = both
    }
    const frame = viewport.getBoundingClientRect()
    viewport.scrollLeft += target.left + target.width / 2
      - (frame.left + viewport.clientLeft + width / 2)
    viewport.scrollTop += target.top + target.height / 2
      - (frame.top + viewport.clientTop + height / 2)
    centrePending = false
  }

  // A viewport that gains a size, for example once its screen mounts, or flips orientation
  // centres again. Other resizes keep the player's scroll position.
  function observe(viewport) {
    observer?.disconnect()
    observer = null
    if (typeof ResizeObserver !== 'function') return
    let sized = false
    let portrait = null
    observer = new ResizeObserver(([entry]) => {
      const nowSized = entry.contentRect.width > 0 && entry.contentRect.height > 0
      const nowPortrait = globalThis.matchMedia?.('(orientation: portrait)').matches ?? null
      if ((nowSized && !sized) || nowPortrait !== portrait) centrePending = true
      sized = nowSized
      portrait = nowPortrait
      if (nowSized && centrePending && !element.hidden && latestView !== null) centreView()
    })
    observer.observe(viewport)
  }

  function chooseNode(nodeId) {
    const node = latestView?.nodes.find((candidate) => candidate.nodeId === nodeId)
    if (node === undefined || element.hidden) return
    if (node.available) {
      if (enabled) onChooseRoute(nodeId)
      return
    }
    inspectedNodeId = inspectedNodeId === nodeId ? null : nodeId
    patch()
  }

  return {
    element,
    update(view, { enabled: nextEnabled = false } = {}) {
      if (element.hidden) centrePending = true
      element.hidden = false
      enabled = nextEnabled
      const key = buildKey(view)
      if (built?.key !== key) {
        build(view, key)
        centrePending = true
      }
      if (view.boundaryKey !== boundaryKey) {
        boundaryKey = view.boundaryKey
        inspectedNodeId = null
        centrePending = true
      }
      latestView = view
      patch()
      if (centrePending) centreView()
    },
    hide() {
      element.hidden = true
      enabled = false
    },
    teardown() {
      observer?.disconnect()
      observer = null
    },
  }
}
