import {
  CAMPAIGN_DECK_SIZE_LIMITS,
  CAMPAIGN_MEND_HEALTH_BY_TIER,
  getCampaignArchetype,
  getCampaignFight,
  getCampaignNodeEvent,
  getCampaignRestSite,
  getCampaignShop,
} from '../domain/campaign-content.js'
import {
  describeEncounterRule,
  getCampaignEncounterRule,
  getEncounterRule,
  getEncounterStake,
} from '../domain/campaign-encounter-rules.js'
import { applyJournalEntry, createJournalReplay } from '../domain/campaign-journal.js'
import {
  getCampaignEventOptions,
  getCampaignEventTargets,
  getCampaignRestOptions,
  getCampaignRestTargets,
  getCampaignRewardOffers,
  getCampaignRewardTargets,
  getCampaignShopOffers,
  getCampaignShopTargets,
} from '../domain/campaign-machine.js'
import {
  CAMPAIGN_MAP,
  CAMPAIGN_STAGE_COUNT,
  getCampaignMapNode,
  getCampaignNodeContent,
} from '../domain/campaign-map.js'
import { encounterTraitIds, getCampaignModifier } from '../domain/campaign-modifiers.js'
import { getCard } from '../domain/cards.js'
import { layoutCampaignMap } from './campaign-map-layout.js'

// Display-only text for Campaign overlays. Every value is derived from a validated,
// committed campaign snapshot; nothing here mutates state or draws RNG.

export function cardText(cardId) {
  const card = getCard(cardId)
  return `${card.rank}${card.suit}`
}

export function coinText(count) {
  return `${count} ${count === 1 ? 'coin' : 'coins'}`
}

function cardIdsByInstance(match) {
  return new Map(match.cards.map(({ instanceId, cardId }) => [instanceId, cardId]))
}

function deckSize(match) {
  return match.cards.filter(({ campaignOwner }) => campaignOwner === 'player').length
}

function heldCardText(match, cards = cardIdsByInstance(match)) {
  return match.hold === null ? 'Hold is empty' : `Held card: ${cardText(cards.get(match.hold))}`
}

function nodeName(nodeId) {
  return getCampaignNodeContent(getCampaignMapNode(nodeId)).name
}

const NODE_KIND_TEXT = Object.freeze({ shop: 'Shop', event: 'Event', rest: 'Rest' })
const FIGHT_TIER_TEXT = Object.freeze({ normal: 'Fight', elite: 'Elite fight', boss: 'Boss fight' })
const NODE_STATE_TEXT = Object.freeze({
  locked: 'Locked',
  available: 'Available',
  active: 'Current',
  completed: 'Completed',
  bypassed: 'Bypassed',
})

function nodeKindText(node) {
  return node.kind === 'fight'
    ? FIGHT_TIER_TEXT[getCampaignFight(node.contentId).tier]
    : NODE_KIND_TEXT[node.kind]
}

export function activeNodeId(match) {
  return match.route.nodes.find(({ state }) => state === 'active')?.id ?? null
}

// The stage of the active node, otherwise of the earliest available node. After victory
// no node is open and the whole route is complete.
export function routeStage(match) {
  const nodes = match.route.nodes.map(({ id, state }) => ({ ...getCampaignMapNode(id), state }))
  const active = nodes.find(({ state }) => state === 'active')
  if (active !== undefined) return active.stage
  const stages = nodes.filter(({ state }) => state === 'available').map(({ stage }) => stage)
  return stages.length === 0 ? CAMPAIGN_STAGE_COUNT : Math.min(...stages)
}

export function routeProgressText(match) {
  return `${routeStage(match)}/${CAMPAIGN_STAGE_COUNT}`
}

function lifetimeText(record, match) {
  if (record.lifetime === 'campaign') return 'Permanent'
  if (match.machineState === 'awaitingReward') return 'Ends when you choose a reward'
  return match.encounter === null
    ? 'Your next encounter, including retries'
    : 'This encounter, including retries'
}

export function activeModifierLines(match) {
  return match.activeModifiers.map((record) => {
    const modifier = getCampaignModifier(record.id)
    return `${modifier.name} (${lifetimeText(record, match)}): ${modifier.description}`
  })
}

