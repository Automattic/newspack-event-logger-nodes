---
name: event-logger-nodes-debugging
description: Debug the event logger application live. Use when a firehose line or request is missing, `wp nodes reqgrep` shows nothing, a chart says no data or stays stale, SSE clients drop, reconnect or get 429s, a job handler never fires, the Error Log is empty, or a hub sees too few or too many spoke entries, and for Stats_Builder narration, `GET_STATS`, the flame-facts files or the MCP endpoint over the stored record.
argument-hint: "[symptom]"
---

# Event Logger Nodes Debugging

Application-side debugging. For substrate-level questions — workers stuck, REPL semantics, the log layout under `{base_dir}/` — see the `nodes-debugging` skill in newspack-nodes.

## When to Use

- Dashboard panels show "no data" or stale data.
- A request's timeline isn't assembling correctly.
- SSE connections drop or fail.
- A job handler doesn't fire.
- Hub/spoke aggregation misbehaves: the hub sees too few or too many entries from a spoke.

## Filter the firehose: `wp nodes reqgrep`

The application-aware view of the substrate's firehose. It decodes the 7-field positional `Message` envelope — the entry hash at `Message::VALUE`, the request id at `Message::KEY` — and renders one request at a time with timestamps, indentation, and `(start)`/`(complete)` bracketing.

```bash
# Most-recent segment forward (fast): the second-to-last segment and newer.
wp nodes reqgrep --recent

# All segments (slow but thorough).
wp nodes reqgrep

# Filter to a pattern (rid, URL, or any text found in the packed envelope).
wp nodes reqgrep /admin-ajax

# Specific request id.
wp nodes reqgrep abc123def

# Live tail.
wp nodes reqgrep --follow

# Only requests that reached neither `process (complete)` nor `process (aborted)`.
wp nodes reqgrep --incomplete

# Raw JSONL instead of the formatted tree.
wp nodes reqgrep --raw
```

The pattern is a literal, not a regex: `Reqgrep_Core` `preg_quote`s it and matches case-insensitively anywhere in the packed envelope, so metacharacters stand for themselves. A pattern equal to a rid short-circuits to that request.

Two more flags size the history ring, which holds the lines of rids that have not matched yet so a match on a late line still yields the request from its first: `--bucket-size=<size>` (default 250, clamped 1–10000) and `--num-buckets=<count>` (default 10, clamped 1–100). A `Couldn't find request start in history` warning means the ring rotated those earlier lines away; raise either flag. `--firehose=<path>` overrides the base directory and is validated first — it must resolve inside `Config::get_logs_directory()`.

The in-flight cache is separate and fixed at 100 requests × 3 buckets rotating every 60 seconds; a request evicted from it prints with a trailing `[incomplete]` line. `Reqgrep_Core` also clips one request at `MAX_LINES_PER_REQUEST` (20,000) or `MAX_BYTES_PER_REQUEST` (10 MB). The CLI prints a clipped request with no marker saying so; the `grep_requests` command reports the same clip as `truncated` on its reply.

The firehose `Partition` writes in batches: it accumulates records and flushes when the next one would carry the batch past `MAX_LINE_SIZE` (4096, the PIPE_BUF ceiling that keeps a lock-free append atomic), and `Log_Manager::finish()` flushes the residue with the terminal line. So `--follow` lags by up to one batch, and a process killed before shutdown loses whatever that batch still held; a rule's `flush_every_line` flushes after every line instead, which is what survives an OOM kill.

`--stdin` reads packed envelopes from stdin and refuses `--follow`, `--recent` and `--firehose`. Without it the command reads the firehose and leaves stdin alone, so a run over ssh, from cron or from an agent, whose stdin is a pipe, behaves as one at a terminal does. Lines that are not packed envelopes are skipped, so a capture from an older wire format yields nothing.

Two producers write this firehose, and reqgrep decodes both: `Log_Manager` in PHP, and `Gyrobase::Log` in Perl, which writes `firehose.p0` straight from a gyrate render. `--raw` tells them apart, because the envelope's FROM field is the producer: Perl stamps `gyrobase` there and PHP leaves it empty. The two share one wire contract — the 34-key `ENV_ALLOWLIST` behind the `environment_v3` entry, `ENV_VALUE_MAX` (256), the elision marker and the URL redaction pattern — and dndocker's `tools/check-firehose-parity.py` is the only thing holding the two repos to it. This plugin's `pre-push` runs it whenever the checkout sits inside dndocker.

Two markers in the output stand for entries `Request_Builder_Node` removed, and an interval on either side of one is never measurable: `entries (lost)` (discarded on overflow) and `entries (aggregated)` (merged by the pressure fold, and present in the flame tree instead). A record that ends abnormally carries an `error_status` from `Request_Builder_Node::ERROR_STATUSES` — `F` fatal, `T` timed out, `A` aborted, `I` incomplete.

## Inspecting via the REPL

Pivot into a worker to see node state. Worker ids are `<topology>.p<N>`, and `wp nodes status` lists every catalog topology with its live state — that listing, not a hardcoded name, is what you attach to. `wp nodes types` reports the narrower thing: the active topology groups the fleet spawns.

```bash
wp nodes status                # every catalog topology + live workers + consumer lag
wp nodes cli performance.p0    # attach to the topology carrying the three builders
```

Topology names come from the `.tsl` filename, with no `name:` frontmatter. This plugin ships `request-builder`, `flame-builder`, `stats-builder`, `performance` (all three of those), `job-router`, `job-feed`, `job-hub`, `job-spoke`, `complete` (performance + job-hub), `aggregator` and `hub-control`; the substrate adds the stock `job-intake`, `job-worker`, `settings-sync` and `topic-probe`. Which are active depends on the deployment's substrate `topologies` config list, whose shipped default is empty. A deployment may also register renamed groups — eve runs `aggregator-hub` and `job-spoke` beside `performance` — so read the list rather than assuming.

Worker-restart classification is a separate vocabulary: each `Settings_Schema` field's `restart:` key holds CONSUMER NODE TYPES, and `Restart_Planner` resolves them to the live topologies running a node of a matching class, ancestry included — so `Log` satisfies a `Partition` declaration. The substrate's segment-geometry fields declare `[ 'Partition', 'Topic', 'Log' ]`, this plugin's three rendered fields declare `'all'`, and a field needing no recycle declares `[]`.

From the prompt:

```
status                                     # shell status lines, printed locally; no message leaves
ls -alst                                   # every node with COUNT/SINK/TARGET columns
dump request-builder                       # every property of Request_Builder_Node (alias of dump_node)
dump flame-builder                         # start here when flames are missing
dump stats-builder                         # start here when stats writes are missing
dump completed:tee                         # the Tee's target list
ls -a request-builder                      # every node whose NAME matches that glob
dump flame-facts                           # the stats Row_Table: its schema word and its counters
command_node stats-builder:config \
    set_facts_target flame-facts           # a command at <cwd>/<path>, cwd unchanged (aliases: command, cmd)
request request-builder GET_STATS          # in-flight depth (alias of request_node)
request stats-builder GET_STATS            # buffered requests and row ops
request flame-builder GET_STATS            # the auto-tune queue depth
cmd request-builder:config purge           # drop every in-flight request, reporting the count
cd request-builder:config                  # send later commands TO that interpreter; `cd /` resets
```

Valid `ls` flags are `-a`, `-c`, `-l`, `-s` and `-t`, combinable as `-alst`. There is no `-o` flag: the connection model is `sink`/`target`, with no `owner`. That is also why `-a` is the form to reach for — without it the argument scopes by SINK, and every node in these graphs sinks into `_command_interpreter` and steers with `target`, so `ls request-builder` prints nothing at all.

`GET_STATS` is the TM_REQUEST verb worth knowing on all three builders, because it answers the questions the dashboards cannot:

| Verb | Node | Reply |
|---|---|---|
| `GET_STATS` | `request-builder` | `{ pending_count, oldest_rid, oldest_age_s, sample, line_counter }` |
| `GET_STATS` | `flame-builder` | `{ auto_tune_pending_count, significant_events_count }` |
| `GET_STATS` | `stats-builder` | `{ buffered_requests, buffered_rows, last_flush_age_s, records_gone, narration }` |

A `line_counter` of 0 on a busy site means the firehose Consumer is reading nothing. A `records_gone` that keeps climbing after the first start's replay means flames arriving whose records `requests.pN` no longer holds: the flame Consumer lags the requests log by more than its retention. A climbing `oldest_age_s` means requests are stranding in flight — `Request_Builder_Node` evicts them 720 to 1080 seconds after their last line (three buckets rotating every 360 seconds, and the 720-second floor is what clears a worker's 595-second spawn request by two minutes) and writes them out with `error_status='T'`.

Once the in-flight cache is wedged rather than merely slow, `cmd request-builder:config purge` is the escalation: it drops every in-flight request and reports how many went. Those entries are DISCARDED, never emitted as timed out — a wedged builder holds requests that will never complete, and answering that with thousands of doc writes costs more than losing records already known to be dead. Ordinary bucket eviction still emits. The command declares `action`, so the topology editor withholds it from the persisted `.tsl` and it stays an operator command rather than a line re-running on every worker boot.

Two owned siblings appear in `ls -a` under composite names and answer to `dump`: `request-builder:flight` (the hidden in-flight snapshot node) and `flame-builder:auto-tuner`.

Typo a worker id and the cli fails fast: ``Error: no worker '<id>' (run `wp nodes status` to list active workers)``. A missing lock dir is not by itself the answer — an on-demand worker sleeps holding none, so the attach resolves it through `Spawn_Coordinator::worker_channel()` and wakes it with `wake_channel()`; a wake the spawn endpoint refuses fails the attach with the endpoint's message.

`wp nodes cli` refuses to run as root, because the workers run as an unprivileged user and root-owned IPC dirs lock them out. Always `docker exec -u <user>`.

Scripted pivot sessions (`echo cmd | wp nodes cli performance.p0`) drain cleanly without a trailing `sleep`: the substrate sends a TM_EOF on stdin close and waits for the worker's echo before exiting, so in-flight responses land first.

## Stats schema

The stats live in one Row_Table, `flame-facts`, which `stats-builder.tsl.php` declares with the `Flame_Facts` schema: one SQLite file per stats-builder partition at `{base_dir}/tables/flame-facts.p{N}.sqlite`, its nineteen tables declared by `Flame_Facts_Row_Schema`. Partition N's stats builder is its file's only writer, one `ROWS` batch a flush through its `Table_Client`. `App\Stats_Query` attaches every partition's file read-only into one connection and answers from a fixed vocabulary of fields and measures, binding every value, so SQL text never enters from outside. Rows go only when their `retain` window passes, so a row a reply lacks is one that a flush never wrote, or one whose window passed.

| Table | One row per | Kept |
|---|---|---|
| `requests` | Completed request, keyed by `rid`: its bucket, start and finish, the firehose position of its record, server, URL, status, method, country, agent, worker and profiled flags, error kind, duration and peak memory | The span plus an hour |
| `urls` | URL a request names: `hash`, `server` and `path`, the path searched through an FTS5 shadow | While a `requests` row names it |
| `agents` | User agent a request names | While a `requests` row names it |
| `timings` | Bucket, server, URL, profile category and entry: `ms`, `calls` and `requests` summed, and whether the category is a listener | The span plus an hour |
| `timings_site` | Bucket, server, worker flag, category and entry, the same sums and listener flag | The span plus an hour |
| `timings_page` | Bucket, server, page, category and entry, the page's URLs' `timings` summed, with the listener flag; a timings question naming a page and no URL reads it | The span plus an hour |
| `requests_hourly` | Hour, server, status class, method, worker flag and country: `count`, `timed`, `sum_ms`, `sum_peak_mb` and `errors` summed, `max_ms` the largest | The hours covering the span plus an hour |

The span is `Bucket::window()`, the substrate's `min_lifetime` in five-minute buckets, a part bucket counted whole: a day at the default 86,400 seconds. The chart, a chart's selection and `category_window` cover it, and the hour each table keeps past it is `Bucket::RETAIN_SLACK`, 12 buckets. A `min_lifetime` below 300 makes every stats command answer an error naming the key and the `flame-facts` Row_Table fail at load. Lowering it purges the older rows at the next retention sweep, and raising it brings none back. A raise rebuilds nothing: the stats builder expires nothing until the window's start passes the watermark the shorter span left, so the window grows to the new span as time passes, and the leaderboard reads `timings_site`, slower, for as many buckets as the span grew. A cut expires the buckets that left the window at that start, with no rebuild. Only a selection of exactly the span ending at the bucket of the reply's clock ever reads `category_window`; any other selection reads `timings_site`.

