import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { bootstrap } from '../../src/app/bootstrap.js'
import { createRunController } from '../../src/app/run-controller.js'
import { createMatch } from '../../src/domain/match-machine.js'
import { createCampaignRun } from '../../src/domain/campaign-machine.js'
import {
  BASELINE_RULESET,
  NO_BURN_RULESET,
  SHORT_DECK_BASELINE_RULESET,
  SHORT_DECK_NO_BURN_RULESET,
} from '../../src/domain/ruleset.js'
import { restoreRunSave } from '../../src/persistence/run-schema.js'
import { createSettingsRepository } from '../../src/persistence/settings-repository.js'
import { createCardArtController } from '../../src/ui/card-art-controller.js'

class FakeElement {
  constructor(tagName) {
    this.tagName = tagName.toUpperCase()
    this.children = []
    this.dataset = {}
    this.attributes = {}
    this.listeners = new Map()
    this.className = ''
    this.textContent = ''
    this.hidden = false
    this.disabled = false
  }

  append(...children) {
    this.children.push(...children)
  }

  replaceChildren(...children) {
    this.children = children
  }

  setAttribute(name, value) {
    this.attributes[name] = value
  }

  removeAttribute(name) {
    delete this.attributes[name]
  }

  addEventListener(type, listener) {
    const listeners = this.listeners.get(type) ?? new Set()
    listeners.add(listener)
    this.listeners.set(type, listeners)
  }

  removeEventListener(type, listener) {
    this.listeners.get(type)?.delete(listener)
  }

  dispatch(type, values = {}) {
    const event = {
      type,
      target: this,
      currentTarget: this,
      button: undefined,
      detail: 0,
      preventDefault() {},
      stopPropagation() {},
      ...values,
    }
    for (const listener of [...(this.listeners.get(type) ?? [])]) {
      listener(event)
    }
    return event
  }
}

function descendants(element) {
  return [element, ...element.children.flatMap(descendants)]
}

function byAction(root, action) {
  return descendants(root).find((element) => element.dataset.action === action)
}

async function waitFor(predicate, rounds = 100) {
  for (let index = 0; index < rounds; index += 1) {
    if (predicate()) return
    await Promise.resolve()
  }
  assert.fail('Condition did not settle')
}

// Wraps the real card-art controller to observe its lifecycle. Settings must
// still be alive when the card-art controller is destroyed.
function recordingCardArt() {
  const record = {
    settingsControllers: [],
    destroyed: 0,
    settingsAliveAtDestroy: [],
    controller: null,
    loads: 0,
  }
  const factory = (options) => {
    record.settingsControllers.push(options.settingsController)
    const controller = createCardArtController({
      ...options,
      loadHd: async () => {
        record.loads += 1
        throw new Error('HD is not available in this test')
      },
    })
    record.controller = controller
    return Object.freeze({
      ...controller,
      destroy() {
        record.destroyed += 1
        let alive = true
        try {
          options.settingsController.subscribe(() => {})()
        } catch {
          alive = false
        }
        record.settingsAliveAtDestroy.push(alive)
        controller.destroy()
      },
    })
  }
  return { factory, record }
}

test('coordinator construction failure destroys the settings controller', () => {
  let listener = null
  let removedListener = null
  const mediaQueryList = {
    matches: false,
    addEventListener(type, callback) {
      assert.equal(type, 'change')
      listener = callback
    },
    removeEventListener(type, callback) {
      assert.equal(type, 'change')
      removedListener = callback
    },
  }

  assert.throws(
    () => bootstrap({
      root: null,
      settingsRepository: createSettingsRepository({ storage: null }),
      matchMedia: () => mediaQueryList,
    }),
    /root must support replaceChildren/,
  )
  assert.equal(typeof listener, 'function')
  assert.equal(removedListener, listener)
})

test('bootstrap owns run restoration, lifecycle wiring, and repository teardown', async (t) => {
  const previousDocument = globalThis.document
  globalThis.document = {
    createElement: (tagName) => new FakeElement(tagName),
    createElementNS: (_namespace, tagName) => new FakeElement(tagName),
  }
  t.after(() => {
    globalThis.document = previousDocument
  })

  let closeCalls = 0
  let lifecycleDestroyCalls = 0
  let lifecycleSave
  const runRepository = {
    load: async () => ({ status: 'empty' }),
    async save() {
      assert.fail('No run should be saved while the repository is empty')
    },
    close() {
      closeCalls += 1
    },
  }
  const root = new FakeElement('div')
  const app = bootstrap({
    root,
    resumeAvailable: true,
    runRepository,
    settingsRepository: createSettingsRepository({ storage: null }),
    matchMedia: null,
    pageLifecycleFactory({ onSave }) {
      lifecycleSave = onSave
      return {
        destroy() {
          lifecycleDestroyCalls += 1
        },
      }
    },
    mountBattlefield: () => undefined,
  })

  assert.deepEqual(await app.ready, { status: 'empty' })
  assert.equal(app.resumeAvailable, false)
  assert.equal(app.runSnapshot.restoreStatus, 'empty')
  assert.deepEqual(await lifecycleSave(), {
    status: 'skipped',
    reason: 'no-active-run',
  })
  assert.equal(app.navigate('game'), 'game')
  assert.equal(root.children[0].dataset.screen, 'game')

  await app.destroy()
  assert.equal(lifecycleDestroyCalls, 1)
  assert.equal(closeCalls, 1)
  assert.deepEqual(root.children, [])
})

