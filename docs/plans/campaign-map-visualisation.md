# Campaign map visualisation (plan)

**Status:** next, before 21.5, as three stacked pull requests. Presentation only: rules, saves,
events and simulations don't change. Measured evidence goes in the pull requests, as the
[plan lifecycle](../ROADMAP.md#plan-lifecycle) requires.

## Goal

The route-map overlay draws the expedition as a map: a background, every node at its stage, and
the links between them. The text list of stops goes away. At a glance the player sees the path
taken, the stops on offer and what lies ahead. One tap on an open stop travels there; a tap on
any other stop shows its detail.

## Decisions

- One tap commits an open stop. There's no select-then-Travel step. A route still commits only
  from a saved boundary, through the guarded `chooseRoute`.
- The background is procedural. No raster art.
- Active modifiers leave the route map. Run details already lists them.
- Run details keeps its text "Route" lines and doesn't show the map.
- The map ships before 21.5, so generated maps reuse its layout and browser checks.

## Scope

- **In:** a pure map layout, a DOM and inline-SVG map component, the procedural background,
  node and link styles, one-tap travel and inspection, the map's overlay layout, and test,
  harness and doc updates.
- **Out:**
  - The domain map (`campaign-map.js`), rules, RNG, saves and events.
  - The Run details "Route" lines and the end summary's route text, which stay text.
  - Raster map art, animation, a map outside `awaitingRoute`, and arrow-key navigation (21.6).

## Today

- `routeMapView` (`src/ui/campaign-view.js`) returns the title ("Route map · Stage 2/7"), the
  description, the Expedition lines, one `{nodeId, title, detail, state, available}` per node in
  map order, and the active modifiers.
- The `route-map` branch of `createCampaignOverlay` (`src/ui/overlays.js`) lists every node with
  `appendChoice`. Available nodes are buttons that commit on click, and the rest are text.
  "Expedition" and "Active modifiers" sections follow.
- `handleChooseRoute` (`src/ui/hud.js`) commits `chooseRoute({nodeId, step})` from a saved
  boundary. `setMode` rebuilds the panel on every HUD render, which drops focus and scroll.

## Rendering

The map is DOM and inline SVG inside the Campaign overlay, in `src/ui`. A decorative `<svg>`
with `aria-hidden="true"` draws the background and the links. Each node is a native `<button>`
positioned over it. Rejected alternatives:

- The Three.js battlefield. It renders cards, a lost WebGL context would hide a decision, and
  the buttons would need a parallel accessible layer.
- Canvas 2D. It needs DPR handling, hit testing and its own accessible layer.

The change adds no dependency, raster asset or runtime fetch, and the service worker's caching
rules don't change. The rebuilt JS and CSS still change the precached shell and its revision, so
validation includes an update from the previous build and an offline reload.

## Layout (`src/ui/campaign-map-layout.js`)

`layoutCampaignMap(map)` is pure and deterministic. It accepts any map `validateCampaignMap`
accepts: 1–16 nodes, any number per stage, and links that skip stages, so the 21.5 generated
maps reuse it. It returns frozen data:

- `stageCount`, `maxLanes`, `stages` (`{stage, along}`), and per node
  `{id, stage, lane, laneCount, along, across}`:
  - `along` runs from 0 at the first stage to 1 at the last, in even steps over the stages that
    hold nodes (0.5 with one stage). Gaps in stage numbers take no room, and each stage keeps
    its own number for its label.
  - `across = (lane + 0.5 + (maxLanes - laneCount) / 2) / maxLanes`. Neighbouring lanes are
    always one lane width apart, and every stage is centred.
  - Lanes follow map order within a stage. Map order keys shop stock and encounter rules
    ([CAMPAIGN.md](../CAMPAIGN.md) §9), so the layout never reorders the map.
- `links`: one `{from, to}` per `next` entry, in map order, with SVG path data for both
  orientations in a 1000×1000 box. A link chains one cubic per stage gap between node centres,
  and each cubic turns mid-gap, so a steep link clears the nodes beside its ends. A link that
  skips stages passes each skipped stage level, in the nearest gap between or beside its nodes,
  so it never crosses a button it skips.
- `stars`: 30 decoration points from an FNV-1a hash of the map ID. The layout never uses
  `Math.random` or a campaign RNG stream.

CSS picks the orientation, with no resize listener:

- In a portrait viewport (`@media (orientation: portrait)`) the route runs upward, with the start
  at the bottom and the boss at the top. In landscape it runs left to right.
- Each node gets `--along` and `--across`, and CSS turns them into `left` and `top`.
- The link SVG holds one group per orientation, and CSS shows one. It uses
  `preserveAspectRatio="none"` over the node box and `vector-effect: non-scaling-stroke`, so the
  curves meet the node centres and the strokes keep their width.

Size and scroll: the plane, a sized `div` holding the SVG and nodes, fills the map viewport. It
keeps at least 64 px per stage along the route, 56 px per lane across it, and a 36 px margin. A
bigger plane scrolls along that axis, in practice only on portrait phones. When the map opens at
a new boundary, the viewport sets its own `scrollTop` and `scrollLeft` to centre the first open
stop; it never scrolls the page, and inspecting doesn't scroll.

## Look

The palette reuses `TAROT_COLORS` (`src/presentation/themes/tarot-composition.js`): night
`#28204f`, parchment `#f2e6c9` and gold `#d7bb72`, plus the overlay panel's `rgb(25 17 52)`, as
CSS custom properties.

- **Background:** a night-sky chart. CSS draws a radial gradient and a vignette. The SVG adds
  faint alternating stage bands and the hashed stars. Roman stage numerals (I–VII today) sit at
  the edge of each band.
- **Nodes:** 48 px round buttons (44 px minimum), with an original glyph for each kind and tier:
  fight, elite, boss, shop, event and rest. No icon font.
- **Node states**, each with a shape cue as well as a colour:
  - available: a gold ring, a static glow and the stop's name beneath
  - inspected: a thick parchment ring
  - current, the last completed node: a "You are here" token
  - completed: a check; locked: dimmed and dashed; bypassed: dimmed and crossed
- **Link states**, set in the view model:
  - travelled, between consecutive visited nodes: solid gold
  - open, from the current node to an available one: dashed gold
  - ahead, between nodes that are neither visited nor bypassed: faint dotted parchment
  - closed, every other link: very faint
- Nothing animates, so reduced motion needs no special case.

## View model (`routeMapView`)

`routeMapView(match)` keeps `title`, `description`, `summary` and each node's `nodeId`, `title`,
`detail` (same wording), `state` and `available`. It adds:

- `mapId`, and `boundaryKey` (`<runId>:<journal length>`), which changes with every route choice
- per node: `kind`; `tier` (`normal`, `elite` or `boss`, or null); `name`; `stage`; `current`;
  and `label`, the accessible name:
  - open: "Travel to Crossroads Shrine (Stage 2 · Event)"
  - others: "Royal Court (Stage 3 · Fight · Locked)", ending "· You are here" when current
- `links: [{from, to, state}]`, and `layout`, computed once per map

Layer 3 drops `modifiers` and changes the description to "Choose a glowing stop to travel there.
Choose any other stop to read about it." The summary renders as one line: "Health 3/5 · Coins 0
· Deck 26 cards · Hold is empty".

## Overlay

`createCampaignMap({onChooseRoute})`, in the new `src/ui/campaign-map.js`, returns
`{element, update(view, {enabled})}`:

- It builds the map once per map, and again only when the map ID, the layout or a node's ID,
  kind, tier or name changes, so a map that keeps its ID but changes never shows stale stops.
  Other updates change attributes, classes and text in place, keyed by node ID, so focus and
  scroll survive save-status renders.
- The DOM is `div.campaign-map[data-campaign-map]` > a scroll viewport > the plane, which holds
  the SVG, the stage numerals and `ol.campaign-map__nodes`, with one `li` per node in map order.
  Each `li` holds `button.campaign-map__node[data-route-node][data-state][data-kind]`, named by
  `aria-label`, and its hidden detail `p#campaign-route-<id>-detail`.
- A click on an open node calls `onChooseRoute(nodeId)`. Open nodes are disabled while busy or
  unsaved. A click on any other node toggles it as the inspected stop, which resets when
  `boundaryKey` changes. Inspection is UI state and is never saved.
- A panel under the map shows the summary line, the inspected stop's title and detail, then each
  open stop's title and detail. Panel entries aren't controls, so there's one way to commit.

`createCampaignOverlay` mounts the map in its own host beside `choiceHost` and hides it in other
modes. It sets `data-campaign-mode` on the overlay so CSS can widen the panel. It gains no
callback, and `hud.js` doesn't change: `handleChooseRoute` keeps its guards. The text route
list goes, with the `asButton` branch of `appendChoice` and `.campaign-offer__title`, which only
it uses, and the route map's Expedition and Active modifiers sections.

## CSS and screen budget

- In route-map mode the panel widens to `min(100%, 60rem)` and lays out as header, map and
  footer. The footer holds the stop panel, then Run details and Main Menu side by side.
- In landscape the map sits left and a 16rem column holds the stop panel and the actions.
- At 320×480 the map viewport shows at least two stages, and the stop panel scrolls. At 844×390
  the whole route fits without scrolling.
- `.campaign-map[hidden]` gets `display: none`, and `.campaign-map__node` gets `min-width` and
  `min-height` of 44px. The global 3 px focus outline applies.

## Accessibility

- Nodes are native buttons in map order, so Tab follows the route stage by stage.
  `aria-describedby` gives the full detail: archetype, damage, bounty, rule and traits.
- Visible text inside a node is `aria-hidden`, and the label contains it.
- `aria-pressed` marks the inspected node, and `aria-current="location"` the current one.
- The status region keeps its polite, atomic save announcements.
- Nothing depends on colour, hover or a gesture, and scrolling is native.

## Versions and compatibility

None. No save schema, ruleset, `gameRulesVersion` or `eventVersion` changes, and both simulation
fixtures stay byte-identical. Saved route boundaries open on the new map.

## Tests

- **Layout** (new `tests/unit/campaign-map-layout.test.js`): `expedition-v2` positions and its
  21 links in map order; deterministic, frozen output; a 1-node map, a 16-node map, a 5-lane
  stage, and gaps in stage numbers; links that clear the buttons beside their ends and those
  they skip; path data and stars inside the box.
- **View model** (`hud.test.js`): kinds, tiers, names, labels, `current`, `boundaryKey`, and link
  states at the start, mid-route and after a branch closes.
- **HUD** (`hud.test.js`):
  - The route-map test checks one button per node in map order, labels, kinds, and unchanged
    detail texts through `aria-describedby`. One tap commits `chooseRoute({nodeId, step})`.
  - A tap on a locked node shows its detail without committing. Unsaved and busy boundaries
    disable open nodes but allow inspection. Renders keep the same node elements.
  - `routeButtons()` returns open nodes. Direct `createCampaignOverlay` calls don't change.
- **Fakes:** `createElementNS` beside `createElement` in the fake documents of `hud.test.js`,
  `bootstrap.test.js` and `tests/fixtures/expedition-shell.js`. The component guards `style` and
  scrolling, so fake elements need nothing more.
- **Fixtures and integration:** `expedition-shell.js`, the 21.3 and 21.4 flows and
  `bootstrap.test.js` read open stops from `[data-route-node][data-state="available"]`.
- **Accessibility baseline:** the 44 px rule for `.campaign-map__node`.
- **Browser harnesses** (21.1–21.4): route rows read state, label and detail through
  `aria-describedby`. New checks: the map has an SVG and one button per node, every node is at
  least 44×44 px, and the first open stop is inside the map viewport on entry.
- **Text-only browser check** at 320×480 and 844×390, DPR 3: the battlefield canvas in `#app`,
  the map with 12 node buttons, one tap commits a route, and no console errors.
- **Update and offline check:** serve the previous build's `dist` with a plain static server, then
  this build's. The update notice offers the new shell and Update now reloads onto it. With the
  server stopped, the reloaded app still opens the map, and one tap starts a fight.

## Docs

- [CAMPAIGN.md](../CAMPAIGN.md) §6: the route map, one-tap travel, inspection, node and link
  states, and modifiers in Run details. §5's "the route map names each fight's rule" stays true.
- [ARCHITECTURE.md](../ARCHITECTURE.md) §6: a "Campaign route map" subsection covering DOM and
  SVG, the pure layout, CSS orientation and no WebGL; §8: map node targets.
- README: the harness descriptions that change. [ROADMAP.md](../ROADMAP.md): the status row.

## Delivery

Three stacked pull requests, each keeping `npm test` green:

1. This plan and the ROADMAP row.
2. The layout module and the view-model additions, with their tests. Nothing visible changes.
3. The map component, overlay, CSS, test, fixture and harness updates, and the docs. It
   completes the plan lifecycle.

## Acceptance

- In `awaitingRoute` the overlay draws the map, with its background, 12 nodes on 7 stages and 21
  links, and no text list of stops. The start is at the bottom in portrait and on the left in
  landscape.
- Every node shows its kind and state, and travelled, open, ahead and closed links look
  different, without relying on colour.
- Any node can be inspected with its full detail, including each fight's rule and traits.
- One tap commits only an open node, from a saved boundary, through the guarded `chooseRoute`.
- At 320×480 and 844×390 every control is at least 44×44 px, and the first open stop is in view
  on entry.
- `npm test` and `npm run build` pass, and both simulation fixtures are byte-identical.
- The text-only browser check passes with no console errors.
- After an update from the previous build, the new shell works offline: the map opens and one tap
  starts a fight.