Buckets are `Bucket::id()`s, five minutes each, and hours `Bucket::hour()`s, both counted on UTC. A key column holds no NULL, so `requests_hourly` files an absent status class as 0 and an absent country as `''`.

```bash
# The flame-facts files: one per partition, beside SQLite's WAL.
ls -la {base_dir}/tables/

# memcache holds what is not stats: resolve a key without reading it, then
# read one. `--porcelain` drops the key line, for piping into jq.
wp nodes memcache get --key 'table:eln-rule-hooks:<rule-id>'
wp nodes memcache get 'table:eln-rule-hooks:<rule-id>'

# Slab-level inspection, straight at the daemon.
echo "stats slabs" | nc <memcache-host> 11211

# Rotate the install salt, orphaning every Newspack plugin's memcached and APCu
# keys at once. The stats rows and the command sessions carry no salt
# and stay. The rotation asks every live worker to restart, because each
# memoizes the scope at boot; a restart that did not land warns beside the
# success line, and that worker takes the new scope on its next spawn. This
# plugin keeps no salt.
wp nodes memcache flush

# Reset the statistics: reclaim the flame-facts files, for each active
# topology that includes stats-builder.
wp nodes stop && wp nodes deactivate <topology> && wp nodes gc --force && wp nodes memcache flush && wp nodes activate <topology> && wp nodes start
```

**What memcache still holds.** Heavy log rules — hooks past `Rule_Set::INLINE_HOOK_LIMIT` (100) — tier their hook list out of the autoloaded option into the substrate Table namespace `eln-rule-hooks` (`table:eln-rule-hooks:<rule-id>`, TTL 3600, warmed on a miss from the non-autoloaded `newspack_event_logger_nodes_rule_hooks_<id>` option). It is a warm cache, not the system of record. The flame builder's auto-tune lock (`evlog:auto_disable_lock`, 5 s, through `Cache_Backend::shared_first()`) sits beside it. Outside this plugin: the SSE slot pool (host-scoped `sse:{slot}`) and each spoke broker's status snapshot (site-scoped `status:{broker}:p{worker partition}`).

`wp nodes ruleset-bench` is where that 100 comes from, and this plugin's only other WP-CLI command. It sweeps hooks-per-rule against rule count and prints each cell's three median costs — the alloptions unserialize tax, an inline read plus bind, and a table fetch plus bind — over `--iterations` timed runs (default 200). It writes only its own bench-private Table keys and never reads or touches the live ruleset, so it is safe on a running site.

## Dashboards

Page slugs this plugin owns (URL path `/wp-admin/admin.php?page=<slug>`):

| Slug | What |
|---|---|
| `event-logger-overview` | Performance overview — URL leaderboard, breakdown by server / status / category; also the top-level Event Logger menu landing page |
| `event-logger-errors` | Error log dashboard |
| `event-logger-gyroscope` | In-Flight Requests — a sortable table of the requests still running, one row each, re-rendered at the cadence the dropdown or the 0-9 keys set |
| `event-logger-requests` | Request Log — recent completed requests plus drilldown |
| `newspack-event-logger-nodes` | Application settings, registered under Settings by `Admin\Admin`, not under the Event Logger menu |

The Performance dashboard's selection lives in the query string, so every view is a shareable link: `&url=<hash>` opens a URL, `&request=<rid>` opens one of its requests, and `&search=` seeds the filter once on mount.

Hook sections and their colors come from `hook_categories.json` at the plugin root, which a site overrides through the `newspack_event_logger_nodes_hook_customizations` option: `Hook_Categorizer` serves the settings page's hook picker through `performance.list_hooks`, and the entry point publishes the merged colors and base patterns on `window.eventLoggerHookCategories`, where the Gyroscope legend takes its colors. Custom-event colors are a separate map, `Config::get_custom_colors()`, published over `Flame_Tree::platform_colors()` through `Config::span_colors()` on every one of the five pages and by the current-request tab as `window.eventLoggerCustomColors`, and alone, on the settings and overview trees, as `window.newspackNodesCustomColors`, which their event pickers read. Both the file and the merge over the option are memoized for the life of the process and only tests drop them, so an edited customization reaches a long-running worker on its next spawn.

The substrate's own dashboards are station TABS on its top-level "Nodes" page (`newspack-nodes-station`), contributed through the `newspack_nodes/station_tab_bundles` filter: Overview, Jobs, Console, Log Viewer, Config Audit, Vault, Sessions and Aggregator. `\Newspack_Nodes\Admin\Admin::register_event_dashboard_pages()` registers no page of its own; it is the `admin_menu` priority-11 seam a standalone dashboard would hook.

This plugin contributes one tab of its own: `eln-current-request`, an `overlay`-host tab labelled "Request" that summarizes THE request the overlay is riding — duration, status, errors and peak memory, plus its trace and profile — and deep-links to the full record in the Performance dashboard. `Current_Request_Overlay` localizes `{ rid, partition, perfUrl }` and enqueues the bundle on the station through the same filter, and directly on every page that mounts `<DebugOverlay>` itself — the four ELN dashboards plus whatever the substrate's `overlay_pages` registry adds, which is how another plugin's overlay page gets the tab too. Four states render, and the two that look broken are not: `idle` whenever `Log_Manager` left the rid empty — logging disabled, a root process, or no matching `log` rule — and `processing` for the beat before `Request_Builder_Node` writes the record. The tab polls each tick until the record and its flame land, so there is no Refresh button to hunt for.

Every panel's data comes from one of the three service CIs this plugin mounts on `newspack_nodes/request_graph_ready`: `performance` carries the dashboard slices plus `list_hooks` and the `set` writer, `rules` carries the editor's `dump`, `save`, `upsert`, `delete` and `reset`, and `discovery` carries one `get` command reporting the ruleset's hooks and custom events. `dispatch()` refuses a caller below the role each command declares (ADR-26) — `read` for the slices, `tune` for the writes — so a refusal comes from the declaration and never from the handler. `docs/API.md` lists every command with its arguments.

If a dashboard says "Connection lost", check in this order:

1. The page enqueues its build through the `$page_to_tree` map in `newspack-event-logger-nodes.php` — does the slug match one of the five?
2. `\Newspack_Nodes\Admin\Admin::enqueue_react_page()` returned a handle. It returns null on the wrong page or a missing bundle, and the `window.*` payloads bind to that handle, so a missing bundle ships no globals rather than half a page.
3. `restUrl` in the localized `NewspackNodesData` is bare `/wp-json/`, not pre-namespaced.
4. The relevant service CI is mounted on `newspack_nodes/request_graph_ready`, not `rest_api_init`. Every dashboard command goes to a service CI; this plugin has no `includes/rest/` directory.
5. Browser station shows the REST URL it tried. Commands ride the unified `POST /wp-json/newspack-nodes/v1/command`; SSE rides `GET /wp-json/newspack-nodes/v1/messages/stream`.

If panels are blank but the page renders, look for `performance: stats rows did not open` in the Error Log: a `flame-facts` file that will not attach, which `Row_Table_Node::read()` raises as `Table_Unavailable` — `pdo_sqlite` missing, no active topology declaring the table, or a file SQLite cannot open — answers no stats rather than an error. `php -m | grep pdo_sqlite` settles the first. The stats path is fail-soft: `App\Stats_Query` answers no rows with `available` false, so dashboards show "no data" instead of erroring.

## SSE

There is no per-plugin SSE controller layer. The substrate's `SSE_Out_Node` serves the unified endpoint `/wp-json/newspack-nodes/v1/messages/stream`; clients subscribe to one or more `<log>.p<N>` partitions and receive a 7-field message envelope per line plus an idle `heartbeat` event.

The slot pool is substrate-internal — this plugin never calls `SSE_Slot_Pool::wire()`. The endpoint inherits the substrate's concurrency cap and fails CLOSED: memcache down means HTTP 429, because the slot pool IS the rate limit.

Client-side, each dashboard rides the same backbone through `useStreamGraph`: the page's one `RemoteLink`, `_stream`, composing an `SseIn` ingress plus the shared `_http` (the `/command` boundary) and `_heartbeat` singletons, so every stream graph on a page shares one EventSource. Each log page's stream is a source `src/log-pages/sources.tsx` declares, its graph named `eln:<source>:<n>`: Gyroscope subscribes one glob (`gyroscope.*`), and the Request Log and the Error Log browse theirs through the substrate's `useGlobBrowse`, the two-level pick a glob needs — the whole glob tailed live (`completed.*`, `errors.*`), or one partition dir with a segment rail stepped through the substrate's `raw-logs` CI. `_heartbeat.target` is fixed wiring, `_http/workers`, and it pokes the Workers CI's `heartbeat` command every 15 seconds per live lease, which calls `SSE_Slot_Pool::touch`. `ls -al _stream:` in the debug overlay lists each stamp's Tee and the views it feeds.

Per-line shape mapping lives in the dashboard's own view node, so the view is the single place that knows the envelope-to-render-entry mapping: `shapeRow()` in the two `LogStreamViewNode` subclasses (`request-log-view-node.ts`, `perf-errors-view-node.ts`) and `fill()` in `gyroscope-view-node.ts`, which mutates a request map rather than a ring.

Unexpected 429s mean the slot pool is exhausted. The slots are HOST-scoped, so read them with the `--host` flag: `wp nodes memcache get --host sse:0`. The owner token lives at `sse:{slot}`; the identity it was issued to lives at `sse:{slot}:lease:{owner}`.

Clients reconnecting every few seconds mean the slot lease is expiring. The browser pokes every 15 seconds and `sse_slot_ttl` defaults to 60, and a configured value below 45 is raised rather than honoured — that floor is three poke intervals, sized so a client spending one of them on a re-auth round trip is not fenced. The server's `check_slot` inspects the lease on every drain iteration and never refreshes it, because only an owner-matched `workers heartbeat` may: a stream lives exactly as long as its client keeps saying so, and one that stops poking loses the slot at the TTL however long it stays open.

## Querying the stored record: the MCP endpoint

This plugin registers exactly one REST route of its own: `POST /wp-json/newspack-event-logger-nodes/v1/mcp`, a JSON-RPC MCP server (`PROTOCOL_VERSION 2025-06-18`) declared on the substrate's `Mcp_Door` wrapping eleven commands that already exist — eight `performance` reads plus `rules.dump`, `rules.upsert` and `rules.delete`. It is the fastest way to interrogate one record without a browser.

| Tool | Verb | Answers |
|---|---|---|
| `grep_requests` | `performance.grep_requests` | Pattern-search recent firehose traffic; a bounded summary per match (`rid`, `url`, `method`, `ts`, `match_count`, `first_match_excerpt`) |
| `search_requests` | `performance.search_requests` | Locate one rid by its request row: `{ rid, url_hash }` |
| `dump_request` | `performance.dump_request` | Full request plus flame data for a rid, read at the place its request row names; a rid that has no row is not found |
| `dump_url` | `performance.dump_url` | One URL's stats, its 500 newest requests across partitions, the aggregate flame rebuilt from the newest 100's stored flames |
| `performance_query` | `performance.query` | Any group, filter and measure `Stats_Query` names, over the request or timing rows; a top-N by window functions |
| `performance_urls` | `performance.urls` | The table of pages: every URL-set fact under the filters it applied, and a page's URLs under `--page=<page hash>` |
| `performance_overview` | `performance.overview` | Site totals, the servers seen and the category leaderboard over the chart's span |
| `performance_ask` | `performance.ask` | `Findings` for one picker descriptor — `overview:`, `url:`, `request:`, `span:`, `entry:` or `category:` |
| `dump_rules` / `rules_upsert` / `rules_delete` | `rules.*` | The per-URL logging ruleset |

`grep_requests` and `wp nodes reqgrep` share one engine, `Reqgrep_Core`, so they agree byte-for-byte on which lines belong to which request and when it is complete.

Four symptoms are specific to the endpoint. A 401 means the `Bearer <handle>.<secret>` credential named no live session, or a session an OAuth grant minted for another resource — sessions live in a Table on the backend `sessions_backend` names, `sqlite` or `wpdb`, so a salt rotation leaves them alone; `wp nodes session revoke --all` revokes them all, so reissue after that. A 429 means the session spent its budget in the slot `mcp:newspack-event-logger-nodes/v1:<handle>`; the substrate's [MCP doors](https://github.com/Automattic/newspack-nodes/blob/v2.129.0/docs/API.md#mcp-doors) section gives the budget and when a slot frees. A 503 carrying `rate_limit_unavailable` means `Rate_Limit` could not meter: `Cache_Backend::shared_first()` found neither memcached nor APCu, or the slot read failed, so check the cache backend (`wp nodes doctor` reports it) before the session. A 403 carrying `newspack_nodes_not_fleet_site` means the request reached a multisite SUBSITE: the fleet is network-global, so `Bootstrap::fleet_gate()` admits the main site alone, and that check runs before the credential does.

