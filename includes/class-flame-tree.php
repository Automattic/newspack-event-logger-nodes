<?php
/**
 * Flame_Tree — the pure flame-graph algorithm behind `Flame_Builder_Node`.
 *
 * The node owns the state, the I/O, and the clock; this file owns the math.
 * Every function here is static, takes any clock reading it needs as an
 * argument, and touches nothing outside the tree it was handed — which is what
 * makes the algorithm testable without a running graph.
 *
 * @package Newspack_Event_Logger_Nodes
 */

namespace Newspack_Event_Logger_Nodes;

use Newspack_Nodes\Core;

\defined( 'ABSPATH' ) || exit;

/**
 * Stateless flame-tree construction, aggregation, and finalization.
 *
 * The four stages, in the order Flame_Builder_Node runs them:
 *
 * 1. `build_flame_data()` turns one request's log entries into a tree.
 * 2. `strip_name_suffixes()` drops the hidden duplicate-sibling numbering
 *    before a per-request tree is stored or displayed.
 * 3. `merge_flame_children_incremental()` folds a per-request tree into the
 *    per-URL aggregate, accumulating sums rather than means.
 * 4. `finalize_flame_node()` divides those sums by the aggregate's request
 *    count and strips the internal bookkeeping fields for display.
 */
final class Flame_Tree {

	/** The state a query span carries, as `App\Core` opens it. */
	public const SQL_STATE = 'sql';

	/** The state an outbound-HTTP span carries, as `App\Core` opens it. */
	public const HTTP_STATE = 'http';

	/**
	 * The span a nested engine's own producer opens around its render under
	 * the parent's rid, restarting `n` at 1 inside it.
	 */
	public const NESTED_STATE = 'gyrobase';

	/** The span the parent opens around the nested engine's start-up. */
	public const STARTUP_STATE = self::NESTED_STATE . ' init';

	/** The state a Query Monitor timer's span carries; its `l` names the timer. */
	public const QM_STATE = 'qm';

	/** What the profiler drop-in appends to a slug to name a plugin's load. */
	public const PLUGIN_LOAD_SUFFIX = ' plugin';

	/** What `App\Core::hook_start()` appends to a hook's name to make its span's. */
	public const HOOK_SUFFIX = ' hook';

	/** What `Diagnostics_Bridge` appends to `<class> <verb>` to name a command's span. */
	public const COMMAND_SUFFIX = ' command';

	/**
	 * The stats builder's routine writes, one summary a
	 * `Narration::ROLLUP_EVERY_S`.
	 */
	public const STATS_WRITES = 'stats writes';

	/** The stats builder's span for its clean stop. */
	public const STATS_SWEEP = 'stats sweep';

	/** The request builder's rollup of what it assembled and wrote, once a minute. */
	public const REQUESTS_WRITES = 'requests writes';

	/** The request builder's span snapshotting its in-flight envelopes. */
	public const REQUESTS_CHECKPOINT = 'requests checkpoint';

	/** The request builder's span restoring its in-flight envelopes. */
	public const REQUESTS_RESTORE = 'requests restore';

	/** An envelope the request builder let go before it completed, and why. */
	public const REQUESTS_EXPIRE = 'requests expire';

	/** The overview-prefetch job's span answering one stored question. */
	public const PREFETCH_ANSWER = 'prefetch answer';

	/** The overview-prefetch job's span building and publishing the snapshot. */
	public const SNAPSHOT_BUILD = 'snapshot build';

	/** The build's step grouping the window's URLs into a scratch table. */
	public const SNAPSHOT_GROUP = 'snapshot group';

	/** The build's step naming the servers and copying the URLs. */
	public const SNAPSHOT_COPY = 'snapshot copy';

	/** The build's step folding the URLs into `pages`, a row per page and server. */
	public const SNAPSHOT_PAGES = 'snapshot pages';

	/** The build's step creating one `urls` or `pages` index. */
	public const SNAPSHOT_INDEX = 'snapshot index';

	/** The build's step folding the URLs into `totals`. */
	public const SNAPSHOT_TOTALS = 'snapshot totals';

	/** A performance reader's span over one `App\Stats_Query` read of the stats rows. */
	public const STATS_QUERY = 'stats query';

	/** A performance reader's span walking one partition's flame index for rids. */
	public const FLAME_LOOKUP = 'flame lookup';

	/** `grep_requests`' span draining one firehose partition. */
	public const GREP_SCAN = 'grep scan';

