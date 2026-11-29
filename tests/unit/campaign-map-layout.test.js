import assert from 'node:assert/strict'
import test from 'node:test'
import { CAMPAIGN_MAP } from '../../src/domain/campaign-map.js'
import { MAP_BOX_SIZE, layoutCampaignMap } from '../../src/ui/campaign-map-layout.js'

function near(actual, expected, message) {
  assert.ok(Math.abs(actual - expected) < 1e-9, `${message}: ${actual} is not ${expected}`)
}

function pathNumbers(path) {
  return path.match(/-?\d+(?:\.\d+)?/g).map(Number)
}

// The cubics of an `M x y C x1 y1 x2 y2 x y C …` path, each as its four points.
function cubics(path) {
  const [start, ...curves] = path.split(' C')
  let from = pathNumbers(start)
  return curves.map((curve) => {
    const [x1, y1, x2, y2, x, y] = pathNumbers(curve)
    const cubic = [from, [x1, y1], [x2, y2], [x, y]]
    from = [x, y]
    return cubic
  })
}

function cubicPoint(cubic, t) {
  const u = 1 - t
  const weights = [u * u * u, 3 * u * u * t, 3 * u * t * t, t * t * t]
  return [0, 1].map((axis) => (
    cubic.reduce((sum, point, index) => sum + weights[index] * point[axis], 0)
  ))
}

// Where a path meets each stage after its first, as box points.
function curveEnds(path) {
  return cubics(path).map((cubic) => cubic[3])
}

// A map with `widths[index]` nodes in stage `index + 1`, where every node links to every later
// node.
function linkedMap(widths) {
  const nodes = widths.flatMap((width, index) => Array.from({ length: width }, (_, lane) => ({
    id: `${index + 1}.${lane}`,
    stage: index + 1,
  })))
  return {
    id: `linked-${widths.join('-')}`,
    nodes: nodes.map((node) => ({
      ...node,
      next: nodes.filter(({ stage }) => stage > node.stage).map(({ id }) => id),
    })),
  }
}

// Every such map of `stageCount` stages with 1 to `maxWidth` nodes each.
function* linkedMaps(stageCount, maxWidth) {
  for (let code = 0; code < maxWidth ** stageCount; code += 1) {
    yield linkedMap(Array.from({ length: stageCount }, (_, index) => (
      1 + (Math.floor(code / maxWidth ** index) % maxWidth)
    )))
  }
}

function linearMap(id, count) {
  return {
    id,
    nodes: Array.from({ length: count }, (_, index) => ({
      id: `stop-${index}`,
      stage: index + 1,
      next: index + 1 < count ? [`stop-${index + 1}`] : [],
    })),
  }
}

test('the expedition map lays stages along the route and spreads lanes across it', () => {
  const layout = layoutCampaignMap(CAMPAIGN_MAP)

  assert.equal(layout.mapId, 'expedition-v2')
  assert.equal(layout.stageCount, 7)
  assert.equal(layout.maxLanes, 3)
  assert.deepEqual(layout.stages.map(({ stage }) => stage), [1, 2, 3, 4, 5, 6, 7])
  layout.stages.forEach(({ along }, index) => near(along, index / 6, `stage ${index + 1}`))
  assert.deepEqual(layout.nodes.map(({ id }) => id), CAMPAIGN_MAP.nodes.map(({ id }) => id))
  const expected = {
    gate: [1, 0, 1, 0, 1 / 2],
    market: [2, 0, 2, 1 / 6, 1 / 3],
    shrine: [2, 1, 2, 1 / 6, 2 / 3],
    court: [3, 0, 2, 2 / 6, 1 / 3],
    'high-court': [3, 1, 2, 2 / 6, 2 / 3],
    bazaar: [4, 0, 3, 3 / 6, 1 / 6],
    vault: [4, 1, 3, 3 / 6, 1 / 2],
    camp: [4, 2, 3, 3 / 6, 5 / 6],
    watch: [5, 0, 2, 4 / 6, 1 / 3],
    'night-watch': [5, 1, 2, 4 / 6, 2 / 3],
    sanctum: [6, 0, 1, 5 / 6, 1 / 2],
    finale: [7, 0, 1, 1, 1 / 2],
  }
  for (const node of layout.nodes) {
    const [stage, lane, laneCount, along, across] = expected[node.id]
    assert.deepEqual([node.stage, node.lane, node.laneCount], [stage, lane, laneCount], node.id)
    near(node.along, along, `${node.id} along`)
    near(node.across, across, `${node.id} across`)
  }
})