test('Start New creates, saves, and opens a playable baseline match', async (t) => {
  const previousDocument = globalThis.document
  globalThis.document = {
    createElement: (tagName) => new FakeElement(tagName),
    createElementNS: (_namespace, tagName) => new FakeElement(tagName),
  }
  t.after(() => {
    globalThis.document = previousDocument
  })

  const initialMatch = createMatch({
    runId: 'new-game-bootstrap',
    seed: 12345,
    ruleset: BASELINE_RULESET,
  })
  const saves = []
  const root = new FakeElement('div')
  const app = bootstrap({
    root,
    runRepository: {
      load: async () => ({ status: 'empty' }),
      async save(match) {
        saves.push(match)
        return {
          status: 'saved',
          savedAt: `2026-09-22T19:40:0${saves.length}.000Z`,
        }
      },
    },
    settingsRepository: createSettingsRepository({ storage: null }),
    matchMedia: null,
    pageLifecycleFactory: () => ({ destroy() {} }),
    mountBattlefield: () => undefined,
    newMatchFactory: ({ ruleset }) => {
      assert.equal(ruleset, BASELINE_RULESET)
      return initialMatch
    },
    eventPlayerFactory: () => ({
      present(match) {
        return Promise.resolve({
          status: match.pendingEvent === null ? 'synchronized' : 'completed',
          eventId: match.pendingEvent?.id ?? null,
          reason: null,
        })
      },
      setPaused() {},
      destroy() {},
    }),
  })
  await app.ready

  byAction(root, 'start').dispatch('click')

  assert.equal(app.activeScreen, 'game')
  assert.equal(app.resumeAvailable, true)
  assert.deepEqual(app.runSnapshot.match, initialMatch)
  assert.equal(app.runSnapshot.match.zones.sourceDeck.length, 52)
  await waitFor(() => app.runSnapshot.saveStatus === 'saved')
  assert.deepEqual(saves, [initialMatch])

  const reveal = byAction(root, 'reveal')
  assert.equal(reveal.disabled, false)
  reveal.dispatch('click')
  assert.equal(app.runSnapshot.match.turn, 1)
  await waitFor(
    () => app.runSnapshot.saveStatus === 'saved' && reveal.disabled === false,
  )
  assert.equal(saves.length, 2)
  assert.equal(saves[1].turn, 1)

  await app.destroy()
})

test('Campaign starts a separately authored campaign run from the main menu', async (t) => {
  const previousDocument = globalThis.document
  globalThis.document = {
    createElement: (tagName) => new FakeElement(tagName),
    createElementNS: (_namespace, tagName) => new FakeElement(tagName),
  }
  t.after(() => {
    globalThis.document = previousDocument
  })

  const campaign = createCampaignRun({
    runId: 'campaign-bootstrap',
    seed: 41,
    ruleset: BASELINE_RULESET,
  })
  const saves = []
  const root = new FakeElement('div')
  const app = bootstrap({
    root,
    runRepository: {
      load: async () => ({ status: 'empty' }),
      async save(run) {
        saves.push(run)
        return { status: 'saved', savedAt: '2026-09-25T04:00:00.000Z' }
      },
    },
    settingsRepository: createSettingsRepository({ storage: null }),
    matchMedia: null,
    pageLifecycleFactory: () => ({ destroy() {} }),
    mountBattlefield: () => undefined,
    newCampaignFactory: ({ ruleset }) => {
      assert.equal(ruleset, BASELINE_RULESET)
      return campaign
    },
    eventPlayerFactory: () => ({
      present(run) {
        return Promise.resolve({
          status: run.pendingEvent === null ? 'synchronized' : 'completed',
          eventId: run.pendingEvent?.id ?? null,
          reason: null,
        })
      },
      setPaused() {},
      destroy() {},
    }),
  })
  await app.ready

  byAction(root, 'campaign').dispatch('click')

  assert.equal(app.activeScreen, 'game')
  assert.equal(app.runSnapshot.match.mode, 'campaign')
  assert.equal(app.runSnapshot.match.machineState, 'awaitingRoute')
  assert.equal(byAction(root, 'hold').hidden, false)
  await waitFor(() => app.runSnapshot.saveStatus === 'saved')
  assert.deepEqual(saves, [campaign])
  assert.equal(byAction(root, 'reveal').disabled, true)
  const routeNode = (nodeId) => descendants(root).find(
    (element) => element.tagName === 'BUTTON' && element.dataset.routeNode === nodeId,
  )
  await waitFor(() => routeNode('gate')?.disabled === false)
  assert.deepEqual(
    descendants(root)
      .filter((element) => (
        element.tagName === 'BUTTON' && element.dataset.state === 'available'
      ))
      .map((element) => element.dataset.routeNode),
    ['gate'],
  )
  routeNode('gate').dispatch('click')
  await waitFor(() => (
    app.runSnapshot.match.machineState === 'ready'
    && app.runSnapshot.saveStatus === 'saved'
  ))
  assert.equal(saves.length, 2)
  assert.deepEqual(saves[1].journal, [{ type: 'route', nodeId: 'gate' }])
  assert.equal(byAction(root, 'reveal').disabled, false)

  byAction(root, 'reveal').dispatch('click')
  await waitFor(() => (
    app.runSnapshot.match.machineState === 'awaitingHoldChoice'
    && app.runSnapshot.saveStatus === 'saved'
  ))
  const normalChoice = byAction(root, 'campaign-normal')
  assert.equal(normalChoice.hidden, false)
  normalChoice.dispatch('click')
  await waitFor(() => (
    app.runSnapshot.match.turn === 1
    && app.runSnapshot.saveStatus === 'saved'
  ))
  assert.equal(saves.length, 4)
  await app.destroy()
})

