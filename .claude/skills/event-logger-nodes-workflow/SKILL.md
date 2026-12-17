---
name: event-logger-nodes-workflow
description: Implement and ship a change in newspack-event-logger-nodes, the application on the substrate. Use when adding a job handler on `newspack_nodes/job_handlers`, a command on `Performance_CI_Node`, `Rules_CI_Node` or `Discovery_CI_Node`, an MCP tool, a `Settings_Schema` field, a `wp nodes` command under `includes/cli/`, a React tree under `src/`, a topology or an application Node, or when changing `Log_Manager`, the ruleset or the profiler drop-in.
argument-hint: "[handler / command / dashboard / node]"
---

# Event Logger Nodes Workflow

The application built on the newspack-nodes runtime. For substrate changes (Node, Router, Topic, Partition, Worker, Fleet, REPL, Tee, Tail, Consumer), use the `nodes-workflow` skill in newspack-nodes instead.

`docs/architecture-decisions.md` carries the architecture decisions and AGENTS.md the key files; this skill is the procedural companion.

## When to Use

- Adding or changing a job handler (anything filtered onto `newspack_nodes/job_handlers` or `newspack_nodes/remote_job_handlers`)
- Adding a command to one of the three service CIs (`App\Performance_CI_Node`, `App\Rules_CI_Node`, `App\Discovery_CI_Node`)
- Adding or changing a config field in `Settings_Schema`
- Exposing an existing command to agents as an MCP tool (`App\MCP_Controller`)
- Adding a `wp nodes` command under `includes/cli/`
- Touching the React dashboards (any tree under `src/`)
- Adding an application Node subclass (a `Request_Builder_Node`-style processor)
- Modifying topology files under `topologies/`
- Touching the profiler drop-in, `mu-plugins/00-newspack-profiler.php`
- Changing `Log_Manager`, `App\Core` (the hook, outbound-HTTP and query instrumentation), `Flame_Builder_Node`, `Stats_Builder_Node`, `App\Stats_Query`, `Job_Router_Node`, `Remote_Job_Rewrite_Node`, `Discovery_Collector_Node`, `Auto_Tuner_Node`, `Reqgrep_Core`, the brief pair behind the `ask` command (`App\Findings` / `App\Ask_Assembler`), or the ruleset trio (`Rule` / `Rule_Set` / `Rule_Matcher`)

## Phases

### Phase 0: Build once

