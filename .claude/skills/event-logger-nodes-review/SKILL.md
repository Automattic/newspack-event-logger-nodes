---
name: event-logger-nodes-review
description: Review a newspack-event-logger-nodes diff against the application's gates. Use on "review this diff", before a push or merge, and after any change to `Log_Manager` or a firehose writer, a `Job_Intake` caller, `Job_Router_Node`, `Stats_Builder_Node`, `Flame_Builder_Node`, `App\Stats_Query`, `Rule_Set`, `Settings_Schema`, a service CI or MCP tool, a dashboard under `src/`, a topology, or hub/spoke routing.
argument-hint: "[file or class]"
---

# Event Logger Nodes Review Checklist

The application gates. Substrate concerns — PIPE_BUF discipline, lazy init, FROM stamping, TM_STRUCT typing — live in newspack-nodes' `nodes-review` skill and apply transitively here.

## When to Use

After any diff touching files under `newspack-event-logger-nodes/`. Run BEFORE pushing or merging.

## Gates (high-impact first)

### 1. Job_Intake for >4KB, firehose for ≤4KB

`Log_Manager::message()` fits every firehose line under `MAX_DATA_SIZE = 3840` bytes, measured on the encoded ENTRY rather than on the caller's data, because the cap has to bound what the wire carries. That is headroom under PIPE_BUF (4096), which is what keeps a lock-free append atomic against every other writer on the multi-writer log. It is a size budget for atomicity, not tidiness.

`fit_data()` handles an oversize map by setting `truncated => true` and trimming the `m` value in a loop — starting at the cap and taking 90% of the length each pass, **re-encoding every step**, because JSON escaping expands bytes and a byte-count subtraction can still land over the cap. When the encoding still exceeds the cap at every length, `m` is dropped outright and every other key survives, `l` and `caller` included. Only the floor drops them, reached when those keys alone still exceed the cap: it keeps `n`, `k`, `ts` and `truncated` beside a 1000-byte slice of the encoded entry. The category `k` is never renamed at any step, because a `" (truncated)"` suffix breaks `Flame_Tree::PATTERN_START` and a trimmed span would never open at all.

Large payloads belong on the substrate's `\Newspack_Nodes\Job_Intake::queue( $handler, $id, $parameters, $key = null, … )`. It auto-locks and writes through an `allow_large_writes()` Partition up to `Job_Intake::MAX_JOB_SIZE`, 32MB.

A new producer of potentially-large jobs routed through `Log_Manager` is broken: the handler never sees a parseable payload, and nothing but the entry's own `truncated` flag says so. Check whether `wp_json_encode( $payload )` can exceed 4KB; if it can, it must use `Job_Intake`.

**`Job_Router_Node` holds neither a size gate nor an age gate**, and a diff adding one there is a fourth number to keep in step with three that already bind: `Job_Intake::MAX_JOB_SIZE` at the write, `MAX_DATA_SIZE` on the firehose entry, and the Partition where the line lands. `HANDLER_NAME_PATTERN` is its only rejection of a body's own claim, and it is what stops an aggregated spoke string from reaching jobs.log as a dispatch key. Staleness belongs to the `Age_Sieve` the topology wires downstream. What the router must forward is every `Job_Intake::DISPATCH_FIELDS` key the body carries — `retries`, `attempt`, `batch`, `key` — because `Job_Worker_Node` reads them back to decide a retry and settle a batch, so dropping one disables both silently.

### 2. The firehose wire contract is shared with a Perl producer

`Log_Manager` and `Gyrobase::Log` (`services/gyrobase/sources/newspack-gyrobase/Gyrobase/Log.pm`) write the SAME `environment_v3` line into one firehose, so a single parser decodes both. Four values must agree, each a hand-maintained copy in its own standalone repo, and all four in `includes/class-log-manager.php`:

| Value | What must match |
|---|---|
| `ENV_ALLOWLIST` | 32 `$_SERVER` keys, membership AND order |
| `ENV_VALUE_MAX` | 256 bytes per value |
| The elision marker `log_environment()` appends to a capped value | U+2026 on both sides |
| `URL_REDACT_PATTERN`, `URL_PARAMETER`, `CONTROL_CHARS` | Byte-identical bodies and flags |
| `url-redaction.json` | Both copies identical, and both redactors give its expected output on every case |
| `driver-error.json` | The substrate's and gyrobase's copies identical, and `Driver_Error::shape()` and `Gyrobase::Log::driver_error` give its expected bytes on every case |

Neither plugin can host the check — only the dndocker tree sees both producers. `tools/check-firehose-parity.py` is it, and ELN's `pre-push` runs it whenever this tree is the checkout. It also refuses an allowlisted key that reads as a secret.

Those rows, the `sql-shape.json` and `signature-shape.json` copies, plus where each producer applies the redactor (with no query test of its own), that both strip the request URL of control characters, and that neither redacts a query shape or a queued job body, are the whole of what it compares. `MAX_DATA_SIZE` (3840) is not among them and the script never reads it, because the Perl side bounds a different thing: `$MAX_LINE_SIZE` is PIPE_BUF itself, 4096, applied to the PACKED LINE rather than to the encoded entry, and its overflow path replaces `m` with a `(truncated, original N bytes)` stub instead of trimming it in a loop. Moving 3840 therefore draws no mechanical warning: reason the two producers against `Log.pm` by hand.

**Cap AFTER redaction.** Reversing the two would let a truncation expose the tail of a secret the redaction covered. A diff editing either side alone ships two producers writing different lines.

### 3. Stats reads fail soft, stats writes raise, SSE slots fail closed

Three paths with deliberately different behavior (decision 3):

- **`App\Stats_Query`**, and anything reading stats for a dashboard: a read whose `flame-facts` files will not open catches `\Newspack_Nodes\Table_Unavailable` and nothing broader, logs `performance: stats rows did not open` once a window, and answers no rows with `available` false, so dashboards display "no data" rather than erroring. Any other failure fails the command loud, and a diff widening that catch hides it.
- **The stats builder's write** raises: a `ROWS` batch the Row_Table refuses or leaves unanswered, or any other failure in `flush()`, becomes a plain `Worker_Should_Stop` carrying the cause, and the buffer stays, so the `flames:consumer` commits nothing past it and the successor replays the batch's flames. A diff that logs and drops a failed batch loses those requests for good.
- **The SSE slot pool**: fail CLOSED. A backend outage means new connections get HTTP 429, because the pool IS the rate limit. `SSE_Slot_Pool` is a substrate class (`newspack-nodes/includes/class-sse-slot-pool.php`); the ELN-side gate is to leave its invariant alone.

Code that throws from a stats read, swallows a failed stats write, or swallows errors in the slot path, has them inverted, and a diff unifying the two into one error-handling style breaks whichever half it converts.

### 4. Cached state goes through the substrate's `Table_Node`