	/**
	 * Every name above: its hook category (a key of `hook_categories.json`
	 * `_colors`, so an operator recolouring a category recolours its spans),
	 * and the `Findings` kind of a span that a rule edit never reaches
	 * inside — `upkeep`, the plugin's own work — or null for a point event.
	 *
	 * The builders' and the overview-prefetch job's own spans take Event
	 * Logger, except the two that hold other platform spans, which take a
	 * category of their own so the inner frames stand out: the flame
	 * builder's sweep runs a flush and so holds every other flush span, and
	 * takes Event Logger Shutdown; the snapshot build holds its steps, and
	 * takes Event Logger Snapshot. The performance readers' reads nest inside
	 * a command's span or a prefetch answer, and take Event Logger
	 * Reads. All four are this plugin's own categories, described and
	 * pattern-free like `Other`, so a third-party hook category's colour
	 * never moves a platform span.
	 *
	 * @var array<string,array{0: string, 1: 'upkeep'|null}>
	 */
	private const PLATFORM = [
		self::STATS_WRITES        => [ 'Event Logger', null ],
		self::STATS_SWEEP         => [ 'Event Logger Shutdown', 'upkeep' ],
		self::REQUESTS_WRITES     => [ 'Event Logger', null ],
		self::REQUESTS_CHECKPOINT => [ 'Event Logger', 'upkeep' ],
		self::REQUESTS_RESTORE    => [ 'Event Logger', 'upkeep' ],
		self::REQUESTS_EXPIRE     => [ 'Event Logger', null ],
		self::PREFETCH_ANSWER     => [ 'Event Logger', 'upkeep' ],
		self::SNAPSHOT_BUILD      => [ 'Event Logger Snapshot', 'upkeep' ],
		self::SNAPSHOT_GROUP      => [ 'Event Logger', 'upkeep' ],
		self::SNAPSHOT_COPY       => [ 'Event Logger', 'upkeep' ],
		self::SNAPSHOT_PAGES      => [ 'Event Logger', 'upkeep' ],
		self::SNAPSHOT_INDEX      => [ 'Event Logger', 'upkeep' ],
		self::SNAPSHOT_TOTALS     => [ 'Event Logger', 'upkeep' ],
		self::STATS_QUERY         => [ 'Event Logger Reads', 'upkeep' ],
		self::FLAME_LOOKUP        => [ 'Event Logger Reads', 'upkeep' ],
		self::GREP_SCAN           => [ 'Event Logger Reads', 'upkeep' ],
	];

	/**
	 * The `span_kind()`s a rule names: a hook, a transport or a custom event.
	 * Each one's `l` label names what a repeat is judged by — a custom
	 * event's the work, a hook's the caller `App\Core::origin_frame()` finds
	 * under `trace_hooks`, a transport's the code that ran the query or the
	 * call — and `significant_events` or a disable list acts on it.
	 *
	 * @var list<string>
	 */
	public const RULE_BOUND_KINDS = [ 'custom', 'hook', 'transport' ];

	/** What `listener_name()` puts between a listener's callable and its priority. */
	private const LISTENER_SEPARATOR = ' @';

	/**
	 * A wrapped listener's span: `<callable> @<priority>`, built from the
	 * separator the minter uses, unquoted because a const cannot call
	 * `preg_quote()`, so the separator must hold no regex metacharacter. The
	 * priority may be NEGATIVE, which a pattern without the sign silently
	 * reads as a custom event instead.
	 */
	private const LISTENER_PATTERN = '/' . self::LISTENER_SEPARATOR . '-?\d+$/';

	/**
	 * The one trim set, shared with the substrate's `spanBaseName()`: ASCII
	 * alone, because a `/u` pattern fails on a name that is not valid UTF-8.
	 */
	private const ASCII_WHITESPACE = " \t\n\r\v\f";

	/** A plugin file's load, as the profiler drop-in names it: `<slug> plugin`. */
	private const PLUGIN_LOAD_PATTERN = '/^\S+' . self::PLUGIN_LOAD_SUFFIX . '$/';

	/** Keyword a closing span logs: `<label> (complete)`. Capture 1 is the base name. */
	const PATTERN_COMPLETE = '/^(.+?) \(complete\)$/';

	/** Keyword an opening span logs: `<label> (start)`. Capture 1 is the base name. */
	const PATTERN_START = '/^(.+?) \(start\)$/';

	/** Recursion ceiling for the tree walks; deeper subtrees are left alone. */
	private const MAX_RECURSION_DEPTH = 50;

	/**
	 * Open-span ceiling; spans nested deeper are recorded but never matched.
	 * `Flame_Fold` bounds its own stack by the same number, which is why this
	 * ceiling is public and `MAX_RECURSION_DEPTH` is not.
	 */
	public const MAX_STACK_DEPTH = 50;