test('Resume continues saved Campaign reward drafts and informed Hold choices', async (t) => {
  const previousDocument = globalThis.document
  globalThis.document = {
    createElement: (tagName) => new FakeElement(tagName),
    createElementNS: (_namespace, tagName) => new FakeElement(tagName),
  }
  t.after(() => {
    globalThis.document = previousDocument
  })

  const savedAt = '2026-10-17T09:30:00.000Z'
  async function resume(fixtureName) {
    const saved = restoreRunSave(JSON.parse(readFileSync(
      new URL(`../fixtures/${fixtureName}`, import.meta.url),
      'utf8',
    )))
    const saves = []
    const root = new FakeElement('div')
    const app = bootstrap({
      root,
      runRepository: {
        load: async () => ({ status: 'resumable', savedAt, match: saved }),
        async save(run) {
          saves.push(run)
          return { status: 'saved', savedAt }
        },
      },
      settingsRepository: createSettingsRepository({ storage: null }),
      matchMedia: null,
      pageLifecycleFactory: () => ({ destroy() {} }),
      mountBattlefield: () => undefined,
      eventPlayerFactory: () => ({
        present(run) {
          return Promise.resolve({
            status: run.pendingEvent === null ? 'synchronized' : 'completed',
            eventId: run.pendingEvent?.id ?? null,
            reason: null,
          })
        },
        setPaused() {},
        destroy() {},
      }),
    })
    await app.ready
    assert.equal(app.resumeAvailable, true)
    byAction(root, 'resume').dispatch('click')
    assert.equal(app.activeScreen, 'game')
    return { app, root, saved, saves }
  }

  const draft = await resume('campaign-save-reward-v9.json')
  const mend = () => descendants(draft.root).find(
    (element) => element.dataset.rewardOffer === 'mend',
  )
  await waitFor(() => mend()?.disabled === false)
  assert.equal(draft.app.runSnapshot.match.machineState, 'awaitingReward')
  mend().dispatch('click')
  await waitFor(() => (
    draft.app.runSnapshot.match.machineState === 'awaitingRoute'
    && draft.app.runSnapshot.saveStatus === 'saved'
  ))
  assert.equal(draft.saves.length, 1)
  assert.equal(draft.saves[0].encounterIndex, 1)
  assert.equal(draft.saves[0].journal.at(-1).kind, 'mend')
  assert.equal(draft.saves[0].currency, draft.saved.currency + 3)
  assert.equal(
    draft.saves[0].health,
    Math.min(draft.saved.maxHealth, draft.saved.health + 1),
  )
  await draft.app.destroy()

  for (const [fixtureName, heading, dataKey] of [
    ['campaign-save-route-v9.json', 'Route map · Stage 2/7', 'routeNode'],
    ['campaign-save-shop-v9.json', 'Wayside Market', 'shopItem'],
    ['campaign-save-event-v9.json', 'Crossroads Shrine', 'eventOption'],
  ]) {
    const boundary = await resume(fixtureName)
    const title = () => descendants(boundary.root).find(
      (element) => element.id === 'campaign-overlay-title',
    )
    await waitFor(() => title()?.textContent === heading && descendants(boundary.root).some(
      (element) => (
        element.tagName === 'BUTTON'
        && element.dataset[dataKey] !== undefined
        && element.disabled === false
      ),
    ))
    assert.equal(boundary.app.runSnapshot.match.machineState, boundary.saved.machineState)
    assert.equal(byAction(boundary.root, 'reveal').disabled, true)
    assert.equal(boundary.saves.length, 0)
    await boundary.app.destroy()
  }

  const exhausted = await resume('campaign-save-shop-exhausted-v9.json')
  const leave = byAction(exhausted.root, 'campaign-leave')
  await waitFor(() => leave.hidden === false && leave.disabled === false)
  const shopItems = descendants(exhausted.root).filter(
    (element) => element.tagName === 'BUTTON' && element.dataset.shopItem !== undefined,
  )
  assert.equal(shopItems.length, 4)
  assert.ok(shopItems.every((button) => button.disabled))
  leave.dispatch('click')
  await waitFor(() => (
    exhausted.app.runSnapshot.match.machineState === 'awaitingRoute'
    && exhausted.app.runSnapshot.saveStatus === 'saved'
  ))
  assert.equal(exhausted.saves.length, 1)
  assert.deepEqual(exhausted.saves[0].journal.at(-1), { type: 'leaveShop', nodeId: 'bazaar' })
  assert.equal(exhausted.saves[0].currency, 0)
  await exhausted.app.destroy()

  const informed = await resume('campaign-save-informed-v9.json')
  const normal = byAction(informed.root, 'campaign-normal')
  await waitFor(() => normal.hidden === false && normal.disabled === false)
  normal.dispatch('click')
  await waitFor(() => (
    informed.app.runSnapshot.match.turn === informed.saved.turn + 1
    && informed.app.runSnapshot.saveStatus === 'saved'
  ))
  assert.equal(informed.saves.length, 1)
  assert.deepEqual(
    informed.saves[0].pendingEvent.reveals.slice(0, 2).map(({ instanceId }) => instanceId),
    [informed.saved.holdChoice.candidate, informed.saved.holdChoice.opponentCandidate],
  )
  await informed.app.destroy()
})