const BLOCKER_TEXT = Object.freeze({
  sold: 'Sold.',
  unaffordable: 'Not enough coins.',
  'no-eligible-card': 'No card in your deck is eligible.',
  'deck-full': `Your deck is at its ${CAMPAIGN_DECK_SIZE_LIMITS.maximum}-card maximum.`,
  'deck-minimum': `Your deck is at its ${CAMPAIGN_DECK_SIZE_LIMITS.minimum}-card minimum.`,
  'copy-limit': 'You already own the most copies allowed.',
  'modifier-conflict': 'It clashes with a modifier you already have.',
  'modifier-unavailable': 'It cannot take effect in this run.',
  'health-too-low': 'You need more health than it costs.',
  'hold-empty': 'Your Hold is empty.',
})

export function blockerText(blocker) {
  return BLOCKER_TEXT[blocker]
}

function deckEditText(kind, cardId) {
  if (kind === 'add') {
    return {
      title: `New card: ${cardText(cardId)}`,
      detail: `Add ${cardText(cardId)} to your deck.`,
    }
  }
  if (kind === 'duplicate') {
    return { title: 'Duplicate a card', detail: 'Choose a card in your deck to copy.' }
  }
  if (kind === 'remove') {
    return { title: 'Remove a card', detail: 'Choose a card to remove from your deck.' }
  }
  return {
    title: `Replace a card with ${cardText(cardId)}`,
    detail: `Choose a card in your deck to swap for ${cardText(cardId)}.`,
  }
}

function modifierText(modifierId) {
  const modifier = getCampaignModifier(modifierId)
  return { title: `Modifier: ${modifier.name}`, detail: modifier.description }
}

function mendTitle(tier) {
  return tier === 'elite' ? 'Greater Mend' : 'Mend'
}

function offerText(match, offer) {
  if (offer.kind === 'modifier') return modifierText(offer.modifierId)
  if (offer.kind !== 'mend') return deckEditText(offer.kind, offer.cardId)
  const title = mendTitle(match.encounter.tier)
  return {
    title,
    detail: match.health < match.maxHealth
      ? `Restore ${CAMPAIGN_MEND_HEALTH_BY_TIER[match.encounter.tier]} health (now ${match.health}/${match.maxHealth}) and keep your deck unchanged.`
      : `Your health is full. Choose ${title} to keep your deck unchanged.`,
  }
}

// Names a fight that a race decided, with the player's wins first.
export function raceResultText(match) {
  const outcome = match.encounter?.outcome
  if (outcome?.reason !== 'raceTargetReached') return null
  const { player, opponent } = match.encounter.rule.wins
  return `${outcome.winner === 'player' ? 'Won' : 'Lost'} the race ${player}–${opponent}.`
}

function withRaceResult(match, text) {
  const race = raceResultText(match)
  return race === null ? text : `${race} ${text}`
}

export function rewardDraftView(match) {
  const { bounty } = getCampaignFight(match.encounter.id)
  return {
    description: withRaceResult(match, bounty > 0
      ? `Choose one reward before returning to the map. The ${match.encounter.name} bounty pays ${coinText(bounty)} when you choose.`
      : 'Choose one reward before returning to the map.'),
    offers: getCampaignRewardOffers(match).map((offer) => {
      const text = offerText(match, offer)
      return {
        offerId: offer.offerId,
        title: text.title,
        detail: offer.blocker === null ? text.detail : `${text.detail} ${blockerText(offer.blocker)}`,
        available: offer.blocker === null,
        reason: offer.blocker,
      }
    }),
    modifiers: activeModifierLines(match),
  }
}

const TARGET_HEADINGS = Object.freeze({
  duplicate: () => 'Choose a card to duplicate',
  remove: () => 'Choose a card to remove',
  replace: (cardId) => `Choose a card to replace with ${cardText(cardId)}`,
})

function targetView(match, heading, targets) {
  const totals = new Map()
  for (const { cardId } of targets) totals.set(cardId, (totals.get(cardId) ?? 0) + 1)
  const seen = new Map()
  return {
    heading,
    description: match.hold === null
      ? 'Choose one card from your campaign deck.'
      : 'Choose one card from your campaign deck. The held card cannot be chosen.',
    targets: targets.map(({ instanceId, cardId }) => {
      const copy = (seen.get(cardId) ?? 0) + 1
      seen.set(cardId, copy)
      return {
        instanceId,
        label: totals.get(cardId) > 1 ? `${cardText(cardId)} · copy ${copy}` : cardText(cardId),
      }
    }),
  }
}

export function rewardTargetView(match, offerId) {
  const offer = match.pendingReward.offers.find((candidate) => candidate.offerId === offerId)
  return targetView(
    match,
    TARGET_HEADINGS[offer.kind](offer.cardId),
    getCampaignRewardTargets(match, offerId),
  )
}

