// Pure geometry for drawing a Campaign map. Node positions are fractions of the map's node box:
// `along` runs from the first stage to the last in even steps, one per stage that holds nodes,
// and `across` spreads each stage's nodes around the centre line, one lane width apart. Link
// paths and stars use a 1000×1000 box for both orientations. Nothing here reads the clock,
// `Math.random` or a campaign RNG stream.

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

// Where a link that skips a stage crosses it, `share` of the way from its start. The stage's gaps
// sit half a lane beside each of its nodes, a whole lane apart. The link keeps to the straight
// line between its ends when that line misses the stage's nodes by half a lane or more;
// otherwise it takes the nearest gap, and on a tie the gap toward the edge nearer its ends. Gaps
// never leave the box.
function passingAcross(from, to, share, laneCount, maxLanes) {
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
// end's `across`, so the curve leaves and meets both points level, and sit at the other end's
// `along`, so the curve turns mid-gap.
function curveTo([startAlong, startAcross], [endAlong, endAcross]) {
  return [[endAlong, startAcross], [startAlong, endAcross], [endAlong, endAcross]]
}

// A link is one curve per stage gap between node centres, and passes each stage it skips level,
// at its passing point. Each curve turns mid-gap rather than cutting a corner, so a steep link
// clears the nodes beside its ends as well as those it goes around. Every point, and so every
// curve, stays inside the box.
function linkPaths(from, to, { stages, stageIndex, laneCounts, maxLanes }) {
  const [first, last] = [from, to].map(({ stage }) => stageIndex.get(stage))
  const route = [[from.along, from.across]]
  for (let index = first + 1; index < last; index += 1) {
    const { stage, along } = stages[index]
    const share = (index - first) / (last - first)
    route.push([along, passingAcross(from, to, share, laneCounts.get(stage), maxLanes)])
  }
  route.push([to.along, to.across])
  const points = [
    route[0],
    ...route.slice(1).flatMap((point, index) => curveTo(route[index], point)),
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
// reorders the authored map. Only stages that hold nodes take room, so a gap in stage numbers
// never stretches the map; each stage keeps its own number for its label.
export function layoutCampaignMap(map) {
  const nodes = assertDrawable(map)
  const laneCounts = new Map()
  for (const { stage } of nodes) laneCounts.set(stage, (laneCounts.get(stage) ?? 0) + 1)
  const stageCount = laneCounts.size
  const maxLanes = Math.max(...laneCounts.values())
  const stages = [...laneCounts.keys()].map((stage, index) => ({
    stage,
    along: stageCount === 1 ? 0.5 : index / (stageCount - 1),
  }))
  const stageIndex = new Map(stages.map(({ stage }, index) => [stage, index]))
  const alongOf = (stage) => stages[stageIndex.get(stage)].along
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
    stages,
    nodes: placed,
    links: nodes.flatMap((node) => node.next.map((id) => (
      linkPaths(byId.get(node.id), byId.get(id), { stages, stageIndex, laneCounts, maxLanes })
    ))),
    stars: Array.from({ length: STAR_COUNT }, () => ({
      x: Math.round(random() * MAP_BOX_SIZE),
      y: Math.round(random() * MAP_BOX_SIZE),
      size: 1 + Math.floor(random() * 3),
    })),
  })
}