test('Start New applies the burn and deck preferences; Campaign ignores the deck', async (t) => {
  const previousDocument = globalThis.document
  globalThis.document = {
    createElement: (tagName) => new FakeElement(tagName),
    createElementNS: (_namespace, tagName) => new FakeElement(tagName),
  }
  t.after(() => {
    globalThis.document = previousDocument
  })

  for (const [burnEnabled, classicDeck, classicRuleset, campaignRuleset, sourceCards] of [
    [true, 'standard-52', BASELINE_RULESET, BASELINE_RULESET, 52],
    [false, 'standard-52', NO_BURN_RULESET, NO_BURN_RULESET, 52],
    [true, 'short-36', SHORT_DECK_BASELINE_RULESET, BASELINE_RULESET, 36],
    [false, 'short-36', SHORT_DECK_NO_BURN_RULESET, NO_BURN_RULESET, 36],
  ]) {
    const settingsRepository = createSettingsRepository({ storage: null })
    settingsRepository.setBurnEnabled(burnEnabled)
    settingsRepository.setClassicDeck(classicDeck)
    const selected = []
    const root = new FakeElement('div')
    const app = bootstrap({
      root,
      runRepository: {
        load: async () => ({ status: 'empty' }),
        save: async () => ({
          status: 'saved',
          savedAt: '2026-09-23T10:00:00.000Z',
        }),
      },
      settingsRepository,
      matchMedia: null,
      pageLifecycleFactory: () => ({ destroy() {} }),
      mountBattlefield: () => undefined,
      confirmStartOver: () => true,
      newMatchFactory({ ruleset }) {
        selected.push(ruleset)
        return createMatch({ runId: `start-${classicDeck}`, seed: 7, ruleset })
      },
      newCampaignFactory({ ruleset }) {
        selected.push(ruleset)
        return createCampaignRun({ runId: `campaign-${classicDeck}`, seed: 7, ruleset })
      },
      eventPlayerFactory: () => ({
        present: async () => ({ status: 'synchronized', eventId: null, reason: null }),
        setPaused() {},
        destroy() {},
      }),
    })
    await app.ready

    byAction(root, 'start').dispatch('click')
    assert.deepEqual(app.runSnapshot.match.ruleset, classicRuleset)
    assert.equal(app.runSnapshot.match.zones.sourceDeck.length, sourceCards)

    app.navigate('main')
    byAction(root, 'campaign').dispatch('click')
    assert.equal(app.runSnapshot.match.mode, 'campaign')
    assert.deepEqual(app.runSnapshot.match.ruleset, campaignRuleset)
    assert.deepEqual(selected, [classicRuleset, campaignRuleset])
    await app.destroy()
  }
})

test('Restart picks up the deck preference while Resume keeps the saved deck', async (t) => {
  const previousDocument = globalThis.document
  globalThis.document = {
    createElement: (tagName) => new FakeElement(tagName),
    createElementNS: (_namespace, tagName) => new FakeElement(tagName),
  }
  t.after(() => {
    globalThis.document = previousDocument
  })

  const controller = createRunController({
    repository: {
      load: async () => ({ status: 'empty' }),
      save: async () => ({
        status: 'saved',
        savedAt: '2026-09-23T01:10:00.000Z',
      }),
    },
    initialMatch: createMatch({
      runId: 'deck-saved',
      seed: 1,
      ruleset: BASELINE_RULESET,
    }),
  })
  const settingsRepository = createSettingsRepository({ storage: null })
  settingsRepository.setClassicDeck('short-36')
  const root = new FakeElement('div')
  const app = bootstrap({
    root,
    runController: controller,
    settingsRepository,
    matchMedia: null,
    pageLifecycleFactory: () => ({ destroy() {} }),
    mountBattlefield: () => undefined,
    confirmStartOver: () => true,
    newMatchFactory: ({ ruleset }) => createMatch({
      runId: 'deck-restarted',
      seed: 2,
      ruleset,
    }),
  })

  byAction(root, 'resume').dispatch('click')
  assert.equal(app.activeScreen, 'game')
  assert.deepEqual(controller.currentMatch.ruleset, BASELINE_RULESET)
  assert.equal(controller.currentMatch.zones.sourceDeck.length, 52)

  byAction(root, 'pause').dispatch('click')
  await controller.whenIdle()
  await waitFor(() => byAction(root, 'restart').disabled === false)
  byAction(root, 'restart').dispatch('click')
  await waitFor(() => controller.currentMatch.runId === 'deck-restarted')
  assert.equal(app.activeScreen, 'game')
  assert.deepEqual(controller.currentMatch.ruleset, SHORT_DECK_BASELINE_RULESET)
  assert.equal(controller.currentMatch.zones.sourceDeck.length, 36)
  await controller.whenIdle()
  await app.destroy()
})

test('Resume retains the saved ruleset when the burn preference differs', async (t) => {
  const previousDocument = globalThis.document
  globalThis.document = {
    createElement: (tagName) => new FakeElement(tagName),
    createElementNS: (_namespace, tagName) => new FakeElement(tagName),
  }
  t.after(() => {
    globalThis.document = previousDocument
  })

  const savedMatch = createMatch({
    runId: 'resume-saved-ruleset',
    seed: 1,
    ruleset: BASELINE_RULESET,
  })
  const controller = createRunController({
    repository: {
      load: async () => assert.fail('A current match should not restore'),
      save: async () => assert.fail('Resume should not rewrite the match'),
    },
    initialMatch: savedMatch,
  })
  const settingsRepository = createSettingsRepository({ storage: null })
  settingsRepository.setBurnEnabled(false)
  const root = new FakeElement('div')
  const app = bootstrap({
    root,
    runController: controller,
    settingsRepository,
    matchMedia: null,
    pageLifecycleFactory: () => ({ destroy() {} }),
    mountBattlefield: () => undefined,
  })

  byAction(root, 'resume').dispatch('click')

  assert.equal(app.activeScreen, 'game')
  assert.deepEqual(controller.currentMatch.ruleset, BASELINE_RULESET)
  assert.equal(controller.currentMatch.ruleset.burn.enabled, true)
  await app.destroy()
})