function shopItemText(item) {
  const text = item.kind === 'modifier'
    ? modifierText(item.modifierId)
    : deckEditText(item.kind, item.cardId)
  return { title: `${text.title} · ${coinText(item.price)}`, detail: text.detail }
}

export function shopView(match) {
  const shop = getCampaignShop(getCampaignMapNode(match.shop.nodeId).contentId)
  const offers = getCampaignShopOffers(match)
  return {
    title: shop.name,
    description: `${shop.description} You have ${coinText(match.currency)}.`,
    soldOut: offers.every(({ sold }) => sold),
    items: offers.map((item) => {
      const text = shopItemText(item)
      return {
        itemId: item.itemId,
        title: text.title,
        detail: item.blocker === null ? text.detail : `${text.detail} ${blockerText(item.blocker)}`,
        available: item.blocker === null,
        reason: item.blocker,
      }
    }),
    modifiers: activeModifierLines(match),
  }
}

export function shopTargetView(match, itemId) {
  const item = match.shop.items.find((candidate) => candidate.itemId === itemId)
  const view = targetView(
    match,
    TARGET_HEADINGS[item.kind](item.cardId),
    getCampaignShopTargets(match, itemId),
  )
  return { ...view, description: `${view.description} It costs ${coinText(item.price)}.` }
}

function capitalize(text) {
  return `${text.charAt(0).toUpperCase()}${text.slice(1)}`
}

function eventOptionText(option, match, cards) {
  const costs = []
  const gains = []
  if (option.healthCost > 0) costs.push(`lose ${option.healthCost} health`)
  if (option.coinCost > 0) costs.push(`pay ${coinText(option.coinCost)}`)
  if (option.surrenderHold) {
    costs.push(match.hold === null
      ? 'surrender the held card'
      : `surrender the held card (${cardText(cards.get(match.hold))})`)
  }
  if (option.deckEdit?.kind === 'remove') costs.push('remove a chosen card')
  if (option.deckEdit?.kind === 'add') gains.push(`add ${cardText(option.deckEdit.cardId)}`)
  if (option.deckEdit?.kind === 'duplicate') gains.push('duplicate a chosen card')
  if (option.deckEdit?.kind === 'replace') {
    gains.push(`replace a chosen card with ${cardText(option.deckEdit.cardId)}`)
  }
  if (option.modifierId !== null) gains.push(`gain ${getCampaignModifier(option.modifierId).name}`)
  if (option.healthGain > 0) gains.push(`restore ${option.healthGain} health`)
  if (option.coinGain > 0) gains.push(`gain ${coinText(option.coinGain)}`)
  if (costs.length === 0 && gains.length === 0) return 'Leave without changing anything.'
  return `${capitalize(costs.join(', ') || 'no cost')} → ${gains.join(', ') || 'nothing'}.`
}

function expeditionSummary(match, cards = cardIdsByInstance(match)) {
  return [
    `Health ${match.health}/${match.maxHealth}`,
    `Coins ${match.currency}`,
    `Deck ${deckSize(match)} cards`,
    heldCardText(match, cards),
  ]
}

// Event and rest options share one rendering; only the text of each option differs.
function nodeOptionViews(options, textFor) {
  return options.map((option) => {
    const text = textFor(option)
    return {
      optionId: option.optionId,
      title: option.label,
      detail: option.blocker === null ? text : `${text} ${blockerText(option.blocker)}`,
      available: option.blocker === null,
      reason: option.blocker,
      needsTarget: option.deckEdit !== null
        && TARGET_HEADINGS[option.deckEdit.kind] !== undefined,
      surrenderHold: option.surrenderHold,
    }
  })
}

function nodeOptionTargetView(match, options, optionId, targets) {
  const option = options.find((candidate) => candidate.optionId === optionId)
  return targetView(
    match,
    TARGET_HEADINGS[option.deckEdit.kind](option.deckEdit.cardId),
    targets,
  )
}

export function eventView(match) {
  const event = getCampaignNodeEvent(match.nodeEvent.eventId)
  const cards = cardIdsByInstance(match)
  return {
    title: event.name,
    description: event.description,
    summary: expeditionSummary(match, cards),
    options: nodeOptionViews(
      getCampaignEventOptions(match),
      (option) => eventOptionText(option, match, cards),
    ),
    modifiers: activeModifierLines(match),
  }
}