	/**
	 * Build a flame graph from one request's log entries.
	 *
	 * Each entry is a firehose line as `Log_Manager` wrote it: `k` holds the
	 * keyword (`<label> (start)` or `<label> (complete)`), `l` a stable label
	 * that aggregation groups on, `m` the volatile message, `ts` the moment the
	 * line was written, and a complete additionally carries `duration_ms`.
	 *
	 * A node's `name` carries the stable label — `<base>: <label>` — because
	 * that is the key aggregation merges on. `message` carries the start's raw
	 * message, or the complete's when the start had none, and is written only
	 * when it differs from the label; the graph shows it under the name.
	 *
	 * A start pushes a node, stamped with `t` — the span's offset in
	 * milliseconds from the request's own start, which is what positions it on
	 * the graph's x-axis. A complete matches the nearest open node of the same
	 * base name — LIFO, as `Log_Manager::complete()` itself matches — stamps
	 * its duration, then pops it along with everything above it. A frame's
	 * extent is therefore `[ t, t + value ]`. Children that outlive their
	 * parent survive in the tree with a value of 0, and a complete matching
	 * nothing is dropped.
	 *
	 * `t` is absent, never zero, wherever the offset is unknown: an entry with
	 * no usable `ts`, or a whole request logged without one. Zero is a real
	 * position and cannot double as "unknown".
	 *
	 * Spans nested beyond MAX_STACK_DEPTH are attached to the tree but never
	 * pushed, so their completes match nothing — or, when an ancestor shares
	 * the base name, the wrong node — and their own value stays 0. Their `t`
	 * is still honest, and `cover_children()` gives them an extent.
	 *
	 * The root starts at 0, and `cover_children()` raises it to cover the spans
	 * beneath it; the caller then takes the greater of that and the request's
	 * measured duration.
	 *
	 * @param array<array-key,mixed> $entries Log entries.
	 * @return array<string,mixed> Root node: `name`, `value`, `children`, plus `t` when the request was timestamped; each span node adds `i`, the zero-based position in `$entries` of the entry that opened it, whatever key it arrived under, and `message` where the span carried one.
	 */
	public static function build_flame_data( array $entries ): array {
		$origin = self::request_origin( $entries );
		$root   = [
			'name'     => 'request',
			'value'    => 0,
			'children' => [],
		];
		if ( null !== $origin ) {
			$root['t'] = 0.0;
		}

		// Open nodes: each frame's node by reference, its base and its label.
		/** @var array<int,array{node: array{name?: string,value?: mixed,children?: array<int,mixed>,t?: float,message?: string},name: string,label: string}> $stack */
		$stack   = [];
		$stack[] = [
			'node'  => &$root,
			'name'  => 'request',
			'label' => '',
		];

		foreach ( \array_values( $entries ) as $position => $entry ) {
			if ( ! \is_array( $entry ) ) {
				continue;
			}
			$keyword_raw = $entry['k'] ?? '';
			$keyword     = Core::str( $keyword_raw );

			if ( \preg_match( self::PATTERN_START, $keyword, $m ) ) {
				$base_name = $m[1];
				// 'l' = stable label (aggregation); 'm' = volatile message.
				$label    = Core::str( $entry['l'] ?? '' );
				$message  = self::message_of( $entry, $label );
				$new_node = [
					'name'     => self::node_name( $base_name, $label ),
					'value'    => 0,
					'children' => [],
				];
				if ( null !== $message ) {
					$new_node['message'] = $message;
				}
				// The row the frame IS; a nested render repeats n.
				$new_node['i'] = $position;
				$offset = self::offset_ms( $origin, $entry['ts'] ?? null );
				if ( null !== $offset ) {
					$new_node['t'] = $offset;
				}

				// Attach by reference so the complete can stamp it in place.
				$top_idx                                 = \count( $stack ) - 1;
				$stack[ $top_idx ]['node']['children'][] = &$new_node;

				// Push onto stack (with depth limit to prevent DoS).
				if ( \count( $stack ) < self::MAX_STACK_DEPTH ) {
					$stack[] = [
						'node'  => &$new_node,
						'name'  => $base_name,
						'label' => $label,
					];
				}
				unset( $new_node ); // Break reference for next iteration.

			} elseif ( \preg_match( self::PATTERN_COMPLETE, $keyword, $m ) ) {
				$base_name   = $m[1];
				$duration_ms = $entry['duration_ms'] ?? 0;

				// Search stack from top (LIFO) for matching name.
				$found_idx = -1;
				for ( $i = \count( $stack ) - 1; $i >= 1; $i-- ) { // Don't pop root.
					if ( ( $stack[ $i ]['name'] ?? null ) === $base_name ) {
						$found_idx = $i;
						break;
					}
				}

				if ( $found_idx >= 1 ) {
					$stack[ $found_idx ]['node']['value'] = $duration_ms;

					// The start's message outranks the complete's.
					$opened  = $stack[ $found_idx ];
					$message = $opened['node']['message'] ?? self::message_of( $entry, $opened['label'] ?? '' );
					if ( null !== $message ) {
						$stack[ $found_idx ]['node']['message'] = $message;
					}

					// Pop found_idx..top; orphans outlive parent (value=0).
					\array_splice( $stack, $found_idx );
				}
				// If not found, this is an orphaned complete - ignore it.
			}
		}

		// Number duplicate sibling names to prevent collapse on aggregation.
		self::number_duplicate_siblings( $root );
		// An unclosed span must still cover the children that did finish.
		self::cover_children_deep( $root );

		// Restore $root's string-keyed contract widened by the by-ref helpers.
		/** @var array<string,mixed> $result */
		$result = $root;
		return $result;
	}

	/**
	 * Apply `cover_children()` to a whole tree, deepest first.
	 *
	 * @param array<array-key,mixed> $node  Node to normalize, by reference.
	 * @param int                    $depth Current recursion depth.
	 */
	private static function cover_children_deep( array &$node, int $depth = 0 ): void {
		if ( $depth > self::MAX_RECURSION_DEPTH ) {
			return;
		}
		if ( ! empty( $node['children'] ) && \is_array( $node['children'] ) ) {
			foreach ( $node['children'] as &$child ) {
				if ( \is_array( $child ) ) {
					self::cover_children_deep( $child, $depth + 1 );
				}
			}
			unset( $child );
		}
		self::cover_children( $node );
	}

