// Pure geometry for drawing a Campaign map. Node positions are fractions of the map's node box:
// `along` runs from the first stage to the last, and `across` spreads each stage's nodes around
// the centre line, one lane width apart. Link paths and stars use a 1000×1000 box for both
// orientations. Nothing here reads the clock, `Math.random` or a campaign RNG stream.

export const MAP_BOX_SIZE = 1000

const STAR_COUNT = 30
// A link that skips a stage bows up to this many lane widths outward at its middle.
const SKIP_LINK_BOW = 0.6

function deepFreeze(value) {
  if (value !== null && typeof value === 'object') {
    for (const child of Object.values(value)) deepFreeze(child)
    Object.freeze(value)
  }
  return value
}

function roundCoordinate(value) {
  return Math.round(value * 10) / 10
}

function boxPoint([along, across], orientation) {
  const point = orientation === 'landscape'
    ? [along, across]
    : [across, 1 - along]
  return point.map((value) => roundCoordinate(value * MAP_BOX_SIZE))
}

function pathData(points, orientation) {
  const [start, ...curve] = points.map((point) => boxPoint(point, orientation).join(' '))
  return `M${start} C${curve.join(' ')}`
}

// A cubic S-curve between node centres. Its control points keep each end's `across`, so the
// curve leaves and meets every node along the route.
function linkPaths(from, to, maxLanes) {
  const halfSpan = (to.along - from.along) / 2
  let bow = 0
  if (to.stage - from.stage > 1) {
    const towardStart = (from.across + to.across) / 2 <= 0.5
    // A cubic whose control points are both offset by `d` peaks at 0.75d. The offset stops at
    // the box edge, so every control point, and with them the whole curve, stays in the box.
    const clearance = towardStart
      ? Math.min(from.across, to.across)
      : 1 - Math.max(from.across, to.across)
    bow = (towardStart ? -1 : 1) * Math.min(SKIP_LINK_BOW / (0.75 * maxLanes), clearance)
  }
  const points = [
    [from.along, from.across],
    [from.along + halfSpan, from.across + bow],
    [to.along - halfSpan, to.across + bow],
    [to.along, to.across],
  ]
  return {
    from: from.id,
    to: to.id,
    landscape: pathData(points, 'landscape'),
    portrait: pathData(points, 'portrait'),
  }
}

// FNV-1a over the map ID seeds a small decoration-only generator (mulberry32).
function decorationRandom(text) {
  let state = 0x811c9dc5
  for (let index = 0; index < text.length; index += 1) {
    state = Math.imul(state ^ text.charCodeAt(index), 0x01000193) >>> 0
  }
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let value = Math.imul(state ^ (state >>> 15), state | 1)
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61)
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296
  }
}

function assertDrawable(map) {
  const { nodes } = map ?? {}
  if (!Array.isArray(nodes) || nodes.length === 0) {
    throw new TypeError('A Campaign map layout needs at least one node')
  }
  const stages = new Map()
  let previousStage = 1
  for (const node of nodes) {
    if (typeof node?.id !== 'string' || stages.has(node.id)) {
      throw new TypeError('Campaign map nodes need unique IDs')
    }
    if (!Number.isSafeInteger(node.stage) || node.stage < previousStage) {
      throw new TypeError('Campaign map nodes must be listed in stage order')
    }
    previousStage = node.stage
    stages.set(node.id, node.stage)
  }
  for (const node of nodes) {
    if (!Array.isArray(node.next) || node.next.some((id) => !(stages.get(id) > node.stage))) {
      throw new TypeError(`Campaign map node ${node.id} may link only to later stages`)
    }
  }
  return nodes
}

// Lays out a stage-ordered map. Lanes follow map order within each stage, so the layout never
// reorders the authored map.
export function layoutCampaignMap(map) {
  const nodes = assertDrawable(map)
  const firstStage = nodes[0].stage
  const stageCount = nodes.at(-1).stage - firstStage + 1
  const laneCounts = new Map()
  for (const { stage } of nodes) laneCounts.set(stage, (laneCounts.get(stage) ?? 0) + 1)
  const maxLanes = Math.max(...laneCounts.values())
  const alongOf = (stage) => (stageCount === 1 ? 0.5 : (stage - firstStage) / (stageCount - 1))
  const lanesUsed = new Map()
  const placed = nodes.map(({ id, stage }) => {
    const lane = lanesUsed.get(stage) ?? 0
    lanesUsed.set(stage, lane + 1)
    const laneCount = laneCounts.get(stage)
    return {
      id,
      stage,
      lane,
      laneCount,
      along: alongOf(stage),
      across: (lane + 0.5 + (maxLanes - laneCount) / 2) / maxLanes,
    }
  })
  const byId = new Map(placed.map((node) => [node.id, node]))
  const random = decorationRandom(String(map.id ?? ''))
  return deepFreeze({
    mapId: map.id ?? null,
    stageCount,
    maxLanes,
    stages: Array.from({ length: stageCount }, (_, index) => ({
      stage: firstStage + index,
      along: alongOf(firstStage + index),
    })),
    nodes: placed,
    links: nodes.flatMap((node) => node.next.map((id) => (
      linkPaths(byId.get(node.id), byId.get(id), maxLanes)
    ))),
    stars: Array.from({ length: STAR_COUNT }, () => ({
      x: Math.round(random() * MAP_BOX_SIZE),
      y: Math.round(random() * MAP_BOX_SIZE),
      size: 1 + Math.floor(random() * 3),
    })),
  })
}