export function eventTargetView(match, optionId) {
  return nodeOptionTargetView(
    match,
    getCampaignEventOptions(match),
    optionId,
    getCampaignEventTargets(match, optionId),
  )
}

// Rest options cost nothing: each restores health or edits the deck. Resting at full
// health is allowed and changes nothing, which the option says as Mend does.
function restOptionText(option, match) {
  if (option.healthGain > 0) {
    return match.health < match.maxHealth
      ? `Restore ${option.healthGain} health (now ${match.health}/${match.maxHealth}).`
      : 'Your health is full. Resting here restores nothing.'
  }
  if (option.deckEdit !== null) {
    return deckEditText(option.deckEdit.kind, option.deckEdit.cardId).detail
  }
  return 'Leave without changing anything.'
}

export function restView(match) {
  const site = getCampaignRestSite(match.restSite.siteId)
  return {
    title: site.name,
    description: site.description,
    summary: expeditionSummary(match),
    options: nodeOptionViews(
      getCampaignRestOptions(match),
      (option) => restOptionText(option, match),
    ),
    modifiers: activeModifierLines(match),
  }
}

export function restTargetView(match, optionId) {
  return nodeOptionTargetView(
    match,
    getCampaignRestOptions(match),
    optionId,
    getCampaignRestTargets(match, optionId),
  )
}

function traitText(traitId) {
  const trait = getCampaignModifier(traitId)
  return `${trait.name}: ${trait.description}`
}

const FIGHT_REWARD_TEXT = Object.freeze({
  normal: null,
  elite: 'Elite reward: a high card or Greater Mend.',
  boss: 'Defeat to complete the expedition.',
})

// The archetype, damage, and bounty, then the node state, the reward tier, the fight's
// encounter rule, and every trait that applies under this run's rules.
function fightDetail(fight, match, kind, state, nodeId) {
  const bounty = fight.bounty > 0 ? ` · ${fight.bounty}-coin bounty` : ''
  const summary = `${kind} · ${getCampaignArchetype(fight.archetypeId).name} archetype · ${fight.damage} damage on a loss${bounty} · ${state}`
  const { ruleId } = match.encounterRules.find((entry) => entry.nodeId === nodeId)
  const notes = [
    FIGHT_REWARD_TEXT[fight.tier],
    `Rule: ${getCampaignEncounterRule(ruleId).name}.`,
    ...encounterTraitIds(fight, match.ruleset).map(traitText),
  ].filter((note) => note !== null)
  return `${summary}. ${notes.join(' ')}`
}

const ROUTE_MAP_LAYOUT = layoutCampaignMap(CAMPAIGN_MAP)
const VISITED_NODE_STATES = new Set(['active', 'completed'])

// Where the player stands between nodes: the active node, otherwise the last completed one.
function currentRouteNodeId(match) {
  return activeNodeId(match)
    ?? match.route.nodes.filter(({ state }) => state === 'completed').at(-1)?.id
    ?? null
}

// Travelled links join consecutive visited nodes, open links lead from the current node to
// an available one, and ahead links join nodes that are neither visited nor bypassed.
function routeLinkState(from, to, states, currentId) {
  const visited = (id) => VISITED_NODE_STATES.has(states.get(id))
  if (visited(from) && visited(to)) {
    const [fromStage, toStage] = [from, to].map((id) => getCampaignMapNode(id).stage)
    const skipsVisit = [...states].some(([id, state]) => {
      const { stage } = getCampaignMapNode(id)
      return VISITED_NODE_STATES.has(state) && stage > fromStage && stage < toStage
    })
    return skipsVisit ? 'closed' : 'travelled'
  }
  if (from === currentId && states.get(to) === 'available') return 'open'
  const untouched = (id) => !visited(id) && states.get(id) !== 'bypassed'
  return untouched(from) && untouched(to) ? 'ahead' : 'closed'
}

function routeNodeLabel({ name, stage, state, current }, kind) {
  if (state === 'available') return `Travel to ${name} (Stage ${stage} · ${kind})`
  const here = current ? ' · You are here' : ''
  return `${name} (Stage ${stage} · ${kind} · ${NODE_STATE_TEXT[state]}${here})`
}