	/**
	 * Number duplicate sibling names with a hidden suffix, recursively.
	 *
	 * `merge_flame_children_incremental()` keys on `name`, so two siblings
	 * sharing one would collapse into a single aggregate node. Appending
	 * `\x00{N}` keeps them apart; every read path strips the suffix again
	 * before storage or display.
	 *
	 * @param array<array-key,mixed> $node  Flame node (modified by reference).
	 * @param int                    $depth Current recursion depth.
	 */
	private static function number_duplicate_siblings( array &$node, int $depth = 0 ): void {
		if ( $depth > self::MAX_RECURSION_DEPTH ) {
			return;
		}
		if ( empty( $node['children'] ) || ! \is_array( $node['children'] ) ) {
			return;
		}

		// Count occurrences of each name among siblings.
		$name_counts = [];
		foreach ( $node['children'] as $child ) {
			$child_name           = \is_array( $child ) ? ( $child['name'] ?? 'unknown' ) : 'unknown';
			$name                 = Core::str( $child_name, 'unknown' );
			$name_counts[ $name ] = ( $name_counts[ $name ] ?? 0 ) + 1;
		}

		// Add sequence numbers to duplicates.
		$name_seq = [];
		foreach ( $node['children'] as &$child ) {
			if ( ! \is_array( $child ) ) {
				continue;
			}
			$child_name = $child['name'] ?? 'unknown';
			$name       = Core::str( $child_name, 'unknown' );
			if ( $name_counts[ $name ] > 1 ) {
				$seq               = ( $name_seq[ $name ] ?? 0 ) + 1;
				$name_seq[ $name ] = $seq;
				$child['name']     = $name . "\x00" . $seq;
			}
			self::number_duplicate_siblings( $child, $depth + 1 );
		}
	}

	/**
	 * Offset in milliseconds from the request's start, to microsecond
	 * precision. Null — not zero — when either end is unknown, because zero is
	 * where the request itself begins, and null for a negative offset, which
	 * only a clock running backwards can produce.
	 *
	 * @param float|null $origin Request start, unix seconds.
	 * @param mixed      $ts     Entry timestamp, unix seconds.
	 * @return float|null Milliseconds elapsed, or null when unknown.
	 */
	public static function offset_ms( ?float $origin, mixed $ts ): ?float {
		if ( null === $origin || ! \is_numeric( $ts ) || (float) $ts <= 0 ) {
			return null;
		}
		$offset = \round( ( (float) $ts - $origin ) * 1000, 3 );
		return $offset < 0 ? null : $offset;
	}

	/**
	 * The name a span's frame takes: `<base>: <label>`, or the base alone when
	 * the span carries no label. The one rule, so a folded frame and an
	 * unfolded one name the same span alike; any label but '' is a label.
	 *
	 * @param string $base  Span base name, the key without ` (start)`.
	 * @param string $label The stable label the span was logged with, or ''.
	 * @return string The frame's name.
	 */
	public static function node_name( string $base, string $label ): string {
		return '' !== $label ? "{$base}: {$label}" : $base;
	}

	/**
	 * A span row's message, raw: none when it is empty or only repeats the
	 * label the node's name already carries.
	 *
	 * @param array<array-key,mixed> $entry The `(start)` or `(complete)` row.
	 * @param string                 $label The span's label.
	 * @return string|null
	 */
	private static function message_of( array $entry, string $label ): ?string {
		$message = Core::str( $entry['m'] ?? '' );
		return '' === $message || $message === $label ? null : $message;
	}

	/**
	 * The instant the request opened: the EARLIEST timestamp among its
	 * entries. `Log_Manager` writes `process (start)` first, so that is
	 * normally entry zero — but taking the minimum makes the ordering an
	 * enforced property rather than an assumed one, and one out-of-order
	 * entry would otherwise push every earlier span to a negative offset.
	 *
	 * `Core::right_now()` stamps every firehose line, so this is unix seconds
	 * with a microsecond fraction. The fraction is the whole point: it is what
	 * separates two spans inside the same second.
	 *
	 * @param array<array-key,mixed> $entries Log entries.
	 * @return float|null Unix seconds, or null when nothing was timestamped.
	 */
	private static function request_origin( array $entries ): ?float {
		$origin = null;
		foreach ( $entries as $entry ) {
			if ( ! \is_array( $entry ) ) {
				continue;
			}
			$ts = $entry['ts'] ?? null;
			if ( \is_numeric( $ts ) && (float) $ts > 0 ) {
				$origin = null === $origin ? (float) $ts : \min( $origin, (float) $ts );
			}
		}
		return $origin;
	}