The stats live in the `flame-facts` Row_Table `stats-builder.tsl.php` declares, one SQLite file per partition, and `Stats_Builder_Node` is its only writer. The builder writes it by message, one `ROWS` batch per flush through the `Table_Client` its owner built, and its `fill()` hands a Table's reply to `accepts()` before anything else, so a reply is never folded as a flame. It reads each flame's record back from `requests.pN` at the flame's `request_at`, through a private `Partition_Node` it never publishes, and reads its own partition's rows back through `Sqlite_Arm::open_rows()` to expire and rebuild the category window. A flame whose record is gone is skipped and counted as `records_gone`, never dead-lettered; a record keyed to another rid throws and dead-letters the flame. A diff that dead-letters a gone record copies every pruned flame of a first-start replay into the dead-letter log. `App\Stats_Query` reads every partition's file read-only, in one connection, through `Row_Table_Node::read()`. `Rule_Set` reaches its pointer-tier hooks the other way, through `Table_Node::table( TABLE_HOOKS, TABLE_TTL )`, an `auto` Table on the shared cache tier.

Push back on a diff that opens a SQLite file or a PDO handle of its own, calls a `Cache_Backend` arm for stats, builds a stats Table outside the topology (decision 37's URL snapshot is not a Table: `Url_Snapshot` builds it through `Row_Table_Node::build()` and opens it through `Row_Table_Node::open_snapshot()`, by name, the substrate's two paths for a file a job publishes whole, and uninstall erases it through `remove_snapshot()`; its four other stored answers are JSON rows in the snapshot's `answers` table, living and expiring with the file, so a diff giving them a store of their own, wpdb or a Table, is the one to push back on), hardcodes a server list, constructs a second `\Memcached`, adds a cache constructor parameter, or type-hints a cache interface. There is no `Cache_Interface` and no `Memcached_Cache` to inject.

The cross-worker auto-tune lock in `Flame_Builder_Node::apply_auto_tune()` is an `add()` on `Cache_Backend::shared_first()`, memcached else APCu, so it engages on an APCu-only host; with neither it fires unlocked, single-process. A diff reaching for `Core::$memd` there makes the lock memcached-only, so it never engages on an APCu-only host.

### 5. Flushing is the substrate's one button

`Cache_Backend::rotate_salt()` moves the install scope for every Newspack plugin's memcached and APCu keys at once; a Row_Table's rows carry no salt, so the SQLite stats rows stay, and deactivating the topology and running `wp nodes gc --force` is what deletes them. There is no `flush_all()`. `wp nodes memcache flush` and the admin's "Flush Caches" button are the two callers.

The scope is memoized per process, so a live worker keeps writing the OLD prefix until it respawns. `rotate_salt()` itself therefore asks every live worker to restart, on every rotation, the first seed included; `wp nodes memcache flush` fails when the salt did not move and warns, beside its success line, when the restart did not land, and a worker whose restart did not land keeps the old scope until its next spawn. A diff that adds a restart of its own after a rotation duplicates the substrate's, and one that catches the flush's failure hides a salt that never moved.

**A salted entry migrates by rotation, and a stats row by a version bump.** A changed shape under the install scope needs `rotate_salt()` and nothing else. A changed stats row bumps `Flame_Facts_Row_Schema::version()`, which each file carries as SQLite's `user_version`: a builder discards a file at another version, and the rollout rebuilds the rows from the retained logs by the steps [decision 5](../../../docs/architecture-decisions.md#decision-5-a-stats-schema-change-is-a-version-bump-and-a-rebuild-never-a-migration-in-code) gives. Neither path carries a shape probe, a per-row version or a legacy branch. Each of those is a second migration mechanism to maintain against every future shape, so reject one.

### 6. Sums, not means — and a stat never reads a flame `value`

The rollups store raw sums: `timings`, `timings_page` and `timings_site` fold `ms`, `calls` and `requests` by `sum`, and `requests_hourly` folds `count`, `timed`, `sum_ms`, `sum_peak_mb` and `errors` by `sum`. A fold across buckets and partitions is therefore exact addition, and `App\Stats_Query` divides at read time. Aggregator code must sum, because a diff introducing running-mean storage reopens the EMA-clamp bug raw sums exist to prevent.

The same rule bans a stored percentile: a percentile does not merge, so a fold over N buckets cannot produce the window's percentile. `requests_hourly`'s `max_ms` stays because it folds by `max` exactly.

**A stat times the request; a flame value is a rendering artifact.** `Flame_Tree::cover_children()`, `Flame_Fold::flatten()` and `Flame_Builder_Node::fill()` all RAISE a node's `value` so a parent covers its positioned children — correct for drawing, wrong for counting. Every stat therefore reads `$request['duration_ms']`. A diff computing an aggregate off a flame `value` reproduces the defect where a 356-second request reached `avg_ms` as 725 seconds.

### 7. No operator hub toggle

There is no `enable_workers` and no `enable_aggregator`; `tests/unit/RetiredConfigKeysTest.php` guards both names. A site is a hub when an active topology declares `var is_hub = 1` in its own top-level frontmatter, as the stock `hub` and `aggregator` do; `hub-control` adds the settings and discovery fan-out. Fresh installs are spokes or standalone.

Settings fan-out is the substrate `Settings_Sync_Node` graph in the `hub-control` topology. `Auto_Tuner_Node` mutates the one rule its message names (`rule_id`) and persists the whole list through `Rule_Set::save()`, which records a settings event like any admin edit — no `remote_manager` job, no `suppress_sync`. Its write is gated on `authorized()`: the `NEWSPACK_NODES_WORKER_TYPE` env a worker carries, or `manage_options`. A visitor holds neither, and neither does a `wp nodes run` worker started without `--user` — its decisions are dropped. Nothing fans the settings event out unless `hub-control` is active and per-spoke `HTTP_Out` egress is wired — by hand or as a `Vault_Group`; **missing consumers ARE the structural gate**.

Push back on any diff introducing a hub flag — an `enable_aggregator` / `enable_workers` check, a `Hub::is_active()` helper, a polarity check around the fan-out — and on code deciding hub-ness from a topology's or a log's name. What a node reads is defined in TSL alone, and the hub's own TSL already declares what it is.

### 8. The substrate floor is a version, not a presence check

The deferred bootstrap on `plugins_loaded` priority -11001 checks `class_exists( '\Newspack_Nodes\Bootstrap' )` AND `Bootstrap::version_at_least( '2.165.0', 'Newspack Event Logger Nodes' )`. Below the floor the plugin goes dormant behind an admin notice naming both versions rather than fataling on an API that is not there; a missing substrate returns silently. `Requires Plugins: newspack-nodes` keeps the substrate active on WP 6.5+ but does not guarantee the floor, and WordPress does not order plugin updates.

A diff calling a newer substrate API must raise the floor. `scripts/check-substrate-floor.sh` audits the declared floor against every substrate API PHPStan resolves this plugin as calling, and `lint-docs.sh` rule 6 holds the prose to the loader — **a floor set too LOW is worse than none**, because the handshake passes and the plugin fatals later. The deferred bootstrap runs at `NEWSPACK_EVENT_LOGGER_NODES_BOOT_PRIORITY` (-11001), below `hook_start_priority`, so a rule naming `plugins_loaded` times it; don't raise it past that.

The floor and the release pin are different numbers: the floor says what the plugin refuses to run against, `release.yml`'s `ref:` says what CI builds against.

### 9. Don't reimplement what lives in the substrate

Each of these lives in the substrate and has no compatibility alias here. Call the substrate class:

| Concern | Substrate class | ELN keeps |
|---|---|---|
| Job execution | `Job_Worker_Node` | `Log_Manager::begin/end_job_context`, on `newspack_nodes/job_worker/{before,after}_job` |
| Large-write ingress | `Job_Intake` | The legs draining `jobintake` into `jobs`, in its own topologies |
| Hub fan-in | `HTTP_Source_Node`, or `Remote_Source_Node` under `aggregator-sse` and `hub-sse` | `Remote_Job_Rewrite_Node`, between the sources and the firehose Topic |
| Spoke credentials | `Vault`, via the substrate `vault` CI | Nothing |
| SSE rate limiting | `SSE_Slot_Pool` | Nothing |
| Bucket LRU | `LRU_Cache` | Callers that pass one in, e.g. `Reqgrep_Core` |
| Settings render / overlay / reset | `Config_System\{Settings_Renderer, Options_Overlay, Reset_Gate}` | `Settings_Schema`, the Field declarations |

Push back on a diff that adds a `Server_Registry`, an `aggregator_servers` option, a `Remote_Manager` job handler, numeric server ids, an ELN `Stream_Merger_Node`, or a second `Job_Worker_Node`.

### 10. Application Node subclasses resolve by namespace prefix

The plugin's main file registers the top-level node-class prefix through `\Newspack_Nodes\Topology_Registry::register_plugin( 'Newspack_Event_Logger_Nodes\\', …/topologies )`; `Command_Interpreter_Node::register_namespace` covers only the `App\` service-CI sub-namespace. `make_node Flame_Builder` then resolves `\Newspack_Event_Logger_Nodes\Flame_Builder_Node` by prefix, with no per-class registration to keep in sync.

A new node subclass inherits that registration free if it lives under `Newspack_Event_Logger_Nodes\` (or `App\`) and a `composer dump-autoload -o` runs. Otherwise a `.tsl` `make_node Foo foo` cannot resolve the class.

### 11. No `class_exists()` guards for in-plugin classes

`newspack-event-logger-nodes.php` requires `vendor/autoload.php` at file scope, and that composer classmap resolves every class under `includes/` on demand, so a guard around an in-plugin class can only ever be true. Push back when a diff adds one as "defensive". A missing class means a stale classmap, which `composer dump-autoload -o` fixes.

Cross-deploy-unit guards stay, because the other side can be absent. The loader and `Config` guard the substrate's `Bootstrap`, `Config` and `Config_Utils`; `Current_Request_Overlay` guards the substrate's `\Newspack_Nodes\Admin\Admin`; `mu-plugins/00-newspack-profiler.php` guards `Log_Manager`, because it ships as a separate asset; and WP-CLI registration guards on `defined( 'WP_CLI' )`. Ask "is this class guaranteed loaded by our own bootstrap?" If yes, drop the guard.

### 12. Injection seams for blocking work

CLI commands and other blocking-work classes take a seam instead of calling `STDIN` / `microtime` / `sleep` inline — and the seam differs by method rather than being a uniform "resource plus cap" pair. `Reqgrep_Command::process_stdin( $stream )` takes only the I/O resource, which `__invoke()` reads from the static `$stdin` closure, `\STDIN` by default, and drains a `Stdin_Node` to EOF with no cap; `Reqgrep_Command::follow_mode( int $max_iterations = \PHP_INT_MAX )` takes only an iteration cap. Production uses the defaults; tests pass `php://memory` streams and small caps to drive loops deterministically.

Flag a new blocking command that bakes the stream in with no injection seam and no iteration cap. It is hard to test, and the fix costs one parameter.

### 13. Type flags

Inherited from the substrate: array VALUE → `TM_STRUCT`, string VALUE → `TM_BYTESTREAM`. A consumer reading array VALUE gates on `TM_STRUCT`. Mixing them makes a consumer's own gate drop its own data.

`Log_Manager`, `Request_Builder_Node` (`emit_request` / `emit_entry` / `emit_compact_summary`), `Flame_Builder_Node` and `Job_Intake` all use `TM_STRUCT`, and `Stats_Builder_Node` folds only a `TM_STRUCT` flame. Hub fan-in is a substrate `Remote_Broker_Node`, an `HTTP_Source_Node` or a `Remote_Source_Node`, whose readers forward the remote envelope's TYPE; `Remote_Job_Rewrite_Node` reads array VALUE, gated on it being an array, and forwards in place. A TM_INFO VALUE stays a flat `KEY VALUE` string, and only the command envelope is a token array.

### 14. Index formatters receive the unpacked message array

One named formatter is registered because TSL has no closures: `flame-index` → `Flame_Builder_Node::format_index_entry`. It takes `( array $message, array $position ): ?string` and reads `$message[ Message::VALUE ]` directly. `requests.pN` keeps no index: a request is found by its row.

Push back on a `json_decode` inside a formatter, or a `string $line` / by-ref `$data` signature. The substrate passes the unpacked array, so a decode there operates on the wrong type. A new index leg needs a `Formatters::register()` call in the bootstrap, not an inline callable in the `.tsl`.

### 15. Per-URL logging ruleset — one write path, pattern-hash ids, empty means empty

Logging is governed per URL by a **ruleset**: an ordered list of `Rule`s, each a URL pattern with a `log` or `skip` action and — for `log` rules — its own hooks, custom events, significant events, auto-tune thresholds and diagnostic knobs. `Log_Manager` resolves ONE governing rule per request through `Rule_Matcher`. Gates:

- **Matching is by SPECIFICITY, not longest prefix.** Query-bearing patterns (`/jobs/x?job-work`) outrank ALL exact patterns (`/about?`), which outrank ALL prefixes (`/blog`); length only breaks ties within a rank. Comparison is case-insensitive, and a prefix matches by string rather than path segment, so `/wp-cron` governs `/wp-cron.php`. A diff reordering the list to change an outcome misreads the matcher — list order never sways it.
- **Every write goes through `Rule_Set::save()`** — never a raw `update_option` on `newspack_event_logger_nodes_rules`. `save()` maintains the inline↔pointer hook tiering (`INLINE_HOOK_LIMIT` = 100, the crossover `wp nodes ruleset-bench` measures; a heavier list tiers to a non-autoloaded per-rule option mirrored into the substrate `Table`) and the orphan reconcile. Bypassing it corrupts the two-tier storage. `Rule_Set::reset()` is the one path that does not save: it DELETES the option so the schema seed governs again, reconciles the orphans and signals the worker reloads itself.
- **A rule's id is `Rule_Set::id_for( $pattern )`**, the pattern's `Log_Manager::url_hash()` — one id per pattern, and a client-supplied id is ignored. Positional id minting (`generate_rule_id`, `gen_id`) breaks that, and so does letting two rules share one pattern.
- **Empty means empty.** There is no implicit `/` log-all baseline; an empty or absent ruleset logs nothing. A diff synthesizing a minimal `/` rule makes that impossible to express. A deployment wanting log-all declares a `/` log rule explicitly, as `Settings_Schema`'s seed does which is the whole seed: the substrate's `auth`, `command`, `health/runtime`, `messages/stream` and `workers/spawn` routes, this plugin's `mcp` route and `/wp-cron.php` need no skip, because `Log_Manager` names each as a worker.
- **Nine names are retired as globals, and `RetiredConfigKeysTest` guards all nine.** Declaring `log_urls`, `skip_urls`, `log_events`, `custom_events`, `significant_events`, `auto_disable_threshold`, `auto_protect_time_threshold`, `log_memory` or `flush_every_line` as a `Settings_Schema` Field or an option row puts one answer where the ruleset gives a URL its own. Six are `Rule` properties: `custom_events`, `significant_events`, `auto_disable_threshold`, `auto_protect_time_threshold`, `log_memory` and `flush_every_line`. The other three have no per-rule counterpart either — the pattern replaces `log_urls` and `skip_urls`, and the rule's `hooks` list replaces `log_events`. (`enable_logging` stays global, and so does `hook_start_priority`; `allowed_users` belongs to the substrate.)
- **Discovery stages hooks, it does not write rules.** `Discovery_Collector_Node` stages the hooks each spoke's `$wp_filter` holds callbacks on into the non-autoloaded `discovered_hooks` option, surfaced in the editor's picker; it never writes a rule. Three callers do, and every one goes through `save()`: the `rules` `save` / `upsert` / `delete` commands, `Auto_Tuner_Node`, and `Rule_Set::apply_synced()` on the settings-sync receive path. A diff having discovery union-merge into a `/` rule and save the ruleset breaks "empty means empty". The spoke's `discovery.get` reads `$wp_filter` through `Hook_Categorizer::hooks_with_callbacks()`, never the ruleset, which on a spoke is the hub's own pushed back; a diff answering it from `Rule_Set` makes discovery report nothing the hub lacks.
- **`upsert` drops by id OR by pattern, then appends under the pattern-derived id.** `Rules_CI_Node::upsert` removes the entry whose `id` matches the incoming rule's — an edit that renames the pattern carries its OLD id, so the stale entry goes with it — and the entry whose pattern matches, which is the id-less "Log this URL" add. Collapsing that to pattern-only orphans every renamed rule.

### 16. Per-rule diagnostic knobs, and what each costs

Eleven flags on `Rule` gate instrumentation, every one off unless the rule sets it, and their prices differ. A rule setting none writes four lines for a web page — `process (start)`, `request`, `environment_v3` and the terminal, which always carries `peak_mb`. A worker or platform request adds `worker_type`, and a worker process its `worker_partition` too; a job context adds `worker_type` when its worker named one, and the `message` naming the record that caused it. `environment_v3` is written only when an allowlisted variable is set. The prices:

| Flag | Default | Cost |
|---|---|---|
| `log_http` | off | Two `add_filter` calls per request; two entries per outbound call |
| `log_plugin_loads` | off | Two entries per site-activated plugin, before the request does any work; the mu-plugin measures either way |
| `log_queries` | off | Two entries per QUERY, and it turns `SAVEQUERIES` on |
| `trace_hooks` | off | One shallow backtrace per hook firing, ~0.9µs |
| `trace_callers` | 0 | A formatted stack per span, capped at the number the rule names per CALLER of each hook, query shape and URL; a stored `true` is a count of 1 |
| `log_memory` | off | `peak_mb` on every `(complete)` entry, about 20 bytes each |
| `flush_every_line` | off | One Partition write per entry instead of per batch |
| `log_context` | off | One `request_context` entry for a web request, and the `template_include` listener it reads |
| `log_cache` | off | One `objectcache` row |
| `log_resources` | off | Two `resources` entries, a getrusage() at the open and the close; without them a finding's gap carries no CPU bounds |
| `log_php_errors` | off | An error handler on `Php_Errors::MASK` and eight WordPress actions; one `php (<level>)` row per distinct level, file and line, and a `php errors` row at the close. The handler must chain to the one beneath it and answer what it answered |

Four invariants a diff must keep. **The HTTP pair is deliberately unbalanced**: `WP_Http::request()` short-circuits with a bare `return $pre;` and never fires `http_api_debug`, so `http_start` binds at `PHP_INT_MAX` and opens nothing when `$preempt` is not false. **`query_end()` drains `$wpdb->queries`** unless Query Monitor collects (`class_exists( 'QueryMonitor', false )`, never `QM_VERSION`, which QM defines before it bails), which is why `log_queries` cannot be always-on: anything other than Query Monitor reading that array finds it empty. **Instrumentation never CONSTRUCTS the logger**: every instrumentation callback asks `Log_Manager::started_instance()` first, the wrapped listeners included, or a binding that outlives its request builds a logger inside the callback and stamps `process (start)` with the wrong moment. **A scope change unbinds `query_start` and empties both open-span stacks, and `query_end` stays bound once armed**: `SAVEQUERIES` outlives every scope, so the drain must too.

A span is named for its CALLER, never for its host or its table. Both pairs set `l` from `origin_frame( true )`, led by `Owner::label()`'s `[<owner>] ` from the nearest frame that neither core nor an unknown file owns, which climbs past EVERY frame of the class that applied the filter, at `TRANSPORT_ORIGIN_DEPTH` (16) against the `ORIGIN_DEPTH` (8) a hook's own origin takes, because `wpdb::get_row()` reaches the `query` filter through `wpdb::query()` and a fixed skip would land inside `wpdb`. They climb whatever `trace_callers` says, and that budget reaches a transport span as well as a hook — keyed on the statement shape or the URL — so `l` names one frame on every call while `caller` carries the chain on the first few. A diff coupling the climb to the budget leaves every traced rule's spans reading `wpdb->query` and `WP_Http->request`. And a field that is never rendered does not exist: `LogEntriesTable` renders `m`, the origin frame `l` and `caller`, so a new traced field needs its own reader there.

### 17. Hook-instrumentation invariants

`App\Core::wrap_callbacks()` skips any callback declaring a by-reference parameter (`callback_has_ref_param()`), so wrapping never breaks a by-reference WordPress filter. It also registers a sacrificial `hook_spacer` at `SPACER_PRIORITY` (`PHP_INT_MAX - 2`) so `hook_complete` at `PHP_INT_MAX - 1` still fires when a callback removes itself mid-run and shifts WP's pointer past it, and treats everything at or above the spacer priority as its own. A diff that wraps a by-ref callback breaks the filter it wrapped; one that removes the spacer loses the `(complete)` on every hook whose callback unhooks itself, leaving that span open for the rest of the record.

### 18. A hook-category pattern is untrusted input

`Hook_Categorizer` merges `hook_categories.json` with the `newspack_event_logger_nodes_hook_customizations` option, so a pattern can arrive from the database. `categorize()` therefore treats every one as hostile: it skips a pattern over `MAX_PATTERN_LENGTH` (100), skips and logs one carrying a nested quantifier, skips one PCRE refuses to compile, wraps each in an `\x01` delimiter so a pattern can never inject its own, and drops `pcre.backtrack_limit` to 10000 for the scan, restoring it in a `finally` that survives a throw. Strip any of the five and an operator-supplied pattern becomes a ReDoS on every request that categorizes a hook. The guards run once, in `matchers()`, which compiles consecutive patterns into one start-anchored alternation of lookahead branches so the FIRST pattern to match wins, not the leftmost match; `combinable()` keeps a pattern with a group, an alternation or an unlisted escape out of that alternation, because its neighbours would renumber or rescope it. `HookCategorizerScaleTest` holds every answer to the per-pattern walk, so a change to either method that alters one categorization fails there.

`is_internal()` is the other half. `App\Core::bind_current_scope()` calls it before binding `hook_start` / `hook_complete`, because instrumenting our own hooks answers no "where is time going" question and binding one of the substrate's filters can loop through `Config::load_config()` while `Log_Manager` is still booting.

### 19. A sequence-break marker is missing detail, not idle time

`entries (lost)` and `entries (aggregated)` stand in for entries `Request_Builder_Node` removed — discarded on overflow, or merged by the fold. It mints them, so it owns the vocabulary as `Request_Builder_Node::SEQUENCE_BREAK_KEYS`; consumers reference that constant rather than spelling the keywords again, and the JS keeps a deliberate copy because it is a separate deploy unit.

**No consumer may reason across a marker.** `Findings::entry_gap()` skips a gap on either side of one, `Reqgrep_Command` breaks its sequence there, and `logEntryUtils` splices the merged spans back at it. What a consumer MAY read across one is whether anything closes the outermost pair — that decides framing, not duration. `logEntryUtils`' `pruneSeveredSpans()` and `Reqgrep_Command::prune_severed_spans()` are one rule in two deploy units, and a parity test pins the vocabulary they share. A diff changing one must change both.

**The fold keeps the CLOSE of any span its head left open.** After the `FOLD_KEEP_HEAD` (10)-th row, `fold_request()` marks the frames still open on the fold's own stack (`Flame_Fold::mark_open_frames()`), and `Flame_Fold::add()` reports when a `(complete)`, an `(orphaned)` one included, matches a marked frame; the builder marks that row kept. One stack does the matching, so a re-opened same-name span keeps its own close and a nested pair keeps both. The tail holds rows in arrival order and evicts only unkept ones past `FOLD_KEEP_TAIL` (10), so a kept close stays where it arrived, beside the rows logged inside its span. A span opened in the head frames every row after it, so its close is structure rather than detail, and the fold knows exactly which frames it left open — unlike `is_kept()`, which refuses to guess and honours the producer's own `keep` mark. The request's own frame is exempt: `process (complete)` is the last row to arrive, so the tail always holds it. A folded envelope never folds again.

### 20. Settings go through `Settings_Schema`

Settings live in ONE declarative `Settings_Schema` (`includes/class-settings-schema.php`), one `Field` per setting, from which the Config overlay keys, the admin register-and-render loop, and worker-restart classification (`restart_for()`) all derive. Seven application keys are declared there with their defaults: one rendered checkbox (`enable_logging`) and six overlay-only (`rules`, `hook_start_priority`, `custom_colors`, `recommended_log_events`, `owner_time_events`, `noisy_log_events`). `allowed_users` is the substrate's key: the admin surface inherits it through `Capabilities::can( MANAGE )`.

A diff adding a setting adds a `Field` with its `restart:` key, never a parallel `Admin` array, and leaves reset and delete-on-blank to the substrate's `Config_System\Reset_Gate`.

**The shipped config file is a LEDGER, not a definition.** `newspack-event-logger-nodes-config.php` returns `[]` with each of the seven keys commented out beside the default the schema declares, and `ConfigSchemaTest` parses those comments back into an array and holds them to `Settings_Schema::get()->defaults()`. A `Field` added without its commented entry fails the suite. Reads resolve four layers, weakest first: the schema default, that file, the file `LOCAL_NEWSPACK_NODES_CONF` names, and a stored `newspack_event_logger_nodes_<key>` option — where PRESENCE decides, so a stored `''`, `[]` or `false` beats both files. A key the schema does not declare is reported to stderr and ignored, never thrown, because a deploy copies the operator's own file over this path and throwing at `plugins_loaded:-11001` would take wp-admin down with it.

**A `restart:` key holds node-class tokens**, never topology names: `'all'`, `[]`, or a list like `['Flame_Builder']` or `['Partition','Topic','Log']`, which `Restart_Planner` resolves to the live topologies running a matching node. The seven application Fields take only `'all'` and `[]`. The substrate's `Restart_Planner::listen()`, which `Admin` registers with `Settings_Schema`, routes every option row written under the plugin's prefix through `restart_for()` and signals once per request, which answers `[]` for a key that is not declared by any Field, so an option outside the schema restarts nothing.

**Config reads fail loud.** `Config::value()` throws on a key the substrate registry does not declare. Never `?? default` a key you depend on; a renamed key should throw at the boundary.

**A `.tsl` reads config through `<eln:KEY>`**, resolved by `Config::resolve_eln_token()`; substrate keys keep `<config:KEY>`. It owns exactly one name, `is_hub`. Null is the resolver's "not mine", and `Core::resolve_config_token()` reads it as unresolvable: a topology argument reaching for a second name becomes `''` with a rate-limited warning, and a `node_schema` argument DEFAULT reaching for one throws, since that path resolves strict. Neither hands the node a null — add the key to the resolver's own list.

### 21. Schema field names, and the palette category

`node_schema()` uses `'arguments'` for positional constructor args and `'commands'` for command declarations. A diff reading or writing `'ctor'` or `'verbs'` is a stale port.

Every node also declares a `'category'`. The substrate's `Classes_CI_Node` refuses an empty one and a `'hidden'` flag from the class catalog, and the console palette also leaves out `'Service'`, `'Remote'` and `'Hidden'`, which the Inspector still reads. The three service CIs take `'Service'`; `Auto_Tuner_Node` and `Request_Flight_Node` take `'Hidden'`, because neither is composed by hand — `Flame_Builder_Node` builds the auto-tuner as its patroned sibling, and the request builder builds the flight node, a `Timer_Node`, the same way; both open from their builder's "…" rather than the canvas, and since a Timer builds no `:config`, the flight's two knobs (`set_inflight_target`, `set_inflight_delta`) sit on the patron's `:config` interpreter. Giving either a listed category offers an operator a node they cannot usefully place.

### 22. Option names carry the prefix; the hook seams are a fixed set

Uninstall selects BY PREFIX. `includes/uninstall-cleanup.php` deletes every `newspack_event_logger_nodes_` option row and its two transient stubs, on every site of a multisite, which is what carries the ruleset's non-autoloaded `rule_hooks_*` rows off with it. An option stored under any other name survives a delete.

The plugin fires three extension points — `newspack_event_logger_nodes/settings_after_form`, `newspack_event_logger_nodes_scope_changed` and the `newspack_event_logger_nodes_custom_colors` filter — and binds ELEVEN substrate ones. `docs/API.md`'s "Consumed from the substrate" table is the list of record, with the callback each one carries:

| Substrate hook | What it carries |
|---|---|
| `newspack_nodes/declare_config_keys` | `Config::register_config_keys`, at file scope under a literal name because this plugin loads first |
| `Newspack_Nodes\Config::RESET_ACTION` | `Config::reset_local_cache` — not `reset()`, which would re-enter the substrate |
| `newspack_nodes/job_worker/before_job` (filter, four args) | The job request context, opened |
| `newspack_nodes/job_worker/after_job` (action, three args) | The job request context, closed |
| `newspack_nodes/settings_sync/value` (filter, two args) | A blank or absent value resolved to the OWNING config's default, and a pointer rule's hooks hydrated |
| `newspack_nodes/registered_log_producers` (filter) | `Log_Manager::firehose_dir_template()`, so the log GC declares the dirs the writer writes |
| `newspack_nodes/before_reconcile` / `after_reconcile` | The reconcile pass's own `/jobs/newspack-nodes` context, a shared `$entered` flag keeping the pair honest |
| `newspack_nodes/stderr` | `Diagnostics_Bridge`, under the keyword the seam names; only a `stderr` entry feeds the Error Log |
| `newspack_nodes/request_graph_ready` | The three service CIs |
| `newspack_nodes/station_tab_bundles` (filter) | `Current_Request_Overlay`'s `current-request` tab bundle |

Preserve each `accepted_args` exactly when re-registering one: inflating it hands arguments to callbacks never written to receive them.

### 23. Topologies compose the substrate's stock four

Fourteen `.tsl` files ship in `topologies/`, and a topology's name is its filename — there is no `name:` frontmatter to write. Seven are primitives (`request-builder`, `flame-builder`, `stats-builder`, `job-router`, `job-feed`, `aggregator`, `aggregator-sse`) and seven compose them (`performance`, `job-hub`, `job-spoke`, `complete`, `hub-control`, `hub`, `hub-sse`). Five substrate stock topologies arrive by `include`, and the primitives pull three: `topic-probe` into `request-builder`, `flame-builder`, `stats-builder`, `aggregator` and `aggregator-sse`, `table-probe` into `stats-builder`, and `job-intake` into `job-router` and `job-feed`. The composites pull the other two — `job-worker` into `job-hub` and `job-spoke`, and `settings-sync` into `hub-control`. Four gates:

- **Job DISPATCH is never declared here.** `Job_Worker_Node` arrives with the stock `job-worker`, which `job-hub` and `job-spoke` include. A `make_node Job_Worker` in an ELN file is a second executor on the same queue.
- **Frontmatter is read from the TOP-LEVEL file only** (`Topology_Analyzer::frontmatter()` parses that file's own `var` statements and expands no `include`), which is why `hub-control` pins `num_partitions = 1` in its own body rather than in the `settings-sync` it includes. A `var` moved into an included file is silently skipped, and the topology spawns at the fleet default.
- **`job-router` and `job-feed` each `include job-intake`**, so both write `jobs:partition`. The substrate's conflict gate refuses activating the stock `job-intake` alongside either; that stock topology is the substrate-only subset, never a companion.
- **`aggregator` names no spoke.** Its `spokes` `Vault_Group` builds one `HTTP_Source` per member of Vault group `spoke` (`aggregator-sse`'s builds a `Remote_Source`), gives each its sources by `add_source` lines recorded on the group, with `set_multi_writer true` and reader roots scoped by `<topology>`; a spoke joins by a Vault edit. A diff hardcoding spokes into the file turns a per-deployment fleet into a shipped constant. A source meant to read in every worker names `{partition}`; a source naming none reads on worker p0 alone, and a topology writing `<partition>` fails to load.

### 24. A snapshot node's `fill()` brackets the deferred clean stop

`Request_Builder_Node`, `Flame_Builder_Node` and `Stats_Builder_Node` all `use \Newspack_Nodes\Deferred_Clean_Stop` and forward downstream through `guarded()` — into a sink, into the stats flush, into a Partition that writes the record to disk before it honours a cooperative stop. A diff touching any `fill()` keeps its whole body inside `deferring()`, and so does one touching a builder's `fire()` or `shutdown_sweep()`. The bracket is per message by construction, and it raises what it held only once the message is finished: a bare stop as clean, anything carrying or beside a failure as a plain stop, which the reader REPLAYS. So both snapshot nodes' replays must stay idempotent — `Request_Builder_Node` drops a line it already counted by sequence number, and `Stats_Builder_Node` writes a replayed flame's `requests` row as an insert-ignore on `rid` whose `then` ops carry every rollup, so the replay adds nothing (decision 31). A forward outside the bracket, or a new rollup written apart from its `requests` row, double-counts that replay, and a request builder's replay logs `duplicate message: expected #N, got #N-1`. The trait belongs to the substrate and `nodes-review` gates it there, but these nodes belong to the application, so this checklist is the one that sees the diff.

### 25. Nothing repairs a stats loss

The `flame-facts` rows go only when their `retain` window passes (decision 34), so there is no mechanism to put a lost row back, and a diff must keep it that way along with the rules below:

- **No repair machinery.** A diff that adds a second copy of a stats row, a sweep, a probe to find losses, a held frame, or a read that falls back to another store is the machinery decision 34 deleted. A row a reply lacks is one that a flush never wrote, or one whose window passed.
- **The span is `Bucket::window()`.** The chart, a chart's selection and `category_window` span `min_lifetime` in five-minute buckets, and every stats table keeps that plus `Bucket::RETAIN_SLACK`. A literal bucket count or hour span standing in for either, in PHP, JS or a description, is a finding; a description builds its numbers from `Bucket::span_words()`.
- **The checkpoint carries nothing.** `save_state()` runs `write_rows()`, the durable half of `flush()`, before the Consumer commits its cursor, and returns `[]`; the category window's watermark is the newest `window_expiry` bucket in the builder's own file, read once, and the builder rebuilds the window only with no watermark or one more than `Bucket::RETAIN_SLACK` behind the window's start; one past it, a span grown since, expires nothing until the start passes it. The replay is counted once by the `requests` row's rid (decision 31), and an expiry once because its mark is an `ignore` carrying the bucket's negations as `then` ops. A diff that carries `pending` or any other accumulator in the checkpoint double-counts on the replay, and one that runs the auto-tune emit inside `save_state()` lets a throwing emit keep the cursor from committing.

### 26. Which clock, and what a late stamp does

- **Buckets key on UTC.** `Bucket::key()` formats with `gmdate()`, so DST never yields a 23- or 25-hour day and a bucket key never repeats. A diff that buckets through `date()`, `wp_date()` or a site timezone splits one instant across two keys twice a year.
- **Durations are monotonic.** `Log_Manager`'s spans and `wp nodes ruleset-bench` measure with `hrtime()`. A duration taken from `microtime()` or `Core::$now` goes negative or doubles when the wall clock steps.
- **The hub files a stamp where it happened, never in the future.** `Stats_Builder_Node::fill()` clamps a record's completion stamp to its own `now` — a spoke's skewed clock or a bogus duration cannot file a future bucket readers never reach (decision 19) — and files a late record under its own stamp rather than the arrival, into its bucket's rows like any other, since a closed bucket is never folded. A backlog lands where it happened. A diff that files by arrival time, or drops a late record because its bucket closed, loses exactly the backlog decision 19 keeps.

## Service CI specifics

Every dashboard endpoint is a command on an `App\*_CI_Node` service CI, mounted on `newspack_nodes/request_graph_ready`. The MCP server below is this plugin's only `register_rest_route` call, so a second one needs a reason a service-CI command cannot serve. This plugin owns THREE CIs:

| CI | Verbs |
|---|---|
| `performance` | `overview`, `urls`, `query`, `dump_url`, `search_requests`, `grep_requests`, `dump_request`, `ask`, `list_hooks`, `set` |
| `rules` | `dump`, `save`, `upsert`, `delete`, `reset` |
| `discovery` | `get` |

Eleven more CIs are substrate-owned, mounted on the same hook by `newspack_nodes_mount_substrate_cis()`: `classes`, `layouts`, `compositions`, `topologies`, `raw-logs`, `vault`, `aggregator`, `settings`, `status`, `sessions` and `workers`. Spoke credentials answer on `vault`, the hook inventory on `performance.list_hooks`, and the site-wide totals — the non-worker requests, their timed and memory means, errors and distinct URLs over the chart's span — on `performance.overview`. The substrate's command protocol dispatches at `POST /wp-json/newspack-nodes/v1/command`, with SSE at `GET /wp-json/newspack-nodes/v1/messages/stream`.

- **Command declaration**: in `node_schema()['commands']` — `name`, `capability`, `description`, `args` (per-arg `name` / `type` / `required` / optional `default`), and an inline `handler` closure. Flag an arg that carries a credential: the command span logs it verbatim except an option the command declares `'secret' => true`, whose value it masks, and credentials belong in the Vault, never in a command here. There is no `permission_callback` field.
- **The capability gate is the `capability` key, and nothing else.** `dispatch()` refuses a caller below the declared role (ADR-26) — `READ` for every read command, `rules dump` and `discovery get` included; `TUNE` for the four ruleset writes and `performance set`. **No handler re-gates itself**: a hard-coded check would silently outrank its own declaration. A command declaring no role defaults to MANAGE, so leaving one off makes a hub hold an administrator credential on every spoke just to pull logs. `tests/unit/CommandRoleDeclarationsTest.php` pins every command's role.
- **Rate limiting is at the transport, not the command.** The substrate's `/command` endpoint applies a per-user budget of 30 POSTs per one-second slot TTL, claimed atomically and tunable through the `newspack_nodes/command_rate_limit` filter; at one second on memcached it is close to one bucket per cache tick, and with no cache it admits. MCP has its own per-handle budget, and refuses with a 503 when there is no cache to meter it. Both meter through the substrate's `Rate_Limit`; don't add a per-command limiter, nor a second limiter beside it.
- **Error returns**: throw freely — the substrate wraps as `TM_COMMAND|TM_ERROR` along the FROM trail. Reserve `return 'error: …'` for argument-validation paths that must keep the canonical OK shape.
- **Output escaping**: `esc_html()` / `esc_attr()` / `esc_url()` for any string reaching HTML; `wp_json_encode()`, never raw `json_encode`, for arrays going over the wire.
- **Handler signature**: `static function ( Command_Interpreter_Node $self, array $args, array $envelope = [] ): array`. `$self` is typed to the base class, not the concrete CI. The substrate binds the command's tokens against its declared `args` before the handler runs, so `$args` is keyed by arg NAME, each typed and defaulted: a handler reads `$args['<name>']` through the `Core` coercions and parses nothing, the `rules` `save` and `upsert` JSON blobs included (`rules`, `rule`). A handler indexing `$args[0]`, or re-checking a required arg, arity or an unknown option, is a stale port: the binder refuses all three. A declaration that disagrees with what the dashboards, the MCP door or the topologies send is a bug in the declaration.
- **A new CI command must stay catalog-visible.** `ServiceCiHandlerGuardTest` asserts every command the schema declares installs, that a command never warns "no callable handler" at construction, and that each CI appears in the substrate class catalog with `category === 'Service'`.

### The MCP surface

`POST /wp-json/newspack-event-logger-nodes/v1/mcp` is a JSON-RPC MCP server wrapping commands that already exist — eleven tools, each one command, every argument named, replies JSON-encoded inside a `<site-data>` fence. `App\MCP_Controller` declares it on the substrate's `Mcp_Door`, whose server methods are `final`: a diff here changes the tools, the glossary, the caveat or the fills, and the substrate enforces the session ceiling, the meter and the fence below.

- **The scope is a ceiling, never a grant.** A `Bearer <handle>.<secret>` names a live session; the door becomes that session's minting user and installs `Capabilities::$session_scope`, so a manage-scoped session minted by someone who can do nothing still does nothing. `Bootstrap::fleet_gate()` runs first.
- **`tools/list` offers only what the scope covers**, and `Findings::caveat()` — the measurement caveat — rides EVERY tool description, not just the first read. A new tool that drops the caveat hands a model a number it will over-read.
- **Rate limiting is per handle**, in the slot `mcp:newspack-event-logger-nodes/v1:<handle>`; the substrate's [MCP doors](https://github.com/Automattic/newspack-nodes/blob/v2.129.0/docs/API.md#mcp-doors) section owns the budget, the meter and the 503, and a diff here cannot change them.
- **A brief redacts.** `Ask_Assembler` puts every URL through `Log_Manager::redact_url()`, allowlists the environment rather than filtering it, ships the `environment_v3` entry with no body, and caps entries. A new brief field bypassing that path leaks.

## Dashboards

- **Mount through the substrate toolkits, not by hand.** `mountExospine` builds the backbone — `_command_interpreter` sinking into `_router`, plus `_shell`, `_http`, `_heartbeat` and the page's one stream link `_stream`, and a `<group>:shell` Tap for each group a built node targets — and runs the dashboard's build callback against it, so a hook registers only its own soft view nodes and returns the teardown. A composed page declares sources, which `useSource()` builds on those same toolkits; a polled graph of a dashboard's own uses `useBatchedPoll` + `addSliceFetcher`, which own the Timer, the Tee and the page-visibility gate; a stream graph uses `useStreamGraph`, which adds, parks and removes its pairs on `_stream`; a hook that adds pairs itself removes and forgets them in its teardown. A hook constructing its own boundary nodes duplicates that, and loses the debug overlay's Reset Graph the toolkits hand it for nothing.
- **Steer with `target` / TO, never a bespoke `sink` chain.** Everything sinks into the interpreter; the router dispatches by TO while staying bare. `scripts/lint-contract.mjs` fails the build on the ADR violations review keeps passing — a hand-rolled correlation table, a minted reply id, a parked resolver pair, a pending-reply registry, a KEY demux, a wall-clock timer grid, node-class resolution by NAME. Each of them WORKS, which is why a correctness review nods it through.
- **A view node is a slice.** `registerSliceViews` maps each `make_node` name onto a `sliceView()` declaration — the `empty` model, an optional `parse` over the command's struct, and an optional `description`. The graph drives `loading` / `clear` / `error` through each node's own `controlFrom`, never by payload shape. A reply carrying no payload keeps the slice already on screen, so a command that answers nothing never blanks an open modal.
- **Never throw from `fill()`.** A React tree has nothing to catch it. `SliceViewNode` already coerces a TM_ERROR envelope — a bare string VALUE included — through the substrate's `errorMessage()` into the slice's `error`, so a second coercion in a view node re-implements code that already ran.
- **Hand `makeNode` the CLASS, never the name.** `CommandInterpreterNode.includeNodes` is a per-bundle static, so another bundle's interpreter cannot resolve a name registered here.
- **Each answer replaces its slice whole.** The `urls`, `dump_url` and `query` answers each replace their slice: nothing merges across ticks, and no cursor tails a list. The `Current` gate on each slice's receiver edge drops the answer to a superseded ask. A diff that merges a new answer into the last one keeps rows the server no longer holds, and one that wholesale-replaces a sibling slice's model clobbers it.
- **No dead REPL mounts on a production dashboard.** The `_output` / `_completion` / `_uptime` / `_cwd` set serves the console tree; copy-pasted elsewhere it adds nodes competing for `_router` traffic and colliding with the debug overlay's REPL.
- **Distinguish "no data yet" from "no data".** `breakdownState( answer, dims )` returns `{ state, series, groups }`, the state `pending`, `empty` or `series`, and only `series` draws; an answer whose columns are not the ones the selected dimensions ask for is `pending`. A gate that can unmount the controls traps the operator, because those dropdowns are the only way out of a dimension with no rows.
- **`@wordpress/element` for React, `@wordpress/api-fetch` for REST**, both externalised to the `wp.*` globals and pinned to the `wp-7.0` dist tag. Never bump one to close an advisory.
- **The build is esbuild**, `scripts/build.mjs` over the substrate's build kit; `npm run build` emits `build/{tree}`. Every alias resolves through `alias-map.cjs` off the single `NEWSPACK_NODES_SRC` env var.
- **Shared hooks and utils import from `@newspack-nodes/shared/*`.** There is no local `src/shared/`, and a tree importing from another dashboard tree rather than the shared alias is a layering smell. Shared SCSS is one `src/styles/base.scss` forwarding the substrate's tokens and mixins.
- **`restUrl` is localized as `rest_url()`** — the site REST root, not pre-namespaced. Components add the namespace per call.
- **A new `window.*` payload needs a declaration in `types/globals.d.ts`**, or `npm run lint:types` fails every read of it: tsc sees no such key on `Window`. That file is also where a CSS custom property in `style={{ … }}` is made legal, by widening `CSSProperties`. The alternative is an inline cast at the one reader.

## Tests

- Unit tests live under `tests/unit/`, mostly flat, with `Admin/` and `Cli/` the only subdirectories; integration tests live under `tests/integration/`. Helpers are split: substrate-owned ones load from `../newspack-nodes/tests/Helpers/`, this plugin's own from `tests/Helpers/`.
- JS tests live in `__tests__` directories beside the code under test, and `npm run test:js` runs them. Mounting goes through this plugin's own `src/test-helpers/renderHook.js` — `renderComponent()` for an element, `renderHook()` for a bare hook — because `@testing-library/react` is not a devDep here. A test whose component owns a live graph node, a Timer or an SSE poller, must tear it down: `cleanupMounts()` in `afterEach` covers everything `renderHook` mounted, and a `renderComponent` mount owns its own `unmount()` because `cleanupMounts()` never tracked it. A mount left standing keeps firing into the tests that follow.
- `jest.setup.js` fails a test on any `console.warn` or `console.error` it did not declare, so a test exercising a fault path declares the line with `expectConsoleWarn( '…' )` — and a declared warning that never fires fails the test too.
- Each service CI has its own test file — `DiscoveryCITest.php`, `PerformanceCITest.php`, `RulesCITest.php` — with `ServiceCiHandlerGuardTest.php` over all three. The ruleset engine has `RuleTest.php`, `RuleSetTest.php` and `RuleMatcherTest.php`. There is no `tests/unit/Rest/`: the one REST controller, `MCP_Controller`, is covered by `McpControllerTest.php` beside them.
- Run as a NON-ROOT user with the vendored binary (composer pins `^10.0`, resolved 10.5.64), and pass `--enforce-time-limit`: `cd tests && ../vendor/bin/phpunit --enforce-time-limit`. `Log_Manager` refuses to run as root, which fails the whole suite. Neither container puts a `phpunit` on PATH, so a bare invocation finds nothing, and an 11.x one would crash the bootstrap with `DispatchingEmitter::exportsObjects`.
- Every test gets ten seconds: `phpunit.xml` sets `enforceTimeLimit="true"` and `defaultTimeLimit="10"`, so a test aborts at ten seconds with or without `--enforce-time-limit`, and `failOnRisky="true"` makes a breach fail the run rather than warn. Refuse a `#[Medium]` or `#[Large]` added to fit a test that waits in real time: the test pins a clock instead: `Core::$now`, the tick every reader here dates from, and `Core::$clock` or `Event_Framework::$sleep` in the substrate. No class in the suite declares a size.
- Coverage lands under `${TEST_TMP:-${TMPDIR:-/tmp}}/newspack-event-logger-nodes-coverage/` after `tests/run-coverage.sh`. `pre-push` holds every `includes/` class to 90% statement coverage (`scripts/coverage-gate.py`) and every `src/` file to 90% (`scripts/coverage-gate-js.mjs`), so a new class arrives with its tests or the push fails.
- Fixtures use `Message::TM_STRUCT` for array-VALUE messages. `TM_BYTESTREAM` in a fixture carrying an array VALUE is a stale test.
- Tests needing a cache backend assign the substrate's in-memory `\Memcached` double (`../newspack-nodes/tests/Helpers/InMemoryMemcached.php`) to `Core::$memd` in `setUp`. There is no cache interface to inject or type-hint. Stats tests seed `flame-facts` rows through the `FactsSeeder` trait, which writes a real Row_Table through `ROWS` as a flush does, or arm a builder through `TestCase::armed_flame_builder()`.
- A new Service CI command needs a happy-path test, a role test asserting `dispatch()` refuses a caller below the declared role, and a fail-soft test where the handler's Table cannot open or refuses a read. Rate-limit tests belong to the substrate.
- Seed test values **distinct from every default and fallback**. A test seeded with the default still passes when the change is ignored, so it proves nothing.

## Gates that run mechanically

Reproduce a finding against these before writing it up by hand — and never disable one to make a diff pass.

| Gate | What it holds |
|---|---|
| `scripts/lint-contract.mjs` | The ADR violations a correctness review passes |
| `scripts/check-substrate-floor.sh` | The declared floor against the substrate APIs this plugin calls |
| `scripts/lint-docs.sh` | Doc-vs-runtime drift, including the floor in prose |
| dndocker's `tools/check-firehose-parity.py` | The PHP and Perl producers writing one line |
| `scripts/lint-comments.{mjs,php}` | 80-column comments, honouring `@longform` |
| `scripts/reorder-node-methods.{js,php} --check` | Newspaper method order on every staged PHP and JS file — the JS tool exempts a class with a computed member key or a duplicate non-accessor member, printing a `!` note and passing |
| `scripts/lint-styles.mjs` | A component repainting a canonical control the shared roles already paint |
| `npm run lint:types` | Every `window.*` global and CSS custom property declared in `types/` |
| `npm run lint:deadcode` / `:deadcode:js` | phpstan-deadcode and knip; most findings are public API or test seams, so verify every call path |

## Common review nits that aren't bugs

- Application classes register with the substrate's CommandInterpreter. One interpreter serves both plugins, and the `App\` namespace registration is what admits them.

## Related Skills

- `event-logger-nodes-workflow` — implementation workflow
- `event-logger-nodes-debugging` — runtime debugging
- `nodes-review` (in newspack-nodes) — substrate gates that apply transitively
- `nodes-dashboards` (in newspack-nodes) — the toolkits and view-node contract the Dashboards section gates
