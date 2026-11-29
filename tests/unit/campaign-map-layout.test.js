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

// The point halfway along a cubic `M x y C x1 y1 x2 y2 x y` path.
function curveMiddle(path) {
  const [x0, y0, x1, y1, x2, y2, x3, y3] = pathNumbers(path)
  return [
    0.125 * x0 + 0.375 * x1 + 0.375 * x2 + 0.125 * x3,
    0.125 * y0 + 0.375 * y1 + 0.375 * y2 + 0.125 * y3,
  ]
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
    landscape: 'M0 500 C83.3 500 83.3 333.3 166.7 333.3',
    portrait: 'M500 1000 C500 916.7 333.3 916.7 333.3 833.3',
  })
  assert.deepEqual(links.at(-1), {
    from: 'sanctum',
    to: 'finale',
    landscape: 'M833.3 500 C916.7 500 916.7 500 1000 500',
    portrait: 'M500 166.7 C500 83.3 500 83.3 500 0',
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

test('links that skip a stage bow toward the nearer edge and stay inside the box', () => {
  const narrow = layoutCampaignMap({
    id: 'shortcut',
    nodes: [
      { id: 'first', stage: 1, next: ['middle', 'last'] },
      { id: 'middle', stage: 2, next: ['last'] },
      { id: 'last', stage: 3, next: [] },
    ],
  })
  assert.equal(narrow.links[0].landscape, 'M0 500 C250 500 250 500 500 500')
  // A single lane leaves half the box on each side, so the bow stops at the start edge.
  assert.deepEqual(narrow.links[1], {
    from: 'first',
    to: 'last',
    landscape: 'M0 500 C500 0 500 0 1000 500',
    portrait: 'M500 1000 C0 500 0 500 500 0',
  })
  assert.deepEqual(curveMiddle(narrow.links[1].landscape), [500, 125])
  assert.deepEqual(curveMiddle(narrow.links[1].portrait), [125, 500])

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
    'M0 750 C500 1000 500 1000 1000 750',
    'M750 1000 C1000 500 1000 500 750 0',
  ])
  assert.deepEqual(curveMiddle(skip.landscape), [500, 937.5])
  assert.deepEqual(curveMiddle(skip.portrait), [937.5, 500])

  // With room to spare, the bow is 0.6 lane widths, between the lanes it passes.
  const wide = layoutCampaignMap({
    id: 'wide-shortcut',
    nodes: [
      { id: 'start', stage: 1, next: ['north', 'centre', 'south', 'end'] },
      { id: 'north', stage: 2, next: ['end'] },
      { id: 'centre', stage: 2, next: ['end'] },
      { id: 'south', stage: 2, next: ['end'] },
      { id: 'end', stage: 3, next: [] },
    ],
  })
  const across = wide.links.find(({ from, to }) => from === 'start' && to === 'end')
  const [wideX, wideY] = curveMiddle(across.landscape)
  near(wideX, 500, 'the shortcut passes the middle stage halfway')
  assert.ok(Math.abs(wideY - (500 - 0.6 * (MAP_BOX_SIZE / 3))) < 0.1, `${wideY} bows 0.6 lanes`)

  // Control points inside the box keep each whole curve inside it.
  for (const { links } of [narrow, twoLanes, wide]) {
    for (const { landscape, portrait } of links) {
      for (const value of [...pathNumbers(landscape), ...pathNumbers(portrait)]) {
        assert.ok(value >= 0 && value <= MAP_BOX_SIZE, `${value} stays inside the box`)
      }
    }
  }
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