	/**
	 * Finalize a flame node for display: convert sums to averages, strip
	 * suffixes, normalize parent ≥ children, and remove internal fields.
	 *
	 * The divisor is the aggregate's own request count, never a per-node tally,
	 * so a node appearing in a minority of requests averages down — the flame
	 * shows mean cost per request, not per appearance.
	 *
	 * Every node it keeps is finalized: past the recursion ceiling a node is
	 * finalized and its children are cut, never sent with a raw sum.
	 *
	 * @param array<array-key,mixed> $node        Flame node (modified by reference).
	 * @param int                    $total_count Requests the aggregate covers; 0 skips the averaging.
	 * @param int                    $depth       Current recursion depth.
	 */
	public static function finalize_flame_node( array &$node, int $total_count, int $depth = 0 ): void {
		// Strip hidden sequence suffix (\x00N) for duplicate sibling tracking.
		$node['name'] = self::strip_suffix( \is_string( $node['name'] ?? null ) ? $node['name'] : 'unknown' );

		// Convert sum to average across all requests for this URL.
		if ( $total_count > 0 && isset( $node['sum_value'] ) ) {
			$node['value'] = ( \is_numeric( $node['sum_value'] ) ? $node['sum_value'] : 0 ) / $total_count;
		} elseif ( ! isset( $node['value'] ) ) {
			$node['value'] = 0;
		}

		if ( $depth > self::MAX_RECURSION_DEPTH ) {
			$node['children'] = [];
		} elseif ( ! empty( $node['children'] ) && \is_array( $node['children'] ) ) {
			foreach ( $node['children'] as &$child ) {
				if ( \is_array( $child ) ) {
					/** @var array<string,mixed> $child */
					self::finalize_flame_node( $child, $total_count, $depth + 1 );
				}
			}
			unset( $child );
			self::cover_children( $node );
		}

		unset( $node['sum_value'] );
		unset( $node['seen_count'] );
	}

	/**
	 * Raise a node's `value` to the sum of its children's when it falls short.
	 *
	 * The browser's `pruneFlameGraph` prunes on a single value cutoff and takes
	 * a whole subtree with the node it drops, which is only safe because a
	 * child never exceeds its parent. `build_flame_data()` stamps each span's
	 * value from its own `(complete)` entry, so a span whose complete never
	 * arrived — request died, log truncated, entry dropped — keeps a 0 while
	 * its finished children keep real durations. Past 1000 nodes that 0 falls
	 * below the cutoff and silently deletes exactly the frames a viewer opened
	 * the graph to see.
	 *
	 * Where the whole family is positioned, the coverage a parent needs is its
	 * children's time EXTENT — last end minus its own start — not their sum.
	 * The two agree only when the children are contiguous; the gap between two
	 * spans is precisely what a viewer opens a 10-minute request to find, and
	 * summing hides it by widening the spans either side. Aggregate trees carry
	 * no `t`, having merged many requests, so they keep the sum.
	 *
	 * The sum stays the floor. Where two spans OVERLAP the extent is smaller
	 * than their combined width, and `treemapDice` scales children by the
	 * parent's value — so covering by the extent alone would paint them past
	 * its right edge. Overlap has no honest side-by-side layout anyway, and
	 * `withTimeSpacers` declines to position such a family for that reason.
	 *
	 * There is no merged case here because a merged node never reaches this:
	 * every node `build_flame_data()` makes is one span, and
	 * `merge_flame_children_incremental()` drops `t` on the way into the
	 * aggregate, so `$start` is null and the sum stands. Restoring `t` there
	 * would need the guard `Flame_Fold::positioned()` carries for the folded
	 * path — an extent read off a node standing for several spans measures
	 * from one of them to another's child.
	 *
	 * Children are assumed already covered, so callers walk bottom-up.
	 *
	 * @param array<array-key,mixed> $node Node to normalize, by reference.
	 */
	private static function cover_children( array &$node ): void {
		if ( empty( $node['children'] ) || ! \is_array( $node['children'] ) ) {
			return;
		}
		$children_sum = 0;
		$extent       = null;
		// Own start; null once any child is unpositioned: no honest extent.
		$start = \is_numeric( $node['t'] ?? null ) ? (float) $node['t'] : null;
		foreach ( $node['children'] as $child ) {
			if ( ! \is_array( $child ) ) {
				$start = null;
				continue;
			}
			$value         = \is_numeric( $child['value'] ?? null ) ? $child['value'] : 0;
			$children_sum += $value;
			if ( null === $start || ! \is_numeric( $child['t'] ?? null ) ) {
				$start = null;
				continue;
			}
			$extent = \max( $extent ?? 0.0, (float) $child['t'] + (float) $value );
		}
		$needed = null !== $start && null !== $extent
			? \max( $extent - $start, $children_sum )
			: $children_sum;

		$node_value = \is_numeric( $node['value'] ?? null ) ? $node['value'] : 0;
		if ( $needed > $node_value ) {
			$node['value'] = $needed;
		}
	}