The session's scope is a ceiling, never a grant: `tools/list` offers only what the scope covers, and a manage-scoped session minted by a user who can do nothing still does nothing.

## Hub / spoke routing

A node is a hub when an active topology's own top-level frontmatter declares `var is_hub = 1`, which `Config::resolve_eln_token( 'is_hub' )` reads; the stock `hub` and `aggregator` declare it. A custom topology that includes either and reads as a spoke is missing its own declaration, because an included file's frontmatter is skipped. That accessor is the only way in — the reader behind it is private, so a `wp eval` aimed at it throws a PHP Error. There is no operator toggle, and `tests/unit/RetiredConfigKeysTest.php` guards `enable_aggregator` and `enable_workers` against coming back as one.

Every node dispatches its own `k:"job"` entries against `newspack_nodes/job_handlers`. The hub additionally runs `aggregator`, whose `spokes` `Vault_Group` builds one substrate `HTTP_Source_Node` broker per member of Vault group `spoke`; `aggregator-sse` builds a `Remote_Source_Node` instead. Each broker pulls its spoke's firehose and `sources:php`, an `HTTP_Source_Node` by fetching blocks over `/command` and a `Remote_Source_Node` on one SSE stream; this plugin's `Remote_Job_Rewrite_Node`, the firehose source's target, rewrites the ingested `k:"job"` lines to `k:"remote_job"`, which the hub's `Job_Worker_Node` dispatches against the separate `newspack_nodes/remote_job_handlers` map, and the `sources:php` source lands in `php-errors.p0` beside the hub's own error log. A spoke joins by a Vault edit, and its credentials live in the substrate Vault.

The hub's other sweep is `Discovery_Collector_Node`, mounted by `hub-control`: it mints one signed `discovery.get` per spoke on its own tick, which that topology sets to 300 seconds, and union-merges the replies — every hook each spoke's `$wp_filter` holds a callback on — into the `discovered_hooks` staging option the rule editor's hook picker offers. It writes no rule, so an empty picker on a hub is this tick — the collector needs the same per-spoke `HTTP_Out` nodes settings-sync uses.

Diagnostic flow:

```bash
# Is this node a hub? Declared by an active topology's frontmatter.
wp nodes types                 # active topology groups the fleet spawns
wp nodes status                # every catalog topology plus what is live

# The stats builder answers it directly, per partition.
echo 'request stats-builder GET_STATS' | wp nodes cli performance.p0

# One broker's own reconnect/backoff snapshot. The second token is the broker
# name, the third `p` and the worker partition; each reader's cursor rides the
# probe channel, not this snapshot.
wp nodes memcache get 'status:spoke-1:p0'
```

The aggregator's read side is the substrate `aggregator` CI, whose three commands are `summary`, `list_servers` and `probe`. It is reachable from the Aggregator tab on the station; hand-rolling a `curl` at `/command` is not a shortcut, because the body must be JSONL of 7-element positional `Message` arrays AND every command carries an HMAC `auth` envelope that the endpoint verifies before dispatch. Spoke credentials are managed through the substrate `vault` CI.

Two ageing rules decide what that `status:` key says. The broker writes its snapshot through `Publishes_Status::publish_status()` when it changes and at least once every `Remote_Broker_Node::HEARTBEAT_INTERVAL` (15 seconds), checked on each housekeeping tick, which is the Router's one-second tick, and writes it with the broker's `status_ttl()` of 300 seconds — so a hub worker that dies leaves its last snapshot standing for five minutes, and the Aggregator tab keeps reporting that spoke `connected` until the key expires. Once it does, `Aggregator_CI_Node`'s `list_servers` reads an empty partition and the server falls to `down`. The rest depends on the broker. `HTTP_Source_Node::publish_connection()` reports `connected` while the spoke answered a fetch or a catalog ask within four retry intervals; `last_response` and `last_rtt` are the latest answer's and stay after it ages, so judge an `HTTP_Source` row by `connected`, and `last_error` is the first that stands of the last transfer's error, a refused catalog and a refused fetch. `Remote_Source_Node::publish_connection()` nulls `last_response` and `last_rtt` unless the stream is connected AND the last reply landed within four `Remote_Broker_Node::HEARTBEAT_INTERVAL`s (60 seconds), so the Status badge cannot latch on a stale timestamp: a null RTT on an otherwise live row is that rule rather than a failed heartbeat. Its `last_error` survives a successful heartbeat instead of being blanked, republished from `SSE_In::connection()`, because the command channel can answer while the stream is down.

If a hub is missing entries from a spoke, read that `status:` snapshot — but read it for churn, not for the gap. A reconnect resumes from the cursor the last forwarded record's breadcrumb set, so a bouncing spoke costs duplicates rather than records. A real gap means the spoke reaped the segments the hub's cursor still pointed into: `Consumer_Node::normalize_cursor()` then snaps that cursor to the oldest segment left, and everything between the two is gone.

## Reading the stats builder's narration

The stats builder tells what it writes on the worker's own record, the `restapi` record of `/wp-json/newspack-nodes/v1/workers/spawn`, and only where a rule covers that route. Every counter is in the `m` — a span's on its `(complete)` — a head then `<n> <name>` pairs joined by ` · `, zeros left out, because `m` is what a stored record keeps; a span's time is its `duration_ms`. Read them with `wp nodes reqgrep 'stats writes'`, or open a worker record in the Requests dashboard, where each span nests what it ran.

- **`stats writes`**, a point, one a minute while the builder writes or skips gone records, and one at the stop: `12 flushes · 3480 requests · 40 records gone`, the flushes since the last line, the requests they wrote to `flame-facts`, and the flames skipped because their record is gone.
- **`stats sweep`**, a span around a clean stop's flush, its `(complete)` reading `stopped`, with the stop's `stats writes` line nested inside it.

A steady worker lifetime tells about ten lines. `GET_STATS`'s `narration` shows the counters the next line will carry.

The request builder narrates on the same record, through the same `Narration` trait:

- **`requests writes`**, a point once a minute and at a clean stop: `lines` assembled, request-builder narration aside, `records`, `summaries`, `errors` and `alerts` written, then each kind of line dropped and each envelope let go before it completed. `orphan lines` climbing means lines arriving for envelopes this worker never opened — a respawn mid-request, or partitions reshuffled; `gap lines` and `duplicate lines` are the sequence check refusing lines; `runaway lines` are a request past the stack-depth cap; `no-url records` completed without a `request` line and were never written. `timed out` counts envelopes the clock let go, `crowded out` those a full newest bucket pushed out — raise `bucket_size` if that climbs — and `dropped` those of either that never carried a URL and so were not written. `folded entry_budget` counts folds where the pool crossed its budget and the largest envelope paid, `folded max_entries_per_request` those where one envelope crossed its own cap, each beside the raw entries they reclaimed; frequent `entry_budget` folds on small requests mean the budget is too small for the traffic.
- **`requests checkpoint`**, a span for a checkpoint whose carry moved since the last one told — a line folded in that is not request-builder narration, an envelope let go, a purge or a restore; a quiet builder's checkpoints say nothing: envelopes, the raw entries they hold, and how many folded. Its `duration_ms` is the snapshot's cost; entries near `entry_budget` mean the next fold is close.
- **`requests restore`**, a span at a respawn: what came back.
- **`requests expire`**, a point per operator `purge`: `purged` and how many envelopes it dropped.

The overview-prefetch job tells its time on its own record, `/jobs/eln_overview_prefetch`, with plain spans rather than narration: a **`prefetch answer`** per stored question, labelled with its name in `stored-answers.json` (`prefetch answer: chart_by_server`), then a **`snapshot build`** closing `published` or `no partition file`, holding `snapshot group`, closing on the table that answered it, `urls_window` or `requests`, `snapshot copy`, `snapshot pages` (the fold of `urls` into `pages`), one `snapshot index` per index, each of `pages`' sort indexes and `urls_page`, labelled with its name, and `snapshot totals`. The architecture guide's table of the job's spans says what the build's own time holds.

A performance command tells where its time goes inside its command span (`Performance_CI dump_url command`), and a prefetch answer inside its own, with one span per read: a **`stats query`** per `Stats_Query` read, labelled with its source, groups and a page's offset (`timings by category,listener offset 1000`, `requests newest`, `requests by rid`) and closing on the table that answered it and its rows, `urls_window: <n> rows`, or `unavailable`; a **`flame lookup`** per partition a request's or a URL's flames are sought on, labelled with its partition (`flames.p3`) and closing `<n> of <m> found` or `cut`; and a **`grep scan`** per firehose partition `grep_requests` drains, labelled `firehose.p0` and closing `<n> lines`, plus ` · cut` where its budget ran out. A command's self time is then the time outside all of them.

## Reading the owner tables

`dump_request` carries `owners`, `dump_url` `aggregate_owners` and `overview` `owners`: each owner's self time, so the rows add up to the part of the request's duration that spans cover. A bracketed name is the code that ran, `theme:<slug>` for a theme, `mu:<slug>` for an mu-plugin, `dropin` for a drop-in, `platform` for the host's own code in `/wordpress/`, `core` for WordPress, and the rest plugin slugs.

- **`core`** also holds a top-level hook's own time once one of its listeners is timed: the rest is `WP_Hook` dispatching them.
- **`(unowned)`** is time in frames that name no owner and do not sit under any owned frame: on a web request, a top-level hook that timed no listener, a custom event, the logger's own spans outside any listener. That covers a plugin's listener on a hook the rule does not mark significant, because only listeners on significant hooks are wrapped. A job's own frame is its handler's owner, named on its `process (start)` as `[<owner>] <handler>`, so a job shows `(unowned)` only when the handler maps do not hold its handler or the roots do not hold the handler's file.
- **The time outside every span** is not listed under any owner: it is the share bar's unfilled remainder, the request's duration less every span the record holds. It grows when hooks are untimed or a fold dropped detail.
- **To shrink `(unowned)` and the uncovered time,** mark the lifecycle hooks significant: the rule editor's "Measure plugin time" adds them, `sql` and `http`, and switches on Log queries, Log HTTP and Log plugin loads. Save the rule, then read a request it logs.
- **The Overview and URL tables read per request.** `ms_per_request` divides by every timed request folded, so a plugin that runs on one request in ten shows a tenth of its cost. A table that is missing after an upgrade is the old snapshot, or stats still refilling after the schema reset.

## Common failure modes

**Dashboard 429s immediately.** Service-CI commands carry no throttle of their own, but `/command` does: `HTTP_In_Node::RATE_LIMIT_BURST` is 30 POSTs per `RATE_LIMIT_WINDOW_S` (1 second) per user, metered by the substrate's `Rate_Limit` and tunable through the `newspack_nodes/command_rate_limit` filter. A 429 on a `/command` POST is that budget, not a per-CI limit. With neither memcached nor APCu answering, `/command` admits and logs `Rate_Limit: /command rate limit unavailable` once a window, so the dashboards keep working unmetered; a 429 on `/messages/stream` is the SSE slot pool.

**The time axis comes from the answer, never from the page.** Each chart draws the buckets its `query` answer echoes in `filters.bucket` (`answerSlots()`), the span's five-minute buckets ending at the current one unless a selection names others, so a browser clock off by a minute moves nothing. A chart with no series drawn before its first answer is an answer that has not arrived yet.

**A chart says "No … data in this window." while traffic flows.** Read the `query` answer's `available`: false means the stats files did not open, and the worker or request logged `performance: stats rows did not open` with the reason — `pdo_sqlite` missing, no active topology declaring `flame-facts`, or a file SQLite cannot attach. True with no rows means the rows hold nothing for that question; ask `GET_STATS` on `stats-builder` whether its buffer is writing and how many flames found their record gone, and `dump flame-facts` for the Row_Table's counters.

**`reqgrep --recent` shows nothing but the firehose is being written.** Three possibilities. First, `Log_Manager` never started: `enable_logging` is off, or the process is root (`posix_geteuid() === 0` returns before the matcher is even built, because root-owned segment files the web user could never append to are worse than no logs). Second, the firehose path doesn't match — check `Newspack_Event_Logger_Nodes\Config::get_logs_directory()`. Third, none of the ruleset's rules matches the URL: `Log_Manager` resolves one governing rule per request through `Rule_Matcher`, and no match — or a `skip` rule — writes nothing. **Empty means empty**: an absent ruleset logs nothing, because there is no implicit `/` log-all baseline. Read it through the `rules` CI `dump` command or `wp option get newspack_event_logger_nodes_rules`. The shipped default seeds a `/` log rule alone; the substrate's own endpoints and `/wp-cron.php` log as worker traffic.

