// Pure geometry for drawing a Campaign map. Node positions are fractions of the map's node box:
// `along` runs from the first stage to the last, and `across` spreads each stage's nodes around
// the centre line, one lane width apart. Link paths and stars use a 1000×1000 box for both
// orientations. Nothing here reads the clock, `Math.random` or a campaign RNG stream.

export const MAP_BOX_SIZE = 1000

const STAR_COUNT = 30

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

// `M` to the first point, then one `C` for each following group of two control points and an end.
function pathData([start, ...curves], orientation) {
  const text = (point) => boxPoint(point, orientation).join(' ')
  let data = `M${text(start)}`
  for (let index = 0; index < curves.length; index += 3) {
    data += ` C${curves.slice(index, index + 3).map(text).join(' ')}`
  }
  return data
}

// Where a link that skips `stage` crosses it. The stage's gaps sit half a lane beside each of its
// nodes, a whole lane apart. The link keeps to the straight line between its ends when that line
// misses the stage's nodes by half a lane or more; otherwise it takes the nearest gap, and on a
// tie the gap toward the edge nearer its ends. Gaps never leave the box.
function passingAcross(from, to, stage, laneCount, maxLanes) {
  const share = (stage - from.stage) / (to.stage - from.stage)
  const straight = from.across + (to.across - from.across) * share
  const firstGap = (maxLanes - laneCount) / 2
  // Lanes past the first gap, rounded so that a line through a node's centre counts as a tie.
  const offset = Math.round((straight * maxLanes - firstGap) * 1e6) / 1e6
  if (offset <= 0 || offset >= laneCount) return straight
  const gap = (from.across + to.across) / 2 <= 0.5
    ? Math.ceil(offset - 0.5)
    : Math.floor(offset + 0.5)
  return (firstGap + gap) / maxLanes
}

// The control points and end of a cubic from `start` to `end`. The control points keep each
// end's `across`, so the curve leaves and meets both points level, and sit `reach` of the way
// across the gap between them.
function curveTo([startAlong, startAcross], [endAlong, endAcross], reach) {
  const span = (endAlong - startAlong) * reach
  return [[startAlong + span, startAcross], [endAlong - span, endAcross], [endAlong, endAcross]]
}

// A link between neighbouring stages is an S-curve between node centres. A link that skips
// stages passes each skipped stage level, at its passing point, with one curve per stage gap.
// Those curves reach across their whole gap, so they turn mid-gap rather than cutting the corner
// past a node they go around. Every point, and so every curve, stays inside the box.
function linkPaths(from, to, { laneCounts, alongOf, maxLanes }) {
  const route = [[from.along, from.across]]
  for (let stage = from.stage + 1; stage < to.stage; stage += 1) {
    const laneCount = laneCounts.get(stage) ?? 0
    route.push([alongOf(stage), passingAcross(from, to, stage, laneCount, maxLanes)])
  }
  route.push([to.along, to.across])
  const reach = route.length > 2 ? 1 : 0.5
  const points = [
    route[0],
    ...route.slice(1).flatMap((point, index) => curveTo(route[index], point, reach)),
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
      linkPaths(byId.get(node.id), byId.get(id), { laneCounts, alongOf, maxLanes })
    ))),
    stars: Array.from({ length: STAR_COUNT }, () => ({
      x: Math.round(random() * MAP_BOX_SIZE),
      y: Math.round(random() * MAP_BOX_SIZE),
      size: 1 + Math.floor(random() * 3),
    })),
  })
}