	/**
	 * Strip hidden sequence suffixes (\x00N) from flame node names recursively.
	 *
	 * Run on a per-request tree before it is stored or displayed. Aggregate
	 * trees keep their suffixes until finalize_flame_node() strips them, since
	 * the suffix is what holds duplicate siblings apart across merges.
	 *
	 * @param array<string,mixed> $node  Flame node (modified by reference).
	 * @param int                 $depth Current recursion depth.
	 */
	public static function strip_name_suffixes( array &$node, int $depth = 0 ): void {
		if ( $depth > self::MAX_RECURSION_DEPTH ) {
			return;
		}
		$node['name'] = self::strip_suffix( Core::str( $node['name'] ?? '' ) );
		if ( ! empty( $node['children'] ) && \is_array( $node['children'] ) ) {
			foreach ( $node['children'] as &$child ) {
				if ( \is_array( $child ) ) {
					/** @var array<string,mixed> $child */
					self::strip_name_suffixes( $child, $depth + 1 );
				}
			}
			unset( $child );
		}
	}

	/**
	 * A node name without its duplicate-sibling suffix.
	 *
	 * `number_duplicate_siblings()` appends `\x00N` so a merge cannot collapse
	 * two siblings of the same name; nothing downstream should ever see it.
	 *
	 * @param string $name The stored name.
	 * @return string Everything before the first NUL, or the name unchanged.
	 */
	private static function strip_suffix( string $name ): string {
		$null_pos = \strpos( $name, "\x00" );
		return false === $null_pos ? $name : \substr( $name, 0, $null_pos );
	}

	/**
	 * Whether a rule names a span — a hook, a transport or a custom event —
	 * so its `l` label names what a repeat is judged by. A plugin load, a
	 * command, a Query Monitor timer, the nested engine's start-up and render
	 * and the plugin's own work are logged whatever the rule says, and a listener only because its hook is
	 * significant.
	 *
	 * @param string $span A span name, as the flame carries it.
	 * @return bool
	 */
	public static function rule_binds( string $span ): bool {
		return \in_array( self::span_kind( $span ), self::RULE_BOUND_KINDS, true );
	}

	/**
	 * The ten kinds of span the flame carries, classified once so auto-tune
	 * and every `Findings` reader agree. A custom event has no listeners,
	 * and prose crediting it with any sends the reader hunting a callback
	 * that does not exist. A query or HTTP span is the logger's own
	 * measurement, a plugin span is one plugin file's load, a command span is
	 * the frame of one command, and an upkeep span is the plugin's own work;
	 * the last three are logged whatever the rule says, and calling any of
	 * these a custom event proposes a rule edit that changes nothing. A `qm`
	 * span (a Query Monitor timer), a `nested` span (the gyrobase engine's
	 * render) and a `startup` span (that engine's start-up) are written
	 * whatever the rule names, so a rule never binds any of them. A hook
	 * is known by its BASE name: with hook tracing on, the frame carries the
	 * caller too.
	 *
	 * @param string $span A span name, as the flame carries it.
	 * @return 'transport'|'plugin'|'command'|'upkeep'|'qm'|'nested'|'startup'|'hook'|'listener'|'custom'
	 */
	public static function span_kind( string $span ): string {
		$base = self::base_name( $span );
		if ( self::is_transport_span( $base ) ) {
			return 'transport';
		}
		$engine = match ( $base ) {
			self::NESTED_STATE  => 'nested',
			self::STARTUP_STATE => 'startup',
			default             => null,
		};
		if ( null !== $engine ) {
			return $engine;
		}
		if ( self::QM_STATE === $base ) {
			return 'qm';
		}
		if ( self::is_plugin_load_span( $base ) ) {
			return 'plugin';
		}
		if ( \str_ends_with( $base, self::COMMAND_SUFFIX ) ) {
			return 'command';
		}
		$platform = self::PLATFORM[ $base ][1] ?? null;
		if ( null !== $platform ) {
			return $platform;
		}
		if ( self::is_hook_span( $base ) ) {
			return 'hook';
		}
		return self::is_listener_span( $base ) ? 'listener' : 'custom';
	}

	/**
	 * Whether a span belongs to a hook, as `App\Core::hook_start()` names one — by
	 * the suffix on its base, so a traced frame carrying its caller answers.
	 *
	 * @param string $span A span name, as the flame carries it.
	 * @return bool
	 */
	public static function is_hook_span( string $span ): bool {
		return \str_ends_with( self::base_name( $span ), self::HOOK_SUFFIX );
	}

	/**
	 * Whether a span is one plugin file's load, as the profiler drop-in times
	 * it. A slug is one token, which keeps an application's own multi-word
	 * event that happens to end in "plugin" out.
	 *
	 * @param string $span A span name, as the flame carries it.
	 * @return bool
	 */
	public static function is_plugin_load_span( string $span ): bool {
		return 1 === \preg_match( self::PLUGIN_LOAD_PATTERN, self::base_name( $span ) );
	}

	/**
	 * Whether a span is one of the logger's own round trips — a query
	 * (decision 22) or an outbound HTTP call (decision 20) — rather than a
	 * hook, a listener or a custom event the application logs.
	 *
	 * The vocabulary the fold needs lives here, beside the naming both machines
	 * compose spans with, because `Flame_Fold` folds a Perl or pyrobase
	 * producer's entries as readily as `App\Core`'s and must not reach up into
	 * one of them to ask; `App\Core` mints the names and reads the shapes here.
	 *
	 * @param string $span A span name, as the flame carries it.
	 * @return bool
	 */
	public static function is_transport_span( string $span ): bool {
		return \in_array( self::base_name( $span ), [ self::SQL_STATE, self::HTTP_STATE ], true );
	}