**The Error Log is empty while the substrate is printing warnings.** `Diagnostics_Bridge` listens on the substrate's `newspack_nodes/stderr` seam and logs each line to the ACTIVE request under the keyword the seam names. A `stderr` entry is what `Request_Builder_Node` routes to its errors target; a worker's routine stop arrives as `worker (stop)` and stays out of the Error Log by design, so look for it in the request's detail. With no started request logger — an unlogged URL, a CLI process, a root process — the line is dropped here. A `Core::stderr()` line still reaches the PHP error log through the substrate's own handler; a routine stop does not, so it is then recorded nowhere. Fleet alerts never take this path: the substrate journals those into `alerts.p0` itself.

**A record's timeline starts late and names no plugin loads.** The `00-newspack-profiler.php` mu-plugin drop-in records the moment PHP began the request and times each site-activated plugin's load; `Log_Manager`'s constructor consumes `request_ts` and `request_time` from the `$newspack_profiler` global and stamps `process (start)` with that moment. Without the drop-in installed under `wp-content/mu-plugins/`, the record begins where `Log_Manager` emitted its first line, deep in bootstrap, and carries no plugin rows at all.

**A record times PHP and nothing below it.** Per-rule knobs decide how deep a logged request is instrumented, and every one is off unless the rule sets it.

| Knob | Default | What it adds |
|---|---|---|
| `log_http` | off | An `http` span per outbound request, between `pre_http_request` at `PHP_INT_MAX` and `http_api_debug` at `PHP_INT_MIN`. A short-circuited request opens nothing, because WordPress returns it without firing the close |
| `log_plugin_loads` | off | A `{slug} plugin` span per site-activated plugin, measured by `00-newspack-profiler.php` and written by the deferred bootstrap at `plugins_loaded` -11001 (`Log_Manager::flush_plugin_loads()`). The mu-plugin times them either way; the knob gates only the flush, so turning it off costs nothing and measures nothing |
| `log_queries` | off | A `sql` span per query, between `query` and `log_query_custom_data`. It defines `SAVEQUERIES` for the life of the process and costs two entries per query |
| `trace_hooks` | off | The calling frame on each hook entry's `l`, so one hook firing sixteen times splits into a flame node per caller |
| `trace_callers` | off | A deep backtrace on the start entry's `caller` field, on hook, query and HTTP spans alike, budgeted per CALLER of each hook, statement shape and URL, and reset for each job — a stored `true` is a count of 1 |
| `log_memory` | off | `peak_mb` on every span's close; the terminal carries it either way |
| `flush_every_line` | off | A flush after every line, so a killed process keeps what it wrote |
| `log_context` | off | The close's `request_context` entry |
| `log_cache` | off | The close's `objectcache` row |
| `log_resources` | off | The `resources` samples at the open and the close; a record without them has no CPU bounds on its gaps |
| `log_php_errors` | off | A `php (warning)`, `php (notice)` or `php (deprecated)` row per distinct level, file and line, carrying `file`, `line`, `owner` and `silenced`, and a `php errors` row at the close counting the repeats. A site whose `00-newspack-profiler.php` is older than the plugin misses errors raised before the logger boots |

Both span pairs name their CALLER, never the host or the table, because one host answers nothing when every call goes to the same one. Edit the knobs through the rules editor or the `rules` CI's `upsert`: a record carrying no `sql` rows means `log_queries` is false on its governing rule, not that the bridge broke.

**A record arrives as a head and a tail around a marker, or stops mid-flight.** Three bounds inside `Request_Builder_Node` do it, none of them a config key. Two are positional arguments — `max_entries_per_request` at index 3, `entry_budget` at index 2 — and `request-builder.tsl.php` passes only the first two positionals (`100 3`, the bucket size and the bucket count), so both run at their defaults. The third, `MAX_STACK_DEPTH`, is a private constant that a topology cannot move. `max_entries_per_request` (20,000) folds the ONE envelope that crossed it, which ships `flame` and `folded` plus `FOLD_KEEP_HEAD` (10) head entries and `FOLD_KEEP_TAIL` (10) tail entries rejoined around `entries (aggregated)`. The tail is in arrival order and evicts only unkept rows, so every kept row stays in it where it arrived — the lines a producer marked `keep`, and the `(complete)` of every span the kept head left open — and a folded record legitimately carries more than twenty rows. `entry_budget` (50,000) counts the raw entries of every unfolded envelope in flight and folds the largest of them when the pressure check crosses it; a folded envelope is bounded already and never folds again. `MAX_STACK_DEPTH` (50 open spans) marks a request runaway instead: it stays visible in the in-flight view and stores no further entries, then leaves on the ordinary bucket rotation.

**`INFO: duplicate message: expected #N, got #N-1`.** `Request_Builder_Node` validates a per-request sequence number and drops any line it has already counted, so the warning names a record the reader delivered twice. Suspect the `Deferred_Clean_Stop` bracket first — a forward in `Request_Builder_Node::fill()` or `Flame_Builder_Node::fill()` running outside `deferring()`, or outside `guarded()`. Either lets a cooperative stop unwind while the record's downstream write has already landed, so the consumer's cursor commits short of it and the successor replays it. A stop carrying a failure is replayed on purpose, and the warning then says the replay reached a record this node had already counted, which is the idempotence doing its job. `guarded()` is what defers the stop; `deferring()` around it is what makes the deferral per-message.

**Rules rank by shape, not by length.** `Rule_Matcher` ranks query-bearing patterns above exact patterns above prefixes, and length breaks ties only WITHIN a rank, case-insensitively. A `/` rule never overrides an exact skip whatever the list order.

**A rule's hook list shrank on its own.** Auto-tune wrote it. `Flame_Builder_Node` decides which hooks and custom events have passed a rule's `auto_disable_threshold` (occurrences per request) or earned promotion past its `auto_protect_time_threshold` (mean ms per call), and its owned `flame-builder:auto-tuner` sibling edits the one rule named by `rule_id` and saves the whole ruleset through `Rule_Set::save()`. Both thresholds default to 0, which is off, so a rule that never set one is never edited. A hook the rule also lists under `significant_events` is protected and survives however noisy it got. `request flame-builder GET_STATS` reports `auto_tune_pending_count`, the decisions accumulated but not yet emitted.