export function routeMapView(match) {
  const states = new Map(match.route.nodes.map(({ id, state }) => [id, state]))
  const currentId = currentRouteNodeId(match)
  return {
    title: `Route map · Stage ${routeProgressText(match)}`,
    description: 'Choose your next stop. Paths you leave behind close for this run.',
    summary: expeditionSummary(match),
    mapId: match.route.mapId,
    // Changes with every route choice, so presentation can reset what it shows per boundary.
    boundaryKey: `${match.runId}:${match.journal.length}`,
    layout: ROUTE_MAP_LAYOUT,
    nodes: match.route.nodes.map(({ id, state }) => {
      const node = getCampaignMapNode(id)
      const content = getCampaignNodeContent(node)
      const kind = nodeKindText(node)
      const view = {
        nodeId: id,
        title: `Stage ${node.stage} · ${content.name}`,
        detail: node.kind === 'fight'
          ? fightDetail(content, match, kind, NODE_STATE_TEXT[state], id)
          : `${kind} · ${NODE_STATE_TEXT[state]}`,
        state,
        available: state === 'available',
        kind: node.kind,
        tier: node.kind === 'fight' ? content.tier : null,
        name: content.name,
        stage: node.stage,
        current: id === currentId,
      }
      return { ...view, label: routeNodeLabel(view, kind) }
    }),
    links: ROUTE_MAP_LAYOUT.links.map(({ from, to }) => ({
      from,
      to,
      state: routeLinkState(from, to, states, currentId),
    })),
    modifiers: activeModifierLines(match),
  }
}

function deckEditLogText(kind, cardId, targetCardId) {
  if (kind === 'add') return `added ${cardText(cardId)}`
  if (kind === 'duplicate') return `duplicated ${cardText(targetCardId)}`
  if (kind === 'remove') return `removed ${cardText(targetCardId)}`
  return `replaced ${cardText(targetCardId)} with ${cardText(cardId)}`
}

function rewardLogText(entry, targetCardId, fight) {
  if (entry.kind === 'modifier') return `gained ${getCampaignModifier(entry.modifierId).name}`
  if (entry.kind === 'mend') return `chose ${mendTitle(fight.tier)}`
  return deckEditLogText(entry.kind, entry.cardId, targetCardId)
}

function restLogText(option, targetCardId, healed) {
  if (option.deckEdit !== null) {
    return deckEditLogText(option.deckEdit.kind, option.deckEdit.cardId, targetCardId)
  }
  if (option.healthGain > 0) {
    return healed > 0 ? `rested and restored ${healed} health` : 'rested at full health'
  }
  return 'walked on'
}

// `healed` is the health the entry restored, which the rest line reports.
function journalLine(entry, targetCardId, healed) {
  const node = getCampaignMapNode(entry.nodeId)
  const name = nodeName(entry.nodeId)
  if (entry.type === 'route') return `Stage ${node.stage}: entered ${name}`
  if (entry.type === 'retry') return `${name}: retried the encounter`
  if (entry.type === 'leaveShop') return `${name}: left the shop`
  if (entry.type === 'reward') {
    const fight = getCampaignNodeContent(node)
    const paid = fight.bounty > 0 ? ` and collected ${coinText(fight.bounty)}` : ''
    return `${name}: ${rewardLogText(entry, targetCardId, fight)}${paid}`
  }
  if (entry.type === 'rest') {
    const option = getCampaignRestSite(node.contentId).options
      .find(({ id }) => id === entry.optionId)
    return `${name}: ${restLogText(option, targetCardId, healed)}`
  }
  if (entry.type === 'purchase') {
    const bought = entry.kind === 'modifier'
      ? `bought ${getCampaignModifier(entry.modifierId).name}`
      : deckEditLogText(entry.kind, entry.cardId, targetCardId)
    return `${name}: ${bought} for ${coinText(entry.price)}`
  }
  const option = getCampaignNodeEvent(node.contentId).options
    .find(({ id }) => id === entry.optionId)
  const target = targetCardId === null ? '' : ` (${cardText(targetCardId)})`
  return `${name}: ${option.label}${target}`
}

// Replays the validated journal only to name each decision's target card and the health
// each rest restored.
export function expeditionLogLines(match) {
  const replay = createJournalReplay({ seed: match.rng.seed, ruleset: match.ruleset })
  return match.journal.map((entry, index) => {
    const target = replay.playerCards.find(({ instanceId }) => (
      instanceId === entry.targetInstanceId
    ))
    const healthBefore = replay.health
    applyJournalEntry(replay, entry, index)
    return journalLine(entry, target?.cardId ?? null, replay.health - healthBefore)
  })
}