	/**
	 * Whether a span OVERLAYS time its enclosing span already counts — a
	 * wrapped listener, whose time is its hook's, or a Query Monitor timer,
	 * which the code laid over whatever it timed — so every sum of exclusive
	 * time leaves it out: a profile's total, the profiled time per request,
	 * a breakdown's bar, a parent's self time. The one predicate for both.
	 *
	 * @param string $span A span name, as the flame carries it.
	 * @return bool
	 */
	public static function is_overlay_span( string $span ): bool {
		return self::is_listener_span( $span ) || self::QM_STATE === self::base_name( $span );
	}

	/**
	 * Whether a span belongs to a wrapped listener rather than to a hook or to
	 * one of the application's own custom events.
	 *
	 * @param string $span A span name, as the flame carries it.
	 * @return bool
	 */
	public static function is_listener_span( string $span ): bool {
		return 1 === \preg_match( self::LISTENER_PATTERN, self::base_name( $span ) );
	}

	/**
	 * The inverse of `node_name()`: the span's own name, without the label it
	 * was logged with. A traced hook frame is `<hook> hook: <caller>`, and what
	 * kind of span it is — and what a rule can bind — is decided by the base.
	 *
	 * The substrate's `spanBaseName()` in PHP, rule for rule: a trailing
	 * ` (start)` or ` (complete)` comes off, ASCII whitespace is trimmed, then
	 * the name is cut at its first `: ` and trimmed again. A custom event named
	 * with a `: ` is cut at it; a name opening with one has no base before it
	 * and stays whole. The substrate's `tests/fixtures/span-base-names.json`
	 * holds both to one case list.
	 *
	 * @param string $name A frame's name, or a span keyword.
	 * @return string The base name.
	 */
	public static function base_name( string $name ): string {
		$base = \trim( (string) \preg_replace( '/ \((?:start|complete)\)$/D', '', $name ), self::ASCII_WHITESPACE );
		$at   = \strpos( $base, ': ' );
		return false === $at || 0 === $at ? $base : \trim( \substr( $base, 0, $at ), self::ASCII_WHITESPACE );
	}

	/**
	 * An aggregate tree without its lightest leaves, dropped one at a time
	 * until it holds `$max_nodes`, its root included. A leaf's weight is its
	 * `sum_value`; a parent left bare joins the queue as a leaf, so the
	 * heaviest paths are the last to go. The root stays whatever the cap.
	 *
	 * @param array<array-key,mixed> $root      Aggregate root.
	 * @param int                    $max_nodes Nodes the tree may keep.
	 * @return array<array-key,mixed>
	 */
	public static function prune_lightest( array $root, int $max_nodes ): array {
		$nodes = [];
		self::index_nodes( $root, -1, $nodes );
		$over = \count( $nodes ) - $max_nodes;
		if ( $over <= 0 ) {
			return $root;
		}
		/** @var \SplMinHeap<array{0: float, 1: int}> $lightest */
		$lightest = new \SplMinHeap();
		foreach ( $nodes as $id => [ , $weight, $children ] ) {
			if ( 0 < $id && 0 === $children ) {
				$lightest->insert( [ $weight, $id ] );
			}
		}
		$left    = \array_column( $nodes, 2 );
		$dropped = [];
		while ( $over > 0 && ! $lightest->isEmpty() ) {
			$id             = $lightest->extract()[1];
			$dropped[ $id ] = true;
			--$over;
			$parent = $nodes[ $id ][0];
			if ( 0 < $parent && 0 === --$left[ $parent ] ) {
				$lightest->insert( [ $nodes[ $parent ][1], $parent ] );
			}
		}
		$next = 0;
		return self::without( $root, $dropped, $next );
	}

	/**
	 * A tree rebuilt without the nodes `$dropped` names, walked in the same
	 * pre-order `index_nodes()` numbered it in.
	 *
	 * @param array<array-key,mixed> $node    The subtree.
	 * @param array<int,true>        $dropped Ids to leave out.
	 * @param int                    $next    The next id in the walk, by reference.
	 * @return array<array-key,mixed>
	 */
	private static function without( array $node, array $dropped, int &$next ): array {
		++$next;
		$kept = [];
		foreach ( \array_filter( Core::arr( $node['children'] ?? null ), 'is_array' ) as $child ) {
			$id    = $next;
			$child = self::without( $child, $dropped, $next );
			if ( ! isset( $dropped[ $id ] ) ) {
				$kept[] = $child;
			}
		}
		if ( isset( $node['children'] ) ) {
			$node['children'] = $kept;
		}
		return $node;
	}