test('Start New requires confirmation before replacing a current run', async (t) => {
  const previousDocument = globalThis.document
  globalThis.document = {
    createElement: (tagName) => new FakeElement(tagName),
    createElementNS: (_namespace, tagName) => new FakeElement(tagName),
  }
  t.after(() => {
    globalThis.document = previousDocument
  })

  const currentMatch = createMatch({
    runId: 'existing-game',
    seed: 1,
    ruleset: BASELINE_RULESET,
  })
  const controller = createRunController({
    repository: {
      load: async () => assert.fail('A current run should not be restored'),
      save: async () => assert.fail('A declined replacement should not be saved'),
    },
    initialMatch: currentMatch,
  })
  let confirmations = 0
  const root = new FakeElement('div')
  const app = bootstrap({
    root,
    runController: controller,
    settingsRepository: createSettingsRepository({ storage: null }),
    matchMedia: null,
    pageLifecycleFactory: () => ({ destroy() {} }),
    mountBattlefield: () => undefined,
    confirmStartOver() {
      confirmations += 1
      return false
    },
    newMatchFactory: () => assert.fail('A declined replacement should not create a match'),
  })

  byAction(root, 'start').dispatch('click')

  assert.equal(confirmations, 1)
  assert.equal(app.activeScreen, 'main')
  assert.deepEqual(controller.currentMatch, currentMatch)
  assert.notEqual(controller.currentMatch, currentMatch)
  assert.equal(app.resumeAvailable, true)
  await app.destroy()
})

test('declining Start New while restoration is pending preserves the saved run', async (t) => {
  const previousDocument = globalThis.document
  globalThis.document = {
    createElement: (tagName) => new FakeElement(tagName),
    createElementNS: (_namespace, tagName) => new FakeElement(tagName),
  }
  t.after(() => {
    globalThis.document = previousDocument
  })

  const savedMatch = createMatch({
    runId: 'pending-saved-game',
    seed: 2,
    ruleset: BASELINE_RULESET,
  })
  let resolveLoad
  const loading = new Promise((resolve) => {
    resolveLoad = resolve
  })
  let confirmations = 0
  const root = new FakeElement('div')
  const app = bootstrap({
    root,
    runRepository: {
      load: () => loading,
      save: async () => assert.fail('A declined replacement should not be saved'),
    },
    settingsRepository: createSettingsRepository({ storage: null }),
    matchMedia: null,
    pageLifecycleFactory: () => ({ destroy() {} }),
    mountBattlefield: () => undefined,
    confirmStartOver() {
      confirmations += 1
      return false
    },
    newMatchFactory: () => assert.fail('A declined replacement should not create a match'),
  })

  byAction(root, 'start').dispatch('click')
  assert.equal(confirmations, 1)
  assert.equal(app.activeScreen, 'main')

  const restoreResult = Object.freeze({
    status: 'resumable',
    savedAt: '2026-09-22T19:50:00.000Z',
    migratedFrom: null,
    match: savedMatch,
  })
  resolveLoad(restoreResult)
  assert.equal(await app.ready, restoreResult)
  assert.deepEqual(app.runSnapshot.match, savedMatch)
  assert.notEqual(app.runSnapshot.match, savedMatch)
  assert.equal(app.resumeAvailable, true)

  await app.destroy()
})

test('bootstrap injects the input controller factory into Game', async (t) => {
  const previousDocument = globalThis.document
  globalThis.document = {
    createElement: (tagName) => new FakeElement(tagName),
    createElementNS: (_namespace, tagName) => new FakeElement(tagName),
  }
  t.after(() => {
    globalThis.document = previousDocument
  })

  const inputs = []
  let destroyed = 0
  const app = bootstrap({
    root: new FakeElement('div'),
    runRepository: {
      load: async () => ({ status: 'empty' }),
      save: async () => assert.fail('Unexpected save'),
    },
    settingsRepository: createSettingsRepository({ storage: null }),
    matchMedia: null,
    pageLifecycleFactory: () => ({ destroy() {} }),
    mountBattlefield: () => undefined,
    inputControllerFactory(options) {
      inputs.push(options)
      return {
        setEnabled() {},
        setBusy() {},
        destroy() {
          destroyed += 1
        },
      }
    },
  })
  await app.ready
  app.navigate('game')

  assert.deepEqual(inputs.map(({ target }) => target.dataset.action), ['reveal', 'pause'])
  await app.destroy()
  assert.equal(destroyed, 2)
})

test('bootstrap gives every Game battlefield the card-art registry and theme source', async (t) => {
  const previousDocument = globalThis.document
  globalThis.document = {
    createElement: (tagName) => new FakeElement(tagName),
    createElementNS: (_namespace, tagName) => new FakeElement(tagName),
  }
  t.after(() => {
    globalThis.document = previousDocument
  })

  const mounts = []
  const cardArt = recordingCardArt()
  const app = bootstrap({
    root: new FakeElement('div'),
    runRepository: {
      load: async () => ({ status: 'empty' }),
      save: async () => assert.fail('Unexpected save'),
    },
    settingsRepository: createSettingsRepository({ storage: null }),
    matchMedia: null,
    pageLifecycleFactory: () => ({ destroy() {} }),
    cardArtControllerFactory: cardArt.factory,
    mountBattlefield(host, options) {
      mounts.push({ host, options })
    },
  })
  await app.ready
  app.navigate('game')
  app.navigate('main')
  app.navigate('game')

  assert.equal(mounts.length, 2)
  const [{ host, options }] = mounts
  assert.ok(host instanceof FakeElement)
  assert.equal(typeof options.onLayout, 'function')
  assert.equal(typeof options.settingsController?.subscribe, 'function')
  assert.equal(Object.hasOwn(options, 'themeSelection'), false)
  assert.equal(options.themeSource, cardArt.record.controller.themeSource)
  assert.equal(options.themeRegistry, cardArt.record.controller.themeRegistry)
  assert.deepEqual(options.themeSource.getSelection(), {
    frontThemeId: 'tarot-pixel-front-v1',
    backThemeId: 'tarot-pixel-back-v1',
  })
  assert.deepEqual(
    options.themeRegistry.resolveSelection(options.themeSource.getSelection()),
    options.themeSource.getSelection(),
  )
  assert.equal(mounts[1].options.themeRegistry, options.themeRegistry)
  assert.equal(mounts[1].options.themeSource, options.themeSource)
  assert.equal(cardArt.record.loads, 0, 'the pixel deck loads no HD code')
  await app.destroy()
})