test('links follow map order as curves between node centres in both orientations', () => {
  const { links } = layoutCampaignMap(CAMPAIGN_MAP)

  assert.equal(links.length, 21)
  assert.deepEqual(
    links.map(({ from, to }) => [from, to]),
    CAMPAIGN_MAP.nodes.flatMap(({ id, next }) => next.map((to) => [id, to])),
  )
  assert.deepEqual(links[0], {
    from: 'gate',
    to: 'market',
    landscape: 'M0 500 C166.7 500 0 333.3 166.7 333.3',
    portrait: 'M500 1000 C500 833.3 333.3 1000 333.3 833.3',
  })
  assert.deepEqual(links.at(-1), {
    from: 'sanctum',
    to: 'finale',
    landscape: 'M833.3 500 C1000 500 833.3 500 1000 500',
    portrait: 'M500 166.7 C500 0 500 166.7 500 0',
  })
  for (const { landscape, portrait } of links) {
    for (const value of [...pathNumbers(landscape), ...pathNumbers(portrait)]) {
      assert.ok(value >= 0 && value <= MAP_BOX_SIZE, `${value} stays inside the box`)
    }
  }
})

test('layouts are deterministic, frozen, and decorated from the map ID alone', (t) => {
  t.mock.method(Math, 'random', () => assert.fail('The layout must not use Math.random'))
  const layout = layoutCampaignMap(CAMPAIGN_MAP)

  assert.deepEqual(layoutCampaignMap(CAMPAIGN_MAP), layout)
  for (const value of [
    layout,
    layout.stages[0],
    layout.nodes,
    layout.nodes[0],
    layout.links[0],
    layout.stars,
    layout.stars[0],
  ]) {
    assert.ok(Object.isFrozen(value))
  }
  assert.equal(layout.stars.length, 30)
  for (const { x, y, size } of layout.stars) {
    assert.ok(Number.isInteger(x) && x >= 0 && x <= MAP_BOX_SIZE)
    assert.ok(Number.isInteger(y) && y >= 0 && y <= MAP_BOX_SIZE)
    assert.ok([1, 2, 3].includes(size))
  }
  assert.notDeepEqual(layoutCampaignMap({ ...CAMPAIGN_MAP, id: 'expedition-v3' }).stars, layout.stars)
})

test('single-node and sixteen-stage maps fill the route', () => {
  const single = layoutCampaignMap(linearMap('single-stop', 1))
  assert.deepEqual(
    [single.stageCount, single.maxLanes, single.links.length],
    [1, 1, 0],
  )
  assert.deepEqual([single.nodes[0].along, single.nodes[0].across], [0.5, 0.5])

  const long = layoutCampaignMap(linearMap('long-road', 16))
  assert.deepEqual([long.stageCount, long.maxLanes, long.links.length], [16, 1, 15])
  long.nodes.forEach(({ along, across }, index) => {
    near(along, index / 15, `stop ${index} along`)
    near(across, 0.5, `stop ${index} across`)
  })
})

test('only stages that hold nodes take room, and they keep their numbers', () => {
  const stops = (stages) => ({
    id: 'far-apart',
    nodes: [
      { id: 'start', stage: stages[0], next: ['upper', 'lower', 'end'] },
      { id: 'upper', stage: stages[1], next: ['end'] },
      { id: 'lower', stage: stages[1], next: ['end'] },
      { id: 'end', stage: stages[2], next: [] },
    ],
  })
  const gapped = layoutCampaignMap(stops([1, 40, 1000]))
  const compact = layoutCampaignMap(stops([1, 2, 3]))
  const withoutStageNumbers = ({ stages, nodes, ...layout }) => ({
    ...layout,
    stages: stages.map(({ along }) => along),
    nodes: nodes.map(({ stage, ...node }) => node),
  })

  assert.equal(gapped.stageCount, 3)
  assert.deepEqual(gapped.stages.map(({ stage }) => stage), [1, 40, 1000])
  assert.deepEqual(gapped.nodes.map(({ stage }) => stage), [1, 40, 40, 1000])
  assert.deepEqual(withoutStageNumbers(gapped), withoutStageNumbers(compact))
})