	/**
	 * Every node of a tree in pre-order, as `[ parent, weight, children ]`,
	 * its id its position.
	 *
	 * @param array<array-key,mixed>                 $node   The subtree.
	 * @param int                                    $parent Its parent's id; -1 for the root.
	 * @param list<array{0: int, 1: float, 2: int}> $nodes  Collected, by reference.
	 */
	private static function index_nodes( array $node, int $parent, array &$nodes ): void {
		$id       = \count( $nodes );
		$children = \array_filter( Core::arr( $node['children'] ?? null ), 'is_array' );
		$nodes[]  = [
			$parent,
			Core::num_float( $node['sum_value'] ?? null ),
			\count( $children ),
		];
		foreach ( $children as $child ) {
			self::index_nodes( $child, $id, $nodes );
		}
	}

	/**
	 * Every platform name's colour: its hook category's, as `Hook_Categorizer`
	 * merges the base file with the operator's own, which the dashboards'
	 * colour map carries beneath the operator's per-span colours.
	 *
	 * Never throws: it runs while a page is built, and a failed taxonomy read
	 * must not take down the dashboards an operator would diagnose it with. A
	 * span whose category has no string colour is skipped and draws the default
	 * grey; `Hook_Categorizer` logs a failed read, and the shipped-taxonomy tests
	 * catch a category the file lacks.
	 *
	 * @return array<string,string> Span name to colour.
	 */
	public static function platform_colors(): array {
		$categories = Hook_Categorizer::get_categories();
		$colors     = [];
		foreach ( self::PLATFORM as $span => $row ) {
			$colour = $categories[ $row[0] ] ?? null;
			if ( ! \is_string( $colour ) ) {
				continue;
			}
			$colors[ $span ] = $colour;
		}
		return $colors;
	}

	/**
	 * A wrapped listener's span name, as `App\Core::wrap_callbacks()` mints it
	 * and `is_listener_span()` reads it: one format, one owner.
	 *
	 * @param string $callable The listener's short name.
	 * @param int    $priority The priority it is registered at, sign and all.
	 * @return string
	 */
	public static function listener_name( string $callable, int $priority ): string {
		return $callable . self::LISTENER_SEPARATOR . $priority;
	}

	/**
	 * The hook a span's base stands for: `App\Core::hook_start()` suffixes the
	 * hook's name, and a rule stores it bare, so a reader comparing a span to
	 * a rule takes the suffix off here. A name without it comes back as given.
	 *
	 * @param string $base A span's base name.
	 * @return string The hook name a rule would store.
	 */
	public static function hook_name( string $base ): string {
		return \str_ends_with( $base, self::HOOK_SUFFIX )
			? \substr( $base, 0, -\strlen( self::HOOK_SUFFIX ) )
			: $base;
	}

	/**
	 * Merge child nodes from a per-request flame into the per-URL aggregate
	 * children additively (sums-not-means). Each node carries `sum_value`, the
	 * sum of inclusive durations across every request the node was seen in;
	 * `finalize_flame_node()` turns that into a display value at flush time.
	 * An incoming node that carries a `sum_value` of its own comes from
	 * another aggregate, and adds that sum where a request's node adds its `value`.
	 *
	 * Node `name` is the merge key, which is why build_flame_data numbers
	 * duplicate siblings first. An incoming node's `message` and `t` never
	 * reach the aggregate, which has merged many requests and so has no single
	 * position: a merged node holds `name`, `sum_value` and `children`,
	 * nothing else. Finalize divides by the aggregate's own request count, so
	 * no per-node tally is kept.
	 *
	 * @param array<array-key,mixed> $existing Existing aggregate children (list).
	 * @param array<array-key,mixed> $incoming Incoming per-request children (list).
	 * @param int                    $depth    Current recursion depth.
	 * @return array<int,mixed> Merged aggregate children, re-indexed as a list.
	 */
	public static function merge_flame_children_incremental( array $existing, array $incoming, int $depth = 0 ): array {
		if ( $depth > self::MAX_RECURSION_DEPTH ) {
			return \array_values( $existing );
		}

		/** @var array<string,array<string,mixed>> $indexed */
		$indexed = [];
		foreach ( $existing as $child ) {
			if ( ! \is_array( $child ) ) {
				continue;
			}
			$child_name = \is_string( $child['name'] ?? null ) ? $child['name'] : 'unknown';
			$indexed[ $child_name ] = $child;
		}

		foreach ( $incoming as $child ) {
			if ( ! \is_array( $child ) ) {
				continue;
			}
			$name           = \is_string( $child['name'] ?? null ) ? $child['name'] : 'unknown';
			$incoming_value = Core::num_float( $child['sum_value'] ?? $child['value'] ?? null );
			if ( ! isset( $indexed[ $name ] ) ) {
				$indexed[ $name ] = [
					'name'      => $name,
					'sum_value' => $incoming_value,
					'children'  => [],
				];
			} else {
				$indexed[ $name ]['sum_value'] = Core::num_float( $indexed[ $name ]['sum_value'] ?? null ) + $incoming_value;
			}

			$child_children   = $child['children'] ?? null;
			$indexed_children = $indexed[ $name ]['children'] ?? [];
			if ( ! empty( $child_children ) && \is_array( $child_children ) ) {
				$indexed[ $name ]['children'] = self::merge_flame_children_incremental(
					\array_values( Core::arr( $indexed_children ) ),
					\array_values( $child_children ),
					$depth + 1
				);
			}
		}

		return \array_values( $indexed );
	}
}