**Worker positions or consumer lag look stale.** Positions come from the `topicprobe.p0` partition, which `Topic_Probe_Node` sweeps into on the cadence `topic-probe.tsl.php` declares (15 seconds) — never from memcache. A record exists only while a worker is running to write one, so `Topic_Probe_Node::stale_after_s()` (two missed sweeps, so 30 seconds) judges liveness by age, and a stale row has its lag recomputed off disk. Stale rows therefore mean the writer is gone, not that the cache is cold.

**Job handler appears not to fire.** Register on the right filter: `newspack_nodes/job_handlers` for local dispatch of `k:"job"` on every node, `newspack_nodes/remote_job_handlers` for hub-side dispatch of spoke-aggregated `k:"remote_job"`. The two are independent registrations and the wrong one is a silent miss. Then check the Job Router's ingress — `firehose:consumer` carries small jobs with the body nested under `m`, `jobintake:consumer` and `jobfeed:consumer` carry large ones flat. A large job sent through `Log_Manager` is truncated at `MAX_DATA_SIZE` (3840 bytes, headroom under PIPE_BUF so a lock-free append stays atomic): `fit_data()` marks the entry `truncated => true` and trims a string `m` or drops an array one, leaving the keyword `k` untouched so the span still opens. Nothing is written to `error_log` — the entry itself is the notice. The stripped body then reaches the router carrying no handler and reads there as an invalid-handler warning. Use `\Newspack_Nodes\Job_Intake::queue()` instead. The router itself holds no size gate and no age gate: `Age_Sieve` between it and `jobs:partition` owns staleness, and both job topologies declare it at 900 seconds with the rate-limited drop warning on. A sieve drop is invisible to every counter — `Age_Sieve_Node::fill()` returns before `parent::fill()`, which is where the count increments, so `jobs:sieve`'s `ls -c` figure counts what it FORWARDED and what it dropped is never counted anywhere: no dead letter, no alert row. The warning is the only trace, and with `should_warn` on each drop calls `print_less_often( "WARNING: age > 900 - dropping messages" )`, whose throttle key is that fixed text — so it prints once per node per log window and carries no count. Read it back with `dmesg` in the worker's REPL, off the `newspack_nodes/stderr` action, or in `error_log()`. A `jobs:sieve` count frozen under a climbing Job Router count is a sieve dropping everything. A job queued with `delay` or `not_before` never reaches that path until it is due: `Job_Intake` parks it in `jobdelay.p0`, and only `Job_Delay::sweep()` — hooked on `newspack_nodes/periodic` — delivers the due entries into `jobintake` and circulates the rest, so a stalled cron holds every delayed job.

**Settings sync silently doing nothing.** Fan-out is the substrate `Settings_Sync_Node` graph in the `hub-control` topology. An option change always records a settings event: `Settings_Event_Writer` appends it to `settings.p0`, which `settings:consumer` tails. Nothing fans it out unless `hub-control` is live AND the spoke has per-spoke `HTTP_Out` egress. `hub-control` ships that egress as `settings`, a `Vault_Group` over Vault group `spoke`, whose `settings:<id>` children ARE the egress — that IS the structural gate. If the sync didn't fire, the producer ran fine: check `wp nodes status` for a live `hub-control.p0` and confirm the spoke's child exists. The quickest tell that one spoke is missing out is on the hub itself: a record from that spoke whose `rule_id` is foreign to the hub's ruleset. Compare the record's `rule_id` with the ids `rules dump` (MCP `dump_rules`) returns; a spoke still logging under a rule the hub no longer holds is not getting settings, and the usual cause is the spoke missing from Vault group `spoke`. `settings-sync` fans out itself rather than through a Tee, because re-addressing a signed command after the mint makes it verify nowhere.

**Cache warmer.** The refresh-ahead cache warmer is its own plugin, `newspack-cache-cozy`. Debug it from that repo.

## Inspecting on disk

`{base_dir}` is `\Newspack_Nodes\Config::get_base_directory()`, which resolves the substrate's `base_directory` key through the usual layers — schema default `/tmp/newspack-nodes`, then each config file, then the stored option. Both eve installs take the schema default, each in its own container, so `eve-pyrobase1-1` and `eve-gyrobase1-1` hold separate trees at the same path; read a tree from its own container, and the resolved path off `wp nodes doctor`. Every partition is a directory named `<log>.p<N>` — the flat partition-in-name layout — holding numbered `<segment_id>.log` segments.

```bash
# The Log_Manager firehose. Lines are 7-element positional Message envelopes;
# VALUE (index 6) is the entry hash, KEY (index 5) the request id. Segment ids
# climb and old segments are reaped, so read the newest rather than `0.log`.
tail -c 800 "$(ls -t {base_dir}/logs/firehose.p0/*.log | head -1)"

# Request_Builder output. Assembled requests, one per line; each request's
# row in the stats file names the segment, offset and length of its record.
ls -la {base_dir}/logs/requests.p0/

# Its three side channels: fleet alerts, error/warning/stderr lines, and the
# Gyroscope feed. That last one carries both halves of the live view — the
# hidden Request_Flight sibling's in-flight snapshots, and each finished
# request through completed:tee, which is what retires a row.
ls -la {base_dir}/logs/alerts.p0/ {base_dir}/logs/errors.p0/ {base_dir}/logs/gyroscope.p0/

# The Tee's other leg: compact per-request summaries driving the Request Log.
ls -la {base_dir}/logs/completed.p0/

# Flame_Builder output: the flame trees backing the drilldown, indexed with a
# sibling `.idx` (`flame-index`); and Stats_Builder's flame-facts SQLite files.
ls -la {base_dir}/logs/flames.p0/ {base_dir}/tables/

# Job ingress, the delayed-job park, and the routed queue. jobdelay is the
# fixed single partition every enqueuer writes a not-yet-due job to.
ls -la {base_dir}/logs/jobintake.p0/ {base_dir}/logs/jobfeed.p0/ \
       {base_dir}/logs/jobdelay.p0/ {base_dir}/logs/jobs.p0/

# Substrate-owned, but read constantly while debugging this plugin: consumer
# positions, recorded settings events, and the Job_Probe's dispatch stats.
ls -la {base_dir}/logs/topicprobe.p0/ {base_dir}/logs/settings.p0/ {base_dir}/logs/jobstats.p0/
```

## Related Skills

- `event-logger-nodes-workflow` — implementation workflow.
- `event-logger-nodes-review` — application contract checklist.
- `nodes-debugging` (in newspack-nodes) — substrate REPL, worker health, log layout.