test('a five-lane stage spreads evenly around the centre line', () => {
  const lanes = ['north', 'north-east', 'east', 'south-east', 'south']
  const layout = layoutCampaignMap({
    id: 'wide-stage',
    nodes: [
      { id: 'start', stage: 1, next: lanes },
      ...lanes.map((id) => ({ id, stage: 2, next: ['end'] })),
      { id: 'end', stage: 3, next: [] },
    ],
  })

  assert.equal(layout.maxLanes, 5)
  layout.nodes.slice(1, 6).forEach(({ across }, index) => {
    near(across, 0.1 + index * 0.2, `lane ${index}`)
  })
  near(layout.nodes[0].across, 0.5, 'start')
  near(layout.nodes[6].across, 0.5, 'end')
})

test('links that skip stages pass them level, between or beside their nodes', () => {
  const narrow = layoutCampaignMap({
    id: 'shortcut',
    nodes: [
      { id: 'first', stage: 1, next: ['middle', 'last'] },
      { id: 'middle', stage: 2, next: ['last'] },
      { id: 'last', stage: 3, next: [] },
    ],
  })
  assert.equal(narrow.links[0].landscape, 'M0 500 C500 500 0 500 500 500')
  // A single lane leaves half the box on each side, so the link passes at the start edge.
  assert.deepEqual(narrow.links[1], {
    from: 'first',
    to: 'last',
    landscape: 'M0 500 C500 500 0 0 500 0 C1000 0 500 500 1000 500',
    portrait: 'M500 1000 C500 500 0 1000 0 500 C0 0 500 500 500 0',
  })

  // The straight line between the ends already runs between two lanes, half a lane from each.
  const between = layoutCampaignMap({
    id: 'between',
    nodes: [
      { id: 'start', stage: 1, next: ['upper', 'lower', 'end'] },
      { id: 'upper', stage: 2, next: ['end'] },
      { id: 'lower', stage: 2, next: ['end'] },
      { id: 'end', stage: 3, next: [] },
    ],
  })
  assert.deepEqual(between.nodes.slice(1, 3).map(({ across }) => across), [0.25, 0.75])
  const shortcut = between.links.find(({ from, to }) => from === 'start' && to === 'end')
  assert.deepEqual([shortcut.landscape, shortcut.portrait], [
    'M0 500 C500 500 0 500 500 500 C1000 500 500 500 1000 500',
    'M500 1000 C500 500 500 1000 500 500 C500 0 500 500 500 0',
  ])

  // Two full stages: a lane's own shortcut goes round its middle node, beside the nearer edge.
  const twoLanes = layoutCampaignMap({
    id: 'low-shortcut',
    nodes: [
      { id: 'high', stage: 1, next: ['high-middle'] },
      { id: 'low', stage: 1, next: ['low-middle', 'low-end'] },
      { id: 'high-middle', stage: 2, next: ['high-end'] },
      { id: 'low-middle', stage: 2, next: ['low-end'] },
      { id: 'high-end', stage: 3, next: [] },
      { id: 'low-end', stage: 3, next: [] },
    ],
  })
  const skip = twoLanes.links.find(({ from, to }) => from === 'low' && to === 'low-end')
  assert.deepEqual([skip.landscape, skip.portrait], [
    'M0 750 C500 750 0 1000 500 1000 C1000 1000 500 750 1000 750',
    'M750 1000 C750 500 1000 1000 1000 500 C1000 0 750 500 750 0',
  ])

  // Across stages of two and three lanes, the link keeps to the centre line where it runs
  // between nodes and steps into the nearest gap where it would meet one.
  const mixed = layoutCampaignMap({
    id: 'mixed-shortcut',
    nodes: [
      { id: 'start', stage: 1, next: ['north', 'south', 'end'] },
      { id: 'north', stage: 2, next: ['upper', 'centre'] },
      { id: 'south', stage: 2, next: ['centre', 'lower'] },
      { id: 'upper', stage: 3, next: ['end'] },
      { id: 'centre', stage: 3, next: ['end'] },
      { id: 'lower', stage: 3, next: ['end'] },
      { id: 'end', stage: 4, next: [] },
    ],
  })
  const long = mixed.links.find(({ from, to }) => from === 'start' && to === 'end')
  assert.deepEqual(curveEnds(long.landscape), [[333.3, 500], [666.7, 333.3], [1000, 500]])
  assert.deepEqual(curveEnds(long.portrait), [[500, 666.7], [333.3, 333.3], [500, 0]])
})