function routeLines(match) {
  return match.route.nodes.map(({ id, state }) => {
    const node = getCampaignMapNode(id)
    return `Stage ${node.stage} · ${nodeName(id)} (${nodeKindText(node)}): ${NODE_STATE_TEXT[state]}`
  })
}

// The opponent traits of the current encounter. Only elite fights carry traits.
export function encounterTraitLines(match) {
  return (match.encounter?.traitIds ?? []).map(traitText)
}

const RULE_START_TEXT = Object.freeze({
  either: 'once either side replays its own cards',
  both: 'once both sides replay their own cards',
})

function ruleEffectText({ effect, parameter }) {
  if (effect === 'race') {
    return `the first to win ${parameter} ${parameter === 1 ? 'clash' : 'clashes'} wins the fight`
  }
  if (effect === 'stakes') {
    const schedule = [0, 1, 2, 3].map((clashes) => parameter ** clashes - 1)
    return `each clash stakes ${schedule.join(', ')}… face-down cards a side, matched to the shorter side`
  }
  return `the loser of each clash burns its next ${parameter === 1 ? 'card' : `${parameter} cards`}`
}

// The current fight's rule as it plays at the fight's tier.
export function encounterRuleText(match) {
  const rule = getEncounterRule(match.encounter)
  return `${rule.name}: ${RULE_START_TEXT[rule.start]}, ${ruleEffectText(rule)}.`
}

// The HUD Stage metric once the encounter's rule is active, or null until then.
export function encounterStageText(encounter) {
  const rule = describeEncounterRule(encounter)
  if (!rule.active) return null
  if (rule.effect === 'race') {
    return `Race ${rule.wins.player}–${rule.wins.opponent} of ${rule.target}`
  }
  return rule.effect === 'stakes' ? `Stake ${rule.stake} each` : `Attrition ${rule.attritionCards}`
}

// The coming Double or nothing stake at a Hold decision, once either reveal would stake a
// card. A normal reveal takes the prepared candidate from the player's supply, and a Hold
// reveal leaves it there. Capturing into an empty Hold first takes one more card.
export function holdStakeView(match, { capturing = false } = {}) {
  const taken = capturing && match.hold === null ? 1 : 0
  const normal = getEncounterStake(match.encounter, { player: taken + 1, opponent: 1 })
  const hold = capturing || match.hold !== null
    ? getEncounterStake(match.encounter, { player: taken, opponent: 1 })
    : normal
  if (normal === 0 && hold === 0) return null
  return {
    title: getEncounterRule(match.encounter).name,
    lines: [hold === normal ? `Stake ${normal} each` : `Stake ${normal} each (${hold} with Hold)`],
  }
}

export function campaignInspectView(match) {
  return {
    summary: [
      `Health ${match.health}/${match.maxHealth}`,
      `Stage ${routeProgressText(match)}`,
      `Coins ${match.currency}`,
      `Deck ${deckSize(match)} cards`,
      heldCardText(match),
    ],
    route: routeLines(match),
    modifiers: activeModifierLines(match),
    rule: match.encounter === null ? [] : [encounterRuleText(match)],
    traits: encounterTraitLines(match),
    log: expeditionLogLines(match),
  }
}

// Notes for the encounter's traits that narrow which cards Hold can capture.
export function holdCaptureNotes(match) {
  return (match.encounter?.traitIds ?? [])
    .map(getCampaignModifier)
    .filter(({ effect }) => effect.type === 'capture-ranks')
    .map(({ name, effect }) => `${name}: Hold can capture only a ${effect.ranks[0]}–${effect.ranks.at(-1)}`)
}

// The nodes the run entered, in route order, for the end-of-campaign summary.
export function routeSummaryText(match) {
  const visited = match.route.nodes
    .filter(({ state }) => state === 'completed' || state === 'active')
    .map(({ id }) => nodeName(id))
  return `Route: ${visited.join(' → ')}. Coins ${match.currency} · Deck ${deckSize(match)} cards.`
}

export function informedChoiceLines(match) {
  const cards = cardIdsByInstance(match)
  const { candidate, opponentCandidate } = match.holdChoice
  return [
    opponentCandidate === null
      ? 'The opponent has no card to reveal.'
      : `Opponent's next card: ${cardText(cards.get(opponentCandidate))}`,
    candidate === null
      ? 'Your prepared pile is empty.'
      : `Your next card: ${cardText(cards.get(candidate))}`,
    `${heldCardText(match, cards)}.`,
  ]
}