test('bootstrap creates the card-art controller after settings and destroys it first', async (t) => {
  const previousDocument = globalThis.document
  globalThis.document = {
    createElement: (tagName) => new FakeElement(tagName),
    createElementNS: (_namespace, tagName) => new FakeElement(tagName),
  }
  t.after(() => {
    globalThis.document = previousDocument
  })

  const cardArt = recordingCardArt()
  const app = bootstrap({
    root: new FakeElement('div'),
    runRepository: {
      load: async () => ({ status: 'empty' }),
      save: async () => assert.fail('Unexpected save'),
    },
    settingsRepository: createSettingsRepository({ storage: null }),
    matchMedia: null,
    pageLifecycleFactory: () => ({ destroy() {} }),
    cardArtControllerFactory: cardArt.factory,
    mountBattlefield: () => undefined,
  })
  await app.ready
  assert.equal(cardArt.record.settingsControllers.length, 1)
  const [settingsController] = cardArt.record.settingsControllers
  assert.equal(typeof settingsController.setCardArt, 'function')

  await app.destroy()
  assert.equal(cardArt.record.destroyed, 1)
  assert.deepEqual(cardArt.record.settingsAliveAtDestroy, [true])
  assert.throws(() => settingsController.subscribe(() => {}), /has been destroyed/)
})

test('bootstrap failures destroy the card-art controller before settings', async () => {
  const failures = [
    ['run controller', { runController: {} }, /runController/],
    ['page lifecycle', { pageLifecycleFactory: () => null }, /pageLifecycleFactory/],
    ['coordinator', { root: null }, /root must support replaceChildren/],
  ]
  for (const [label, overrides, message] of failures) {
    const cardArt = recordingCardArt()
    assert.throws(
      () => bootstrap({
        root: new FakeElement('div'),
        runRepository: {
          load: async () => ({ status: 'empty' }),
          save: async () => assert.fail('Unexpected save'),
        },
        settingsRepository: createSettingsRepository({ storage: null }),
        matchMedia: null,
        pageLifecycleFactory: () => ({ destroy() {} }),
        updateController: {
          getSnapshot: () => ({}),
          subscribe: () => () => {},
          requestActivation() {},
          destroy() {},
        },
        cardArtControllerFactory: cardArt.factory,
        mountBattlefield: () => undefined,
        ...overrides,
      }),
      message,
      label,
    )
    assert.equal(cardArt.record.destroyed, 1, label)
    assert.deepEqual(cardArt.record.settingsAliveAtDestroy, [true], label)
    assert.throws(
      () => cardArt.record.settingsControllers[0].subscribe(() => {}),
      /has been destroyed/,
      label,
    )
  }

  const settingsControllers = []
  for (const [label, factory, message] of [
    ['throwing factory', ({ settingsController }) => {
      settingsControllers.push(settingsController)
      throw new Error('card art failed')
    }, /card art failed/],
    ['invalid controller', ({ settingsController }) => {
      settingsControllers.push(settingsController)
      return { getSnapshot() {} }
    }, /cardArtController must implement/],
  ]) {
    assert.throws(
      () => bootstrap({
        root: new FakeElement('div'),
        settingsRepository: createSettingsRepository({ storage: null }),
        matchMedia: null,
        cardArtControllerFactory: factory,
        mountBattlefield: () => undefined,
      }),
      message,
      label,
    )
    assert.throws(() => settingsControllers.at(-1).subscribe(() => {}), /has been destroyed/, label)
  }

  for (const [overrides, message] of [
    [{ cardArtControllerFactory: null }, /cardArtControllerFactory must be a function/],
    [{ mountBattlefield: null }, /mountBattlefield must be a function/],
  ]) {
    let mediaQueries = 0
    assert.throws(
      () => bootstrap({
        root: new FakeElement('div'),
        settingsRepository: createSettingsRepository({ storage: null }),
        matchMedia: () => {
          mediaQueries += 1
          return null
        },
        ...overrides,
      }),
      message,
    )
    assert.equal(mediaQueries, 0, 'invalid options fail before settings start')
  }
})