// Clearance is measured at 64 px per stage gap and 56 px per lane, tighter than the route map
// ever draws. There a 4 px link stroke would touch a 48 px node button 26 px from its centre.
const STAGE_GAP_PX = 64
const LANE_PX = 56
const BUTTON_CLEARANCE_PX = 26

test('links stay inside the box and clear every node button beside their ends or skipped', () => {
  let passes = 0
  // Of every map of up to 16 nodes, 1-7-1-7 has the link that passes closest to a node it skips
  // (26.1 px), and 5-11 the link that passes closest to a node beside one of its ends (27.2 px).
  // In 1-5-5-1, links between the middle stages run steeply past the nodes beside their ends.
  for (const map of [
    ...linkedMaps(3, 6),
    ...linkedMaps(4, 4),
    linkedMap([1, 7, 1, 7]),
    linkedMap([5, 11]),
    linkedMap([1, 5, 5, 1]),
  ]) {
    const layout = layoutCampaignMap(map)
    const byId = new Map(layout.nodes.map((node) => [node.id, node]))
    const alongPx = ((layout.stageCount - 1) * STAGE_GAP_PX) / MAP_BOX_SIZE
    const acrossPx = (layout.maxLanes * LANE_PX) / MAP_BOX_SIZE
    // Box points to px along and across the route.
    const toRoute = {
      landscape: ([x, y]) => [x * alongPx, y * acrossPx],
      portrait: ([x, y]) => [(MAP_BOX_SIZE - y) * alongPx, x * acrossPx],
    }
    for (const link of layout.links) {
      const [from, to] = [byId.get(link.from), byId.get(link.to)]
      const nearby = layout.nodes.filter(({ id, stage }) => (
        stage >= from.stage && stage <= to.stage && id !== from.id && id !== to.id
      ))
      for (const orientation of ['landscape', 'portrait']) {
        for (const value of pathNumbers(link[orientation])) {
          assert.ok(value >= 0 && value <= MAP_BOX_SIZE, `${map.id}: ${value} leaves the box`)
        }
        const route = toRoute[orientation]
        const samples = cubics(link[orientation]).flatMap((cubic) => (
          Array.from({ length: 33 }, (_, step) => route(cubicPoint(cubic, step / 32)))
        ))
        for (const node of nearby) {
          const centre = [
            node.along * MAP_BOX_SIZE * alongPx,
            node.across * MAP_BOX_SIZE * acrossPx,
          ]
          const nearest = Math.min(...samples.map(([along, across]) => (
            Math.hypot(along - centre[0], across - centre[1])
          )))
          assert.ok(
            nearest >= BUTTON_CLEARANCE_PX,
            `${map.id} ${orientation} ${link.from}→${link.to}: ${node.id} at ${nearest} px`,
          )
          passes += 1
        }
      }
    }
  }
  assert.ok(passes > 200000, `${passes} passes checked`)
})

test('layouts refuse maps they cannot draw', () => {
  for (const map of [
    null,
    { id: 'empty', nodes: [] },
    { id: 'duplicate', nodes: [{ id: 'a', stage: 1, next: [] }, { id: 'a', stage: 2, next: [] }] },
    { id: 'unordered', nodes: [{ id: 'a', stage: 2, next: [] }, { id: 'b', stage: 1, next: [] }] },
    { id: 'backward', nodes: [{ id: 'a', stage: 1, next: [] }, { id: 'b', stage: 2, next: ['a'] }] },
    { id: 'unknown', nodes: [{ id: 'a', stage: 1, next: ['b'] }] },
  ]) {
    assert.throws(() => layoutCampaignMap(map), TypeError)
  }
})