The substrate checkout must sit at `../newspack-nodes`. `scripts/build.mjs` resolves every `@newspack-nodes/*` alias through it (via the substrate's `src/build-kit/alias-map.cjs`), and jest resolves the same map, so a missing sibling fails the build by name rather than deep inside esbuild.

```bash
composer install   # PHP classmap autoloader; its post-install also sets core.hooksPath
npm install        # esbuild, jest, eslint
npm run build      # compile the six bundles into build/
```

`npm run build` is esbuild through `scripts/build.mjs`, not wp-scripts.

### Phase 1: Confirm the layer

Application code may know about requests, jobs, flames, hubs, spokes and dashboards. The test: would a consumer of newspack-nodes that is not the event logger ever want this? If it would, the change belongs in the substrate; if not, it belongs here.

### Phase 2: Implement

#### Adding a job handler

1. Define the callable. `Job_Worker_Node` handles per-job try/catch; don't wrap.
2. Filter onto the right list (a handler can register on either or both):
   - `newspack_nodes/job_handlers` — dispatched for `k:"job"` entries on every node's own `Job_Worker_Node`. Use when the work runs locally on the node that produced the entry.
   - `newspack_nodes/remote_job_handlers` — dispatched on the hub for `k:"remote_job"` entries, the rewritten product of spoke-aggregated `k:"job"` lines. Use when the work runs centrally on the hub after aggregation.

   Register under both when local and aggregated copies need the same name but different logic — say, a local handler that runs unconditionally beside a hub handler that filters by a per-entry attribute.
3. Validate inputs at the handler boundary. The substrate limits size (32MB per job, `\Newspack_Nodes\Job_Intake::MAX_JOB_SIZE`) but never content.
4. **Size discipline**: `Log_Manager::message()` fits the whole entry — `n`, the category as `k`, your data, a `ts` — inside `MAX_DATA_SIZE`, 3840 bytes, trimming or dropping `m` above it. A payload that can approach that goes through `\Newspack_Nodes\Job_Intake::queue( $handler, $id, $parameters, $key )` instead: `$id` is the optional per-job identity jobstats keys on, `$parameters` passes through to the handler, and `$key` is the optional partition-routing key. `queue()` is the auto-locked large-write path onto `jobintake`. `Job_Intake::feed()` takes the same four arguments onto the unlocked, PIPE_BUF-bounded `jobfeed` log, which `job-feed` and `job-spoke` tail in place of the whole firehose.

This plugin registers one handler, `App\Overview_Prefetch::run` on `newspack_nodes/job_handlers`, and `Job_Router_Node` reads no handler filter — it only normalizes job-shaped entries onto `jobs.log` for the worker to dispatch. `Overview_Prefetch_Tick_Node` is the timer-driven model: a `Timer_Node` that hitchhikes the `_router` heartbeat and queues the job every interval, while `Overview_Prefetch::admit()` on `newspack_nodes/job_worker/before_job` declines one before a context opens for it, and `run()` refuses a malformed job and asks the decline again. The sibling `newspack-cache-cozy` plugin's `Cache_Cozy_Tick_Node` is a second. This plugin's other five `Timer_Node` subclasses queue nothing on a tick: `Request_Builder_Node` rotates its in-flight cache, `Request_Flight_Node` emits the in-flight snapshot, `Flame_Builder_Node` emits its auto-tune decisions, `Stats_Builder_Node` writes its buffered rows, and `Discovery_Collector_Node` mints one signed probe per spoke.

#### Adding a service CI command

Endpoints are commands on a service CI. The substrate's `/wp-json/newspack-nodes/v1/command` route is the door every command comes through — POST one or more envelopes per request, each dispatched against the node its TO addresses, and one refusal in a batch answers 401 for the whole POST. `/wp-json/newspack-nodes/v1/messages/stream` is the GET SSE a streaming dashboard subscribes on; it carries frames, never commands. The one REST route this plugin registers itself is the MCP server (below).

1. Pick the right service CI class (`includes/app/class-*-ci-node.php`). This plugin owns THREE, all mounted by `newspack_event_logger_nodes_mount_service_cis()` on `newspack_nodes/request_graph_ready`:

   | Class | Mount name | Verbs |
   |---|---|---|
   | `Performance_CI_Node` | `performance` | `overview`, `urls`, `query`, `dump_url`, `search_requests`, `grep_requests`, `dump_request`, `ask`, `list_hooks`, `set` |
   | `Rules_CI_Node` | `rules` | `dump`, `save`, `upsert`, `delete`, `reset` |
   | `Discovery_CI_Node` | `discovery` | `get` |

   The substrate owns ten more (`Status_CI_Node`, `Settings_CI_Node`, `Aggregator_CI_Node`, `Vault_CI_Node`, `Workers_CI_Node`, `Raw_Logs_CI_Node`, `Topologies_CI_Node`, `Sessions_CI_Node`, `Classes_CI_Node`, `Layouts_CI_Node`) — add those commands in newspack-nodes, not here.
2. Add a command entry in that CI's `node_schema()['commands']` array: `name`, `capability`, `description`, `args` (per-arg `name` / `type` / `required`, plus an optional `default` or `description`), and an inline `handler` closure. Declare no credential argument: the command span logs every token verbatim except an option the command declares `'secret' => true`, whose value it masks; only the substrate Vault's `password` does, because credentials enter through the Vault alone.
3. **`capability` is the whole gate.** The substrate's `dispatch()` refuses every command, before anything else runs, below the role the schema names (substrate ADR-26), reading it by verb name, so a table replaced after construction is gated too, and a `:config` command on one of this plugin's nodes follows the same rule. Declare `Capabilities::READ` for a dashboard slice, `Capabilities::TUNE` for a ruleset or settings write. A command declaring no role defaults to `MANAGE` — strictest, not loosest. Never re-gate inside a handler: a hard-coded check silently outranks the declaration. `tests/unit/CommandRoleDeclarationsTest.php` pins a declared-role map across all three CIs — every `rules` and `discovery` command, and every `performance` command but `ask` — and fails the build on a `require_manage_options()` left anywhere in `Performance_CI_Node`. Add your command to that map.
4. Handler signature is `static function ( Command_Interpreter_Node $self, array $args, array $envelope = [] ): array`. The substrate binds the command's tokens against the `args` you declared before the handler runs, so `$args` is keyed by arg NAME: read `$args['<name>']` through the `Core` coercions. Each arg arrives by position, in declared order, or as `--name=value`; `int`, `float` and `bool` are typed, an absent arg takes its `default` or null, and a `variadic` arg is a list of the positional tail or of a repeated `--name=`. The binder refuses a missing required arg, a blank for one, an undeclared option and a surplus token, so a handler checks none of them. A command wanting the payload as one blob declares it as one arg — how `rules` `save` and `upsert` take their JSON as `rules` and `rule`. Declare exactly what the callers send, the dashboards, MCP and the topologies alike. `node_schema()` is static, so state arrives through `$self`.
5. Throw freely — the substrate wraps a thrown error as `TM_COMMAND|TM_ERROR` along the FROM trail. Reserve `return 'error: ...'` for canonical-OK-shaped argument validation.
6. Keep a stats read fail-soft — `null`, `[]` or `false`, never a throw. Slot-pool ops are the deliberate opposite; see Patterns below.

#### Adding a config field

Declare one `Field` in `Settings_Schema` (`includes/class-settings-schema.php`), the single declarative source from which the Config overlay keys, the admin register/render loop and the worker-restart classification all derive. Seven keys are declared there, each WITH its default: one rendered checkbox (`enable_logging`) and six overlay-only (`rules`, `hook_start_priority`, `custom_colors`, `recommended_log_events`, `owner_time_events`, `noisy_log_events`). `allowed_users` belongs to the substrate schema, never this one. Per-URL logging settings are not fields here — they live in the ruleset, the diagnostic switches `log_memory` and `flush_every_line` included.

A field's `restart:` key holds `[]` for nothing, `'all'` for every active topology, or CONSUMER NODE-TYPE tokens — the substrate's own schema uses `['Partition','Topic','Log']` — which `Restart_Planner` matches by ancestry and resolves to the live topologies running such a node. They are never topology names, because which topologies run and what they are called differs by deployment and drifts, while the node type that reads the value does not. The checkbox declares `'all'`, because `Log_Manager` caches `enable_logging` in its singleton for the process.

Mirror the new key and its default as a commented entry in `newspack-event-logger-nodes-config.php`, the deployment override ledger: `tests/unit/ConfigSchemaTest.php` parses those comments back into an array and holds them to `Settings_Schema::get()->defaults()`. A key the hub must also push to its spokes takes one `cmd settings-sync:config add_setting <local_option> performance <remote_option>` line in `hub-control.tsl.php` — `rules` is the one pushed, and `Performance_CI_Node`'s `set` takes it alone, so a second pushed key needs `set` taught it too — and `newspack_event_logger_nodes_resolve_settings_sync_value()` is where a value needs transforming on the way out, as the ruleset does to inline its pointer hooks. Read the key through `Config::value()`, which throws `unknown config key` rather than falling back.

#### Touching the per-URL logging ruleset

Logging is per-URL, never global: there is no `log_urls`, `skip_urls`, `log_events`, `custom_events`, `significant_events`, `auto_disable_threshold` or `auto_protect_time_threshold` setting, and `tests/unit/RetiredConfigKeysTest.php` fails the build on any of the seven reappearing in the schema or a config fixture. What governs instead is an ordered list of `Rule`s (`includes/class-rule.php`), each a URL pattern with a `log` or `skip` action and — for `log` rules — its own hooks, custom events, significant events, auto-tune thresholds, and diagnostic flags: `log_http` (off unless set; two `add_filter` calls per request and two entries per outbound call), `log_plugin_loads` (off unless set; gates the profiler drop-in's per-plugin load spans, two entries per site-activated plugin, and never the measuring), `log_queries` (off; needs `SAVEQUERIES` and costs two entries per query), `trace_hooks` (false; one shallow backtrace per firing, naming the caller on the flame's aggregation label) `trace_callers` (0 = off; a stored `true` is a count of 1), and `log_memory`, `flush_every_line`, `log_context`, `log_cache`, `log_resources` and `log_php_errors` (each off unless set; the last records PHP's warnings, notices and deprecations as `php (<level>)` rows and a `php errors` count row at the close). A label that names code leads with `Owner::of()`'s `[<owner>] `, so a new label of that kind goes through `Owner::label()`.

`Log_Manager` builds a `Rule_Matcher` (`includes/class-rule-matcher.php`) per request and resolves the ONE governing rule. Ranking is by SPECIFICITY, not length: query-bearing patterns (`/jobs/x?job-work`) outrank exact paths (`/about?`), which outrank prefixes (`/blog`); length breaks ties only WITHIN a rank, so this is **not** longest-prefix-wins. Matching is case-insensitive, a prefix matches by string rather than path segment (`/wp-cron` governs `/wp-cron.php`), and no match means skip: zero hooks bound and nothing written to the firehose, so neither a record nor a stats key ever follows. Empty means empty; there is no implicit `/` log-all baseline.

- Durable state lives in `Rule_Set` (`includes/class-rule-set.php`). The rule LIST always rides the autoloaded `newspack_event_logger_nodes_rules` option; a heavy rule's hooks (past `INLINE_HOOK_LIMIT` = 100) tier out to a non-autoloaded `newspack_event_logger_nodes_rule_hooks_<id>` option, warm-mirrored through a substrate `Table_Node` on `'eln-rule-hooks'` with a 3600s TTL, read through to the option by `backed_by()`. The Table scopes keys per install, so two sites sharing one memcached cannot hand each other the same pattern's hooks. Every write goes through `Rule_Set::save()`, never a raw `update_option`, because `save()` is what re-tiers the hooks, reconciles orphans and signals a worker reload, and a raw write skips all three. `save()` refuses a rule whose hook list would not fit one cache item (`Rule_Set::ITEM_BUDGET`, 900,000 bytes) before it writes anything, and the `rules` CI answers that refusal as a `TM_ERROR`.
- A rule's id is `Rule_Set::id_for( $pattern )`, the pattern's `Log_Manager::url_hash()`. The stored id is always minted from the pattern — `Rule_Set::rekey_by_pattern()` runs on the config seed, the `save` command and `apply_synced()` off the wire — so one pattern has exactly one id. `upsert` reads an incoming id for one purpose only: finding the entry a renamed pattern replaces.
- `Rule_Set::hooks_for()` is static and stateless. `Log_Manager` already loaded the ruleset this request, so never `load()` a second `Rule_Set` to reach a rule's hooks.
- Editing goes through the `Rules_CI_Node` service CI. The full rules-editor UI (`src/rules/RulesAdmin`) mounts from `src/settings/index.tsx` into the settings page's `#event-logger-rules-editor` "Logging Rules" container, not a separate submenu. The performance dashboard (`src/overview/PerformancePage.tsx`) reuses `src/rules/RuleEditModal` for the inline "Log this URL" editor on the URL-detail view, driving the same CI's `dump`, `upsert` and `delete`.
- `Auto_Tuner_Node` is the other writer: it mutates the rule its message names (`rule_id`) and persists the whole list through `Rule_Set::save()` like any admin edit.

#### Adding an MCP tool

`App\MCP_Controller` declares this plugin's one REST route, `POST /wp-json/newspack-event-logger-nodes/v1/mcp`, on the substrate's `Mcp_Door`, a JSON-RPC server (protocol `2025-06-18`) wrapping commands that already exist. The door serves the protocol, the session and the fence; the controller declares only its namespace, tools, glossary, caveat, fills and server info. `tools()` derives them through the substrate's `Mcp_Door::declared_tools()`: one tool per command `Performance_CI_Node` and `Rules_CI_Node` declare, in declared order, but the verbs `PERFORMANCE_EXCEPT` (`list_hooks`, `set`) and `RULES_EXCEPT` (`save`, `reset`) leave out. Eleven tools ship: eight `performance` reads (`overview`, `urls`, `dump_url`, `query`, `search_requests`, `dump_request`, `grep_requests`, `ask`) plus `dump_rules`, `rules_upsert` and `rules_delete`.

1. The command must exist first, with its own `capability`. A tool is a wrapper, never a second implementation.
2. A command the class declares is a tool unless its verb is in that class's except-list. Give it an entry in `PERFORMANCE` or `RULES`, keyed by verb: its `summary`, the `args` it offers with their descriptions, and a `name` only where the tool is not `<prefix>_<verb>`. Without an entry the tool takes the command's own description and offers every declared arg. The tool carries no role: `tools/list` and `tools/call` read the command's declared `capability`, so a session is offered only what its scope covers, and `tools/list` reads each arg's type, requiredness and variadic-ness from the command's `args` too. A node mounted under another class, or an entry or except-list naming a verb the class does not declare, throws `\LogicException`.
3. Write the `summary` for an agent that cannot see the code. `Findings::caveat()` rides every tool description, so the measurement caveat is already carried — say what the tool answers and what an error means.
4. Every argument rides by name, as `--key=value` through `Command_Args::format()`, and the command binds it against its declared args, so a tool arg must name a declared arg, and the order here does not follow the order the command declares.

Authorization takes a `Bearer <handle>.<secret>` scoped session: the door becomes that session's minting user and installs the scope as a ceiling, so a scope can only ever subtract. A session an OAuth grant minted for another resource than the door's `resource()` is refused, and every 401 names the door's sign-in metadata in `WWW-Authenticate`. Each session is metered in the slot `mcp:newspack-event-logger-nodes/v1:<handle>`; the substrate's [MCP doors](https://github.com/Automattic/newspack-nodes/blob/v2.129.0/docs/API.md#mcp-doors) section owns the budget.

#### Adding a React dashboard / page

Every dashboard is a node graph on substrate JS primitives, exposing view nodes that hold their model in a `view` field React reads through `useNodeField`; `setState` carries only strings and numbers. The substrate hooks own the mount: `mountExospine` is called by `useBatchedPoll` and `useStreamGraph`, and directly by only one hook here (`src/rules/useRulesGraph.ts`).

1. Source under `src/{tree-name}/`, with an entry added to `scripts/build.mjs`, which declares six: `overview`, `log-pages`, `settings`, the two layout editors `overview-editor` and `log-pages-editor`, and `current-request`.
2. The plugin's main file owns both halves of a page, and `Admin\Compositions::menu()` names every composed one from the plugin's one page table. In the `admin_menu` callback `add_menu_page` places the top-level menu on the Performance page's slug, then one `add_submenu_page` per composed page follows, Performance first, each printing its bundle's mount div; the `admin_enqueue_scripts` callback's `$page_to_tree` map, that table's bundles beside the settings page's, then turns `?page=<slug>` into a `build/{tree}` bundle, and an unlisted slug enqueues nothing. A composed page's load also sets its page data and, on an edit, its layout editor through `Compositions::enqueue()`. The whole menu sits behind `\Newspack_Nodes\Capabilities::can( MANAGE )`, and registers under `cap_for( MANAGE )` — the capability MANAGE resolves to, `newspack_nodes_manage` once `wp nodes caps install` has run — narrowed by the substrate's own `allowed_users` list, so a new dashboard is invisible to anyone that list excludes. `Current_Request_Overlay::own_pages()` reads the same table's slugs, so every composed page, each rendering `<DebugOverlay>`, loads the Request tab; the substrate's `station_tab_bundles` filter covers only the station, so a page outside the table that renders the overlay needs its slug added there, or it renders the overlay without the Request tab. `current-request` is the exception among the trees — it is a station tab rather than a page, registered through that same `Current_Request_Overlay`.
3. Import from the substrate, never a local copy. Use `@wordpress/element` (not direct React) and `@newspack-nodes/runtime` for substrate JS primitives; shared hooks, helpers, nodes and components come from `@newspack-nodes/shared/...`, and there is no local `src/shared/` and no sync step. Styles work the same way: `src/styles/base.scss` `@forward`s the substrate's `tokens` and `mixins`, each tree's own `styles/base.scss` `@use`s that one file, and a local `_tokens.scss` would be a byte-for-byte copy. `lint-styles.mjs` then fails a component that gives a canonical control its own appearance, with `styles-ok:` and a reason as the narrow opt-out. The two ELN-owned test helpers are the exception, in `src/test-helpers/`. `renderHook.js` exports four things. `renderComponent( element )` mounts any element into a real DOM node and hands back the container, so assertions run on plain DOM queries; it is what most of the suite uses. `renderHook( useHook, { initialProps } )` mounts a bare hook inside a throwaway wrapper that renders null and reassigns the hook's return value onto `result.current` on every render — destructure it once and you hold the first render's value while the hook moves on. `waitFor( check )` polls an assertion, because a command rides the router tick rather than resolving on a microtask. `cleanupMounts()` unmounts every root `renderHook` opened, which a suite whose components own timers or SSE pollers calls in its own `afterEach`; it tracks nothing `renderComponent` mounted, so such a test still owns its `unmount()`. `cascade.js` compiles a stylesheet and resolves which declaration wins on a rendered element — the question the SCSS source cannot answer — but it skips every rule sitting inside a `@media` block, because jsdom reports no viewport and honouring the query would invent a win that browsers do not agree with. Assert a breakpoint through bare `specificity()` and `compareSpecificity()` comparisons instead, as `src/__tests__/layout-cascade-contract.test.js` does against WordPress core's mobile and desktop button geometry.
4. A new `window.*` payload PHP prints needs a declaration in `types/globals.d.ts`, or every read of it is absent from `Window` and `npm run lint:types` fails. The alternative is an inline cast at the single reader, which is what `eventLoggerDashboards` and `eventLoggerCustomColors` take. Beside it, `types/assets.d.ts` covers the style imports esbuild resolves and `types/d3-flame-graph.d.ts` restores `getName()` and the function form of `tooltip()`, which the library ships undeclared. `tsconfig.check.json` is type-check-only — esbuild and jest never read it — and it extends the shared `scripts/tsconfig.consumer.json`, whose `paths` mirror `alias-map.cjs` with two candidates per alias, the sibling substrate and then the `.newspack-nodes` checkout CI makes, and pin `react` to this repo's `@types/react` so a shared component's `CSSProperties` is one nominal type on both sides.
5. Pick the graph shape by how the dashboard gets data:
   - **Polled / command-fanout** — `useBatchedPoll( { build, timerName, teeName, intervalMs } )`. It owns the exospine mount, one observe-only `<group>:shell` Tap per group a slice targets, `_http` (the POST `/command` egress), the fan-out `Tee`, the router-hitchhiking `Timer` and the page-visibility gate. The `build( { interpreter, tee } )` callback adds ONLY the dashboard's own nodes, typically one `addSliceFetcher` per slice. Reference: `src/settings/hooks/useHookCatalogGraph.ts`, the smallest example.
   - **Live stream** — the substrate's `useStreamGraph`, which mounts `<prefix>:stream` (a pass-through Tee) and `<prefix>:view`, and attaches `<prefix>:stream` as a view on the graph's glob with `attachView( glob, '<prefix>:stream' )` to `_stream`, the page's one `RemoteLink` composing SSE ingress, `_http` and the `_heartbeat` slot keep-alive. Every stream graph on a page rides that one link, so a page holds one EventSource. On a composed page a stream is a declared source instead: `src/log-pages/sources.tsx` declares the three log pages' streams, two of them browsing their glob through the substrate's `useGlobBrowse`, and the shared log-stream block draws each.
   - **One-shot commands** — `useCommandOnce`, which parks arguments in a Fetcher's outbox and rides the same tick. Reference: `src/rules/useRulesGraph.ts`, one scope per mutating command.
   - **A composed page** — declare the page's sources and page state with the substrate's `registerSource()` and `definePageState()` in one module both its page and its layout-editor bundles import, and let blocks read them through `useSource()` and `usePageState()`: blocks reading one source under equal params share one fetch. Reference: `src/overview/sources.ts`, the Performance page, whose context and editor `Admin\Compositions`'s page table declares.
6. Target the egress path with `egressPath( group, ci )`, which spells `<group>:shell/_http/<ci>`, and `useCommandOnce` takes the same `group`; the exospine claims the group's Tap from that target, so it is declared nowhere else. A group names the surface: the Performance dashboard sends under `overview`, `url`, `request`, `performance` and `rules` (`GROUPS` in `src/overview/constants.ts`), and every other surface under its own name. Addressing `_http/<ci>` directly delivers just as well, which is what makes skipping the Tap silent — `connect <group>:shell` stops seeing traffic that no longer passes through it. `_shell` is the interactive session's Tap; a dashboard never routes there.
7. **Never correlate a reply.** The server echoes `TO = FROM`, so a reply lands on the node that minted it, and its VALUE carries the verb and arguments it answered. A pending Map keyed by `message[ID]`, a resolver pair, a minted op-id or a KEY demux each re-derive that by hand; `scripts/lint-contract.mjs` fails the build on all of them (ADR-7). Sending several commands in one tick means more nodes, never one node telling replies apart.
8. Declare view nodes rather than writing them. `registerSliceViews` (from `@newspack-nodes/shared/nodes/slice-view-node`) takes `{ empty, parse, description }` per view and returns the classes; the dashboard's node module exports them as `views` and merges them into `CommandInterpreterNode.includeNodes`, which is what lets the console palette resolve `make_node <Type>` by name. Hand `makeNode` the CLASS, never the name: `includeNodes` is a per-bundle static, and another bundle's interpreter cannot resolve a name registered here (ADR-16). `SliceViewNode` already handles the failure modes — a TM_ERROR keeps the slice on screen and adds `error` while clearing `loading`, and an unparseable payload leaves the prior slice untouched. Subclass only for a view that owns more than its slice: its own `fill()`, a timer, a teardown. Nothing here subclasses it — the Request Log's and the Error Log's views subclass the substrate's `LogStreamViewNode`, and the Gyroscope's writes a plain `Node`. A written class reaches the palette through `CommandInterpreterNode.registerNodeClasses`, the same merge `registerSliceViews` makes: its return IS the module's `views` in each of the three log pages' view-node modules under `src/log-pages/nodes/`.
9. Drive loading, clear and error states through the view's `controlFrom`, never by payload shape: a control is recognised by WHO SENT IT, so a reply carrying an `action` field is still a reply.
10. Keep REPL mounts (`_output`, `_completion`, `_uptime`, `_cwd`) off a production dashboard tree — they belong to the console tree and collide with the debug overlay's REPL.

#### Adding an application Node subclass

1. Create `includes/class-{name}.php` with `class Foo_Node extends \Newspack_Nodes\Node`, overriding `fill()`. A node that also runs on a cadence extends `Timer_Node` and overrides `fire()` as well, as `Request_Builder_Node`, `Request_Flight_Node` and `Discovery_Collector_Node` do. Every node class ends in `_Node`, and the shell name is the class minus `_Node`.
2. **No registration.** `Topology_Registry::register_plugin( 'Newspack_Event_Logger_Nodes\\', … )` registers the namespace once, so `make_node Foo` resolves `\Newspack_Event_Logger_Nodes\Foo_Node` and the palette scans the classmap. Run `composer dump-autoload -o` (or `composer build:autoloaders`) after adding the file.
3. Declaring your own `node_schema()` opts the class into the console catalog, and `tests/unit/AppNodeSchemaCoverageTest.php` then demands a non-empty `category` and a `description` on every constructor argument — each argument becomes a field in the topology console, and a missing description is a blank tooltip.
4. Order the members newspaper-style: the trait-`use` block, the fields, then `__construct`, `arguments`, `fill`, `fire_cb`, `fire`, the call-graph middle in topological order, and `node_schema` last. `pre-commit` runs `php scripts/reorder-node-methods.php --check` on every staged PHP file and fails the commit on a class out of order; `--write` applies the moves, after which run `phpcbf`. `scripts/reorder-node-methods.js` is the twin gating `src/`. Both tools reorder EVERY top-level class in a staged file, not only Node subclasses, and both classify by NAME rather than by real inheritance: a class called `Node`, a class suffixed `_Node` (the JS twin matches any name ending in `Node`), or a class extending either one takes the order above. Every other class takes the generic policy — the constructor first, then a topological order of the class's own call graph, so a method never prints above something it calls, with public methods emitted ahead of `_`-prefixed helpers among the ones free at the same moment. Name a plain helper class `*_Node` and the node order applies to it whatever it inherits.

#### Adding or changing a topology

A `.tsl` under `topologies/` is the wiring: `make_node Foo foo` instantiates the node, `connect_node foo next-step` wires the sink, `disconnect_node foo` drops a sink an `include` already set — how `complete` re-points its firehose Consumer at a Tee — `cmd foo:config <verb> [args…]` runs a config command, `include <name>` composes another topology, and `secure` closes every stock file by climbing the interpreter's security level — a level that never descends, each step dropping more management commands. The substrate's `Topology_Loader` interprets the script once per partition. The topology name is the FILENAME — there is no `name:` key — and `var` frontmatter is read from the top-level file only, which is why `hub-control` pins `num_partitions = 1` in its own file rather than in the `settings-sync` it includes. `<eln:KEY>` tokens resolve through `Config::resolve_eln_token()`, which owns one, `is_hub`, while `<config:KEY>` resolves through the substrate's own namespace.

A `with_index <name>` names a formatter the substrate's `Formatters` registry must already hold, and TSL carries no closures, so this plugin registers its one in the deferred bootstrap of `newspack-event-logger-nodes.php`: `flame-index`. Another index shape takes another `Formatters::register()` call there, and a reader, since `TopologyShapeTest` holds the topologies to the indexes something reads.

Two suites hold every file in the directory to a shape:

- `tests/unit/TopologyShapeTest.php` — a Consumer feeding a stateful node must name exactly that node in `add_snapshot_node`, or the node's state dies on respawn; every Consumer offsetlog must carry `<topology>` and be unique within the file; every directive and every wiring target must reference a node the file declares; and a `with_index` name must resolve through `Formatters::resolve()`, or the partition writes no index and the flame lookup reports not-found; the `flame-index` is the one index any topology writes. Nine more bind a node type to its wiring: the `complete` and `performance` graphs keep request-builder's `completed:tee`, `errors:partition` and `gyroscope:partition` branches; those two and `stats-builder` draw stats-builder's edge to `flame-facts` and mount a `Table_Probe`; a `Job_Router` reaches disk through `Age_Sieve`, which owns the staleness bound; a `Request_Builder` sets its completed, errors and inflight targets; a `Stats_Builder` names its Row_Table with `set_facts_target`; a fork still running `flame-builder:config set_facts_target` fails at load, naming the verb; every topology composing a `Job_Worker` restates the ten-minute `stale_timeout`; and `stats-builder` declares `flame-facts` as a Row_Table, which `Bootstrap::row_table_files()` resolves to one file per partition. One further test, `test_shape_guards_are_not_vacuous`, counts the Stats_Builders, the Consumers and the consumers reaching a stateful node, so a renamed node type cannot disable a guard by matching nothing.
- `tests/unit/TopologyDurabilityTest.php` — every stock topology declares a cursor and a dead-letter quarantine, audited by the substrate's own `TopologyDurability` helper against each node's `node_schema()`.

#### Adding a CLI command (`wp nodes <verb>`)

1. Live under `includes/cli/class-<verb>-command.php`. Register in `newspack_event_logger_nodes_register_cli_commands()`, which the deferred bootstrap in `newspack-event-logger-nodes.php` calls under WP-CLI. `tests/unit/Cli/CliUsageOverviewTest.php` fails a command that the usage overview would not list.
2. Validate inputs at the boundary, and refuse rather than coerce — `Command_Args::option_int()` returns null for a malformed flag so each layer reports it in its own voice.
3. **Make blocking work injectable.** A command that reads stdin in a loop, sleeps between iterations, or polls a file takes the resource or the iteration count as a parameter so tests can drive it deterministically. Two distinct seams in `Reqgrep_Command`:
   - `process_stdin( $stream )` — stream-injection seam; `__invoke()` passes what the static `Reqgrep_Command::$stdin` closure answers, `\STDIN` by default, and tests pass a `php://memory` resource to either.
   - `follow_mode( int $max_iterations = PHP_INT_MAX )` — iteration-cap seam; production passes the default, tests pass a small number.

   Keep them separate; don't fold the cap into the stdin reader.
4. Reading and rendering belong to the command; grouping does not. Every read path in `Reqgrep_Command` funnels lines into `Reqgrep_Core::push()`, the same engine the `performance` CI's `grep_requests` command constructs, so the two agree line-for-line on which lines belong to which request and when it is complete. A change to the grouping goes in `Reqgrep_Core`, never in one caller.

#### Touching the profiler drop-in

`mu-plugins/00-newspack-profiler.php` is a standalone mu-plugin, not autoloaded plugin code: the release attaches it beside the zip, an operator copies it to `wp-content/mu-plugins/`, and deleting the file removes it whole — it writes no option and no durable state. Only an mu-plugin runs early enough for the two facts it captures: WordPress times no plugin's load, and by the time `Log_Manager` writes its first line the request's real start is long past. So the drop-in takes `hrtime()` and `microtime()` at file scope into the `$newspack_profiler` global and times each site-activated plugin off `plugin_loaded` at priority 1. Must-use and network-activated plugins announce on hooks it deliberately does not bind.

Two contracts tie it to this plugin, and both fail quietly when they move:

- `Log_Manager`'s constructor adopts `request_time` and `request_ts` from that global and unsets them, which stamps `process (start)` with the moment PHP began rather than the moment the logger emitted, and stops a nested job context claiming them twice.
- The mu-plugin writes nothing: the deferred bootstrap, at `plugins_loaded` **-11001**, calls `Log_Manager::flush_plugin_loads()` before it constructs `App\Core`, so the plugin-load spans precede what `App\Core` writes for `plugins_loaded` at `hook_start_priority`'s -11000 default, and empties the drop-in's list, so a stale copy that still flushes finds nothing. Each row goes out as a `(start)` / `(complete)` pair carrying its OWN `ts`, because the flush moment would collapse the whole loading phase onto one instant.

#### Removing dead code

`composer.json` maps `includes/` as a classmap, so the autoloader resolves every in-plugin class on demand and a `class_exists()` guard around one is always true. Delete any you find while editing; don't leave them as "defensive". The same applies to in-substrate `class_exists()` guards inside newspack-nodes. Out-of-plugin and optional-dependency guards stay — `class_exists( '\Newspack_Nodes\Bootstrap' )` in the bootstrap is the load-order gate, and the substrate's `class_exists( '\Memcached' )` tests for a PHP extension.

#### Type flags

- An array VALUE (entry hash, request object, flame data) carries `TYPE = TM_STRUCT`.
- A string VALUE (raw line, formatted text) carries `TYPE = TM_BYTESTREAM`.
- Producer and consumer must agree. A consumer reading an array VALUE gates on `TM_STRUCT`.

### Phase 3: Test

```bash
# Unit + integration tests (newspack-nodes must be activated too). Run as a
# NON-ROOT user: Log_Manager refuses root, and the suite instantiates it.
# Always pass --enforce-time-limit so a hung test (readline without a TTY,
# infinite drain loop) aborts at the per-test budget instead of stalling the
# suite. phpunit.xml sets enforceTimeLimit="true" and defaultTimeLimit="10", so
# a test aborts at ten seconds with or without the flag, and failOnRisky="true"
# makes a breach fail the run rather than warn. No class declares #[Medium] or
# #[Large] to buy more: a test that would wait pins a clock instead —
# Core::$now, the tick every reader here dates from, and Core::$clock and
# Event_Framework::$sleep in the substrate.
cd tests && ../vendor/bin/phpunit --enforce-time-limit

# Filter to one test file or method.
cd tests && ../vendor/bin/phpunit --enforce-time-limit --filter RequestBuilderTest

# Coverage HTML/Clover; refuses to run as root for the same reason.
# Invoke via `docker exec -u bend <container> bash tests/run-coverage.sh`.
tests/run-coverage.sh
```

Only PHPUnit runs in the container. The static gates run on the HOST, from the plugin directory:

```bash
npm run lint:php     # phpcs + the 80-column comment gate
npm run lint:js      # eslint + comment gate + lint-contract.mjs (the ADR gates)
npm run lint:scss    # stylelint + lint-styles.mjs
npm run lint:types   # tsc against tsconfig.check.json
npm run lint:shell   # shellcheck over pre-push, pre-push.local and scripts/*.sh
npm run test:js      # jest
npm run lint:deadcode     # = lint:phpstan — level 10, strict rules AND dead code
npm run lint:deadcode:js  # knip over the JS
bash scripts/lint-docs.sh              # doc-vs-runtime drift, prose included
bash scripts/check-substrate-floor.sh  # is the declared floor high enough?
```

`lint:deadcode` is an ALIAS of `lint:phpstan`, and one run is larger than either name says: `phpstan-deadcode.neon` includes `phpstan.neon.dist`, so it is PHPStan level 10 with `phpstan-strict-rules` over `newspack-event-logger-nodes.php`, `mu-plugins/` and `includes/`, plus ShipMonk's detector on top. Through `docker exec` it dies before analysing anything, because the containers mount `/services` read-only and it cannot write its `tmpDir`.

Both dead-code audits gate `pre-commit` on staged files, and both exclude tests as consumers, so an export only its own test imports reads as dead. Verify the call path before deleting anything either tool names — most findings are live by hook, by reflection, by `.tsl` topology or from JS. On the JS side mark a deliberate one `@testonly` in its docblock, which `knip.json` reads as a tag; the PHP side has no such tag, and a false positive is silenced in `phpstan-deadcode.neon`'s `ignoreErrors`. knip cannot parse JSX in a `.js` file, which drops that file's `import()` expressions, so every `lazy( () => import( './X' ) )` target is an `entry` in `knip.json`.

Seven gates run on every push, docs-only included: the jest suite with coverage, its per-file 90% gate, `scripts/lint-docs.sh`, `scripts/lint-english.mjs` over the whole repo, `scripts/lint-wp-pin.mjs`, `scripts/check-substrate-floor.sh` and dndocker's `tools/check-firehose-parity.py`, which holds `Log_Manager` and the Perl `Gyrobase::Log` to one wire contract — the 34-key `ENV_ALLOWLIST`, `ENV_VALUE_MAX` (256), the U+2026 elision marker and `URL_REDACT_PATTERN` are hand-maintained copies in two repos, and only dndocker sees both. It also refuses an allowlisted key that reads as a secret. The floor check and the parity check skip cleanly when the checkout each needs is absent.

`pre-push` runs the right subset for the file types in the push range, so pushing is the gate — don't duplicate it by hand.

### Phase 4: Reload running workers

Workers cache loaded classes for their process lifetime, 595 seconds — `DEFAULT_MAX_RUNTIME` on the substrate's `Cooperative_Stop` trait, which PHP reads only through a using class such as `Worker_Base`. After deploying, restart the relevant worker groups so the new bytecode lands. A restart target is an ACTIVE topology name, validated against the live worker rows, so `wp nodes types` and `wp nodes status` are the source of truth — never a hardcoded list.

```bash
# Every worker type in one shot.
wp nodes restart all

# Or one topology. Twelve ship here: complete, performance, request-builder,
# flame-builder, stats-builder, job-router, job-feed, job-hub, job-spoke,
# aggregator, hub-control, hub. `complete` is the all-in-one graph: `include performance`
# plus `include job-hub`, with a Tee fanning the firehose to both.
wp nodes restart complete
wp nodes restart request-builder
wp nodes restart flame-builder
wp nodes restart stats-builder
wp nodes restart aggregator      # hub-only; errors out where it isn't active
wp nodes restart hub-control     # hub-only settings-sync + discovery control plane

# Restrict to one partition when you mean to; the default restarts the fleet,
# because restarting one of six leaves five running the old code.
wp nodes restart complete --partition=0
```

The **substrate** registers every runtime command under `wp nodes` — `types`, `run`, `start`, `stop`, `restart`, `status` (aliased `ls`), `activate`, `deactivate`, `gc`, `doctor`, `ingest`, `scaffold`, `memcache get|flush`, `caps`, `hub-user` and the attached `cli` REPL. This plugin registers two, through `newspack_event_logger_nodes_register_cli_commands()` in `newspack-event-logger-nodes.php`: `wp nodes reqgrep` (`Reqgrep_Command`, the application-aware firehose filter) and `wp nodes ruleset-bench` (`Ruleset_Bench_Command`, the sweep `Rule_Set::INLINE_HOOK_LIMIT` is calibrated from — measurement only, off the request hot path, and it never touches the live ruleset).

### Phase 5: Live-verify

For changes touching the request-logging pipeline:

```bash
# Hit any URL on the site to generate firehose entries.
curl -sk "<site>/" -o /dev/null -w "HTTP %{http_code}\n"

# reqgrep with --recent reads the second-to-last segment forward.
wp nodes reqgrep --recent | head -10

# reqgrep can also follow live (Ctrl-C to stop).
wp nodes reqgrep --follow

# Requests that reached neither `process (complete)` nor `process (aborted)`.
wp nodes reqgrep --incomplete
```

For dashboard changes: open the page and verify the panels render; the browser's network tab shows the `/command` traffic. Telemetry dashboards land at `/wp-admin/admin.php?page=event-logger-*` (`event-logger-overview`, `event-logger-errors`, `event-logger-gyroscope`, `event-logger-requests`); the settings tree, which carries the rules editor and the hook catalog, is an `add_options_page` and lands at `/wp-admin/options-general.php?page=newspack-event-logger-nodes`. The substrate's own console is the top-level "Nodes" menu, whose panels are station tabs — this plugin contributes `current-request` there.

For job handler changes: queue a job through the legitimate caller, wait, check `wp nodes status` for the job-worker heartbeat, and reqgrep for the rid.

## Patterns That Trip People Up

- **Hub vs spoke**: there is no operator hub toggle. `enable_workers` and `enable_aggregator` are not config keys, and `tests/unit/RetiredConfigKeysTest.php` fails the build on either reappearing in a config fixture. A hub declares itself: `Config`'s `<eln:is_hub>` resolver answers `1` when an ACTIVE topology's own top-level frontmatter carries `var is_hub = 1`, as the stock `hub` and `aggregator` do, and fails loud on any value but `1` or `0`. A topology's name and the logs its readers pull do not count, and frontmatter is read from the top-level file only, so a custom topology including `hub` or `aggregator` declares the var itself or reads as a spoke. `hub-control` is separate again: it carries the settings and discovery fan-out, as the substrate's `Settings_Sync_Node` graph plus this plugin's `Discovery_Collector_Node`. Missing consumers are the structural gate: with no `hub-control` and no per-spoke `HTTP_Out` egress wired, a recorded settings event is tailed and dropped.
- **A cache backend is required, and so is `pdo_sqlite`.** The SSE slot pool and the MCP doors' rate limit reach a cache through `Cache_Backend::shared_first()`, which prefers the configured memcached and falls back to APCu; with NEITHER the slot pool fails closed (429), an MCP door answers 503, and `Command_Auth` refuses every signed command, because the claim that keeps a nonce single-use has no store. The command sessions every dashboard and MCP command authenticates against live in a Table on the backend `sessions_backend` names, `sqlite` or `wpdb`, and minting one throws `Session_Store_Unavailable` when that store will not open. The stats live in the `flame-facts` SQLite Row_Table instead, and a file that cannot open — `pdo_sqlite` missing, or a directory or file SQLite cannot open — fails the stats builder's topology at load and leaves the dashboards' stats fail-soft: `App\Stats_Query` catches the read's `Table_Unavailable`, logs `performance: stats rows did not open` and answers no stats. Don't unify the two halves: the asymmetry is deliberate.
- **Flushing the cache is one button, and the rotation restarts the workers.** `wp nodes memcache flush` rotates the install's cache salt through `Cache_Backend::rotate_salt()`, orphaning every Newspack plugin's memcached and APCu keys at once, the SQLite stats rows excepted (they carry no salt; resetting the statistics is `wp nodes stop && wp nodes deactivate <topology> && wp nodes gc --force && wp nodes memcache flush && wp nodes activate <topology> && wp nodes start`), and the rotation itself asks every live worker to restart, because each memoizes the install scope per process. The flush fails when the salt did not move and warns beside its success line when the restart did not land; that worker takes the new scope on its next spawn.
- **Application nodes resolve by namespace prefix**, with no registry: `make_node Flame_Builder` in a `.tsl` resolves `\Newspack_Event_Logger_Nodes\Flame_Builder_Node`. The shell name is the class minus `_Node`.
- **The substrate floor and the CI pin are different numbers.** The deferred bootstrap goes dormant below `Bootstrap::version_at_least( '2.165.0', … )` — what the plugin refuses to RUN against — while `.github/workflows/release.yml` pins the tag CI BUILDS against. Raise the floor by hand whenever you call a newer substrate API; `scripts/check-substrate-floor.sh` audits it against every substrate call PHPStan resolves, and `lint-docs.sh` holds the prose (this file included) to whatever the loader enforces.

## After You Land

- Update `docs/architecture-decisions.md` if the change altered an architecture decision, and AGENTS.md if it altered a key file.
- If you added a job handler that crosses the hub/spoke boundary, document which side is intended (`job_handlers` vs `remote_job_handlers`).
- If you called a substrate API newer than 2.165.0, raise the floor in `newspack-event-logger-nodes.php` and say why in the CHANGELOG entry that raises it.
- Add the CHANGELOG entry, then `./scripts/bump-version.sh <version>` — it rewrites the header, the `NEWSPACK_EVENT_LOGGER_NODES_VERSION` constant, `package.json` and the substrate pin in `release.yml`, `ref: <commit> # v<version>`, together, and refuses to bump when the sibling substrate's version is not tagged locally, is not on origin as tagged here, or names a commit off its `origin/main`. Never hand-edit any of the four.
- Push to this plugin's own remote, `Automattic/newspack-event-logger-nodes`. Pushing a `v<major>.<minor>.<patch>` tag runs the Release workflow, which builds the archive and publishes the zip beside the standalone `00-newspack-profiler.php` drop-in.

## Related Skills

- `event-logger-nodes-debugging` — dashboards, log paths, the stats rows, hub/spoke routing
- `event-logger-nodes-review` — application contract checklist
- `nodes-workflow` (in newspack-nodes) — for substrate-level changes
- `nodes-dashboards` (in newspack-nodes) — the graph shapes, view-node contract and mount primitives every dashboard here builds on