test('bootstrap enables Resume for restored and pre-populated runs', async (t) => {
  const previousDocument = globalThis.document
  globalThis.document = {
    createElement: (tagName) => new FakeElement(tagName),
    createElementNS: (_namespace, tagName) => new FakeElement(tagName),
  }
  t.after(() => {
    globalThis.document = previousDocument
  })

  const restoreResult = Object.freeze({ status: 'resumable' })
  const runController = {
    currentMatch: null,
    getSnapshot: () => Object.freeze({}),
    restore: async () => {
      runController.currentMatch = Object.freeze({ runId: 'restored-run' })
      return restoreResult
    },
    discardRecovery: async () => Object.freeze({ status: 'discarded' }),
    discardPendingRestore: () => undefined,
    setMatch: () => undefined,
    saveStable: async () => Object.freeze({ status: 'skipped' }),
    whenIdle: async () => undefined,
    subscribe: () => () => undefined,
    revealOrContinue: () => undefined,
    pause: () => undefined,
    resume: () => undefined,
    destroy: async () => undefined,
  }
  const app = bootstrap({
    root: new FakeElement('div'),
    runController,
    settingsRepository: createSettingsRepository({ storage: null }),
    matchMedia: null,
    pageLifecycleFactory: () => ({ destroy() {} }),
    mountBattlefield: () => undefined,
  })

  assert.equal(app.resumeAvailable, false)
  assert.equal(await app.ready, restoreResult)
  assert.equal(app.resumeAvailable, true)

  await app.destroy()

  const currentMatch = Object.freeze({ runId: 'current-run' })
  const currentRunController = {
    ...runController,
    currentMatch,
    getSnapshot: () => Object.freeze({ match: currentMatch }),
    restore: async () => assert.fail('A current run should not be restored'),
  }
  const currentRoot = new FakeElement('div')
  const currentApp = bootstrap({
    root: currentRoot,
    runController: currentRunController,
    settingsRepository: createSettingsRepository({ storage: null }),
    matchMedia: null,
    pageLifecycleFactory: () => ({ destroy() {} }),
    mountBattlefield: () => undefined,
  })

  assert.equal(currentApp.resumeAvailable, true)
  assert.equal(byAction(currentRoot, 'resume').disabled, false)
  assert.deepEqual(await currentApp.ready, { status: 'current' })

  await currentApp.destroy()
})

test('bootstrap does not refresh Resume after teardown', async (t) => {
  const previousDocument = globalThis.document
  globalThis.document = {
    createElement: (tagName) => new FakeElement(tagName),
    createElementNS: (_namespace, tagName) => new FakeElement(tagName),
  }
  t.after(() => {
    globalThis.document = previousDocument
  })

  let resolveRestore
  const restore = new Promise((resolve) => {
    resolveRestore = resolve
  })
  const restoreResult = Object.freeze({ status: 'resumable' })
  const runController = {
    currentMatch: null,
    getSnapshot: () => Object.freeze({}),
    restore: () => restore,
    discardRecovery: async () => Object.freeze({ status: 'discarded' }),
    discardPendingRestore: () => undefined,
    setMatch: () => undefined,
    saveStable: async () => Object.freeze({ status: 'skipped' }),
    whenIdle: async () => undefined,
    subscribe: () => () => undefined,
    revealOrContinue: () => undefined,
    pause: () => undefined,
    resume: () => undefined,
    destroy: async () => undefined,
  }
  const app = bootstrap({
    root: new FakeElement('div'),
    runController,
    settingsRepository: createSettingsRepository({ storage: null }),
    matchMedia: null,
    pageLifecycleFactory: () => ({ destroy() {} }),
    mountBattlefield: () => undefined,
  })

  await app.destroy()
  resolveRestore(restoreResult)
  assert.equal(await app.ready, restoreResult)
})

test('Start New wins races with pending restore results', async (t) => {
  const previousDocument = globalThis.document
  globalThis.document = {
    createElement: (tagName) => new FakeElement(tagName),
    createElementNS: (_namespace, tagName) => new FakeElement(tagName),
  }
  t.after(() => {
    globalThis.document = previousDocument
  })

  const restoreResults = [
    Object.freeze({ status: 'empty' }),
    Object.freeze({
      status: 'resumable',
      match: Object.freeze({ runId: 'old-run' }),
    }),
  ]
  for (const restoreResult of restoreResults) {
    let resolveRestore
    let discarded = false
    let currentMatch = null
    const restore = new Promise((resolve) => {
      resolveRestore = resolve
    })
    const runController = {
      get currentMatch() {
        return currentMatch
      },
      getSnapshot: () => Object.freeze({ match: currentMatch }),
      restore: () => restore.then((result) => {
        if (!discarded && result.status === 'resumable') currentMatch = result.match
        return result
      }),
      discardRecovery: async () => Object.freeze({ status: 'discarded' }),
      discardPendingRestore() {
        discarded = true
      },
      setMatch(match) {
        currentMatch = match
      },
      saveStable: async () => Object.freeze({ status: 'skipped' }),
      whenIdle: async () => undefined,
      subscribe: () => () => undefined,
      revealOrContinue: () => undefined,
      pause: () => undefined,
      resume: () => undefined,
      destroy: async () => undefined,
    }
    const root = new FakeElement('div')
    let confirmations = 0
    const app = bootstrap({
      root,
      runController,
      settingsRepository: createSettingsRepository({ storage: null }),
      matchMedia: null,
      pageLifecycleFactory: () => ({ destroy() {} }),
      mountBattlefield: () => undefined,
      confirmStartOver() {
        confirmations += 1
        return true
      },
    })

    byAction(root, 'start').dispatch('click')
    const newMatch = runController.currentMatch
    assert.equal(confirmations, 1)
    assert.equal(discarded, true)
    assert.equal(app.activeScreen, 'game')

    resolveRestore(restoreResult)
    assert.equal(await app.ready, restoreResult)
    assert.equal(runController.currentMatch, newMatch)
    assert.equal(app.resumeAvailable, true)

    await app.destroy()
  }
})

test('Main exposes recovery and discards quarantined data without enabling Resume', async (t) => {
  const previousDocument = globalThis.document
  globalThis.document = {
    createElement: (tagName) => new FakeElement(tagName),
    createElementNS: (_namespace, tagName) => new FakeElement(tagName),
  }
  t.after(() => {
    globalThis.document = previousDocument
  })

  for (const [reason, message] of [
    ['invalid-save', 'This saved run is invalid and must be discarded.'],
    [
      'incompatible-game-rules',
      'This saved run uses game rules from a different app version and must be discarded.',
    ],
  ]) {
    let discardCalls = 0
    const root = new FakeElement('div')
    const app = bootstrap({
      root,
      runRepository: {
        load: async () => ({ status: 'recovery-required', reason, message }),
        save: async () => assert.fail('Recovery discard should not save a run'),
        async discard() {
          discardCalls += 1
          return { status: 'discarded' }
        },
      },
      settingsRepository: createSettingsRepository({ storage: null }),
      matchMedia: null,
      pageLifecycleFactory: () => ({ destroy() {} }),
      mountBattlefield: () => undefined,
    })
    await app.ready

    const status = descendants(root).find(
      (element) => Object.hasOwn(element.dataset, 'mainStatus'),
    )
    const resume = byAction(root, 'resume')
    const discard = byAction(root, 'discard')
    assert.equal(app.resumeAvailable, false, reason)
    assert.equal(resume.disabled, true, reason)
    assert.equal(discard.hidden, false, reason)
    assert.equal(status.textContent, message)

    discard.dispatch('click')
    await waitFor(() => app.runSnapshot.restoreStatus === 'empty')
    assert.equal(discardCalls, 1, reason)
    assert.equal(app.resumeAvailable, false, reason)
    assert.equal(discard.hidden, true, reason)
    assert.equal(status.textContent, 'No saved game found.')
    await app.destroy()
  }
})

test('Game restart confirms replacement and tears down presentation before installing it', async (t) => {
  const previousDocument = globalThis.document
  globalThis.document = {
    createElement: (tagName) => new FakeElement(tagName),
    createElementNS: (_namespace, tagName) => new FakeElement(tagName),
  }
  t.after(() => {
    globalThis.document = previousDocument
  })

  const currentMatch = createMatch({
    runId: 'restart-current',
    seed: 1,
    ruleset: BASELINE_RULESET,
  })
  const replacement = createMatch({
    runId: 'restart-replacement',
    seed: 2,
    ruleset: NO_BURN_RULESET,
  })
  const controller = createRunController({
    repository: {
      load: async () => ({ status: 'empty' }),
      save: async () => ({
        status: 'saved',
        savedAt: '2026-09-23T01:10:00.000Z',
      }),
    },
    initialMatch: currentMatch,
  })
  const confirmations = [false, true]
  let confirmationCalls = 0
  let battlefieldMounts = 0
  let battlefieldTeardowns = 0
  const settingsRepository = createSettingsRepository({ storage: null })
  settingsRepository.setBurnEnabled(false)
  const root = new FakeElement('div')
  const app = bootstrap({
    root,
    runController: controller,
    settingsRepository,
    matchMedia: null,
    pageLifecycleFactory: () => ({ destroy() {} }),
    mountBattlefield: () => {
      battlefieldMounts += 1
      return () => {
        battlefieldTeardowns += 1
      }
    },
    confirmStartOver() {
      const result = confirmations[confirmationCalls]
      confirmationCalls += 1
      return result
    },
    newMatchFactory: ({ ruleset }) => {
      assert.equal(ruleset, NO_BURN_RULESET)
      return replacement
    },
  })
  byAction(root, 'resume').dispatch('click')
  byAction(root, 'pause').dispatch('click')
  await controller.whenIdle()
  await waitFor(() => byAction(root, 'restart').disabled === false)

  byAction(root, 'restart').dispatch('click')
  await waitFor(() => byAction(root, 'restart').disabled === false)
  assert.equal(app.activeScreen, 'game')
  assert.equal(controller.currentMatch.runId, currentMatch.runId)
  assert.equal(battlefieldTeardowns, 0)

  byAction(root, 'restart').dispatch('click')
  await waitFor(() => controller.currentMatch.runId === replacement.runId)
  assert.equal(app.activeScreen, 'game')
  assert.equal(confirmationCalls, 2)
  assert.deepEqual(controller.currentMatch.ruleset, NO_BURN_RULESET)
  assert.equal(battlefieldMounts, 2)
  assert.equal(battlefieldTeardowns, 1)
  await controller.whenIdle()
  await app.destroy()
})

test('bootstrap tears down every owner when Game presentation teardown fails', async (t) => {
  const previousDocument = globalThis.document
  globalThis.document = {
    createElement: (tagName) => new FakeElement(tagName),
    createElementNS: (_namespace, tagName) => new FakeElement(tagName),
  }
  t.after(() => {
    globalThis.document = previousDocument
  })

  let closeCalls = 0
  let lifecycleDestroyCalls = 0
  const app = bootstrap({
    root: new FakeElement('div'),
    runRepository: {
      load: async () => ({ status: 'empty' }),
      save: async () => assert.fail('Unexpected save'),
      close() {
        closeCalls += 1
      },
    },
    settingsRepository: createSettingsRepository({ storage: null }),
    matchMedia: null,
    pageLifecycleFactory: () => ({
      destroy() {
        lifecycleDestroyCalls += 1
      },
    }),
    mountBattlefield: () => () => {
      throw new Error('battlefield teardown failed')
    },
  })
  await app.ready
  app.navigate('game')

  await assert.rejects(app.destroy(), /battlefield teardown failed/)
  assert.equal(lifecycleDestroyCalls, 1)
  assert.equal(closeCalls, 1)
})
