/* global requestAnimationFrame */
/**
 * Log Entries Table
 *
 * Renders one request's log entries as an indented, foldable table in the
 * request-detail modal. Entries arrive already indented and pair-tagged from
 * `computeIndentedEntries()`; this component owns only view state — which
 * pairs are unfolded, which long message bodies are open, which rows the
 * search matched, and which range the pair swatch highlights.
 *
 * Folding a `(start)`/`(complete)` pair replaces both rows and everything
 * between them with one merged row, computed by `computeVisibleEntries()`.
 * The outermost `process` pair never folds.
 *
 * Search is debounced, counts a start/complete pair once, and answers to
 * `/`, `n`, `p`, and Escape. `revealRef` hands `reveal()` back to the
 * parent so the flame graph can unfold and scroll to a clicked span.
 */

import {
	useState,
	useCallback,
	useMemo,
	useEffect,
	useLayoutEffect,
	useRef,
} from '@wordpress/element';
import { __, _n, sprintf } from '@wordpress/i18n';
import { SearchControl } from '@wordpress/components';
import {
	getStateColor,
	hexToRgba,
	isCommandSpan,
	spanBaseName,
} from '@newspack-nodes/shared/utils/formatUtils';
import { isTypingTarget } from '@newspack-nodes/shared/utils/isTypingTarget';
import {
	computeVisibleEntries,
	formatDots,
	formatFullTimestamp,
	getAncestorPairIds,
	hasPair,
	isEmptyPairComplete,
	isEmptyPairStart,
	isFoldablePairComplete,
	isFoldablePairStart,
	isRequestTerminal,
	formatBody,
	pairBaseName,
	pairCompleteName,
} from '../utils/logEntryUtils';
import type {
	IndentedRow,
	LogEntry,
	MergedRow,
	ShownRow,
	VisibleRow,
} from '../utils/logEntryUtils';
import type { WindowPageValue } from '../performancePageData';
import type {
	CSSProperties,
	MouseEvent,
	ReactElement,
	ReactNode,
	RefObject,
} from 'react';

/** A row the table finds: by its pair's id, or by its place in `entries`. */
type RowSelector = { pairId?: number | null; entryIdx?: number };

/** The fatal a row draws: its message, then where it was raised. */
interface Fatal {
	message: string;
	where: string;
}

/**
 * Whether an entry carries its own duration stat.
 *
 * @param entry Log entry.
 * @return True when duration_ms is set.
 */
const hasDuration = (
	entry: VisibleRow
): entry is VisibleRow & { duration_ms: number } =>
	null !== entry.duration_ms && undefined !== entry.duration_ms;

/**
 * Index of a pair's `(start)` row in the full entries array, or -1.
 *
 * @param entries Full indented entries array.
 * @param pairId  The pair to look up.
 * @return Index of the start row, or -1.
 */
const findStartIdx = ( entries: IndentedRow[], pairId: number ): number =>
	entries.findIndex(
		( e ) => e.pairId === pairId && null !== pairBaseName( e.k )
	);

/**
 * Render a merged row's time cell: both ends when they fall in different
 * tenths, a dot per 10ms tick when they share one, else the row's ruler time.
 * A row knowing only one end shows that end.
 *
 * @param entry Merged entry.
 * @return Time cell content.
 */
const renderMergedTime = ( entry: MergedRow ): ReactNode => {
	if ( ! entry.startTs || ! entry.endTs ) {
		return formatFullTimestamp( entry.startTs || entry.endTs );
	}
	const startTime = formatFullTimestamp( entry.startTs );
	const endTime = formatFullTimestamp( entry.endTs );
	const startH = Math.round( entry.startTs * 100 );
	const endH = Math.round( entry.endTs * 100 );
	const dots = endH - startH;
	const spansTenths = Math.floor( startH / 10 ) !== Math.floor( endH / 10 );
	if ( ( startTime && endTime && spansTenths ) || dots > 9 ) {
		return (
			<>
				{ startTime }
				<br />
				{ endTime }
			</>
		);
	}
	return dots > 0 ? formatDots( dots ) : entry.displayTime;
};

/**
 * Collect all descendant pairIds between a start entry and its matching complete.
 *
 * Empty pairs — a start immediately followed by its own complete — are left
 * out: they always render as a single merged row, so unfolding them changes
 * nothing.
 *
 * @param entries  Full indented entries array.
 * @param startIdx Index of the (start) entry.
 * @param pairId   The pairId of the start entry.
 * @return Array of descendant pairIds (not including the parent).
 */
const collectDescendantPairIds = (
	entries: IndentedRow[],
	startIdx: number,
	pairId: number
): number[] => {
	const ids: number[] = [];
	for ( let i = startIdx + 1; i < entries.length; i++ ) {
		const e = entries[ i ];
		if ( e.pairId === pairId && null !== pairCompleteName( e.k ) ) {
			break;
		}
		if (
			hasPair( e ) &&
			e.pairId !== pairId &&
			null !== pairBaseName( e.k ) &&
			! isEmptyPairStart( entries, i )
		) {
			ids.push( e.pairId );
		}
	}
	return ids;
};

/**
 * Active highlight state — the currently flashed row and the timer that
 * clears it, so navigating to a new match drops the old highlight at once.
 * Module-scoped, so exactly one highlight exists across every mounted table.
 */
let activeHighlight: {
	row: Element | null;
	timer: ReturnType< typeof setTimeout > | undefined;
} = { row: null, timer: undefined };

/**
 * Drop the flashed row's `is-flash` and cancel the timer that would have
 * dropped it, so a new highlight never inherits the old one's countdown.
 */
const clearHighlight = () => {
	activeHighlight.row?.classList.remove( 'is-flash' );
	clearTimeout( activeHighlight.timer );
	activeHighlight = { row: null, timer: undefined };
};

/**
 * How a row is brought into view: centered in whatever scrolls the table,
 * which in the request modal is its content pane rather than the window.
 */
const CENTERED: ScrollIntoViewOptions = {
	behavior: 'smooth',
	block: 'center',
};

/**
 * The table row a selector names, by data-pair-id or data-entry-idx.
 *
 * @param table    The table element.
 * @param selector Either { pairId: number } or { entryIdx: number }.
 * @return The row, or null when it is off screen.
 */
const findRow = ( table: Element, selector: RowSelector ): Element | null => {
	if ( selector.pairId !== undefined ) {
		for ( const r of table.querySelectorAll( 'tr[data-pair-id]' ) ) {
			if (
				r.getAttribute( 'data-pair-id' ) === String( selector.pairId )
			) {
				return r;
			}
		}
		return null;
	}
	return table.querySelector( `tr[data-entry-idx="${ selector.entryIdx }"]` );
};

/**
 * Whether a row's top sits outside what scrolls it: the nearest ancestor
 * whose overflow scrolls, else the window.
 *
 * @param row The table row.
 * @return True when the row's top is out of view.
 */
const topOutOfView = ( row: Element ): boolean => {
	let view: { top: number; bottom: number } = {
		top: 0,
		bottom: window.innerHeight,
	};
	for ( let el = row.parentElement; el; el = el.parentElement ) {
		const { overflowY } = window.getComputedStyle( el );
		// overflow-x alone computes overflow-y to auto: it must also scroll.
		if (
			( 'auto' === overflowY || 'scroll' === overflowY ) &&
			el.scrollHeight > el.clientHeight
		) {
			view = el.getBoundingClientRect();
			break;
		}
	}
	const { top } = row.getBoundingClientRect();
	return top < view.top || top >= view.bottom;
};

/**
 * Flash-highlight a row, dropping any highlight before it: `is-flash` on the
 * row, which `tables.scss` rings cell by cell. The highlight clears itself
 * after two seconds, or sooner if another call preempts it.
 *
 * @param row The table row.
 */
const highlightRow = ( row: Element ) => {
	clearHighlight();
	row.classList.add( 'is-flash' );
	activeHighlight.row = row;
	activeHighlight.timer = setTimeout( () => {
		clearHighlight();
	}, 2000 );
};

/**
 * Scroll to a table row by data-pair-id or data-entry-idx and flash-highlight it.
 *
 * The lookup runs inside `requestAnimationFrame` so the row an expand just
 * revealed exists in the DOM by the time we query for it.
 *
 * @param tableRef React ref to the table element.
 * @param selector Either { pairId: number } or { entryIdx: number }.
 */
const scrollToAndHighlight = (
	tableRef: RefObject< HTMLTableElement >,
	selector: RowSelector
) => {
	requestAnimationFrame( () => {
		if ( ! tableRef.current ) {
			return;
		}
		clearHighlight();
		const row = findRow( tableRef.current, selector );
		if ( row ) {
			row.scrollIntoView( CENTERED );
			highlightRow( row );
		}
	} );
};

/**
 * Lines a message body may run to before it folds behind a Show more link,
 * and the number shown while it is folded.
 */
const BODY_FOLD_LINES = 5;

/**
 * Keywords whose body never folds, however long it runs.
 *
 * The curated environment map is read whole or not at all, and one entry
 * carries it per request, so a fold link on it costs a click and saves
 * nothing.
 */
const NEVER_FOLDED = new Set( [ 'environment_v3' ] );

/**
 * What the producer shaped as a statement — `App\Core::SQL_LEAD`, verb for
 * verb. A statement's clauses are what a reader came for, so one never folds,
 * whichever frame carries it: the `sql` span, gyrobase's query frames, or a
 * hook whose first argument was a query.
 */
const STATEMENT_LEAD =
	/^\s*(?:SELECT|INSERT|UPDATE|DELETE|REPLACE|SHOW|DESCRIBE|EXPLAIN|CREATE|ALTER|DROP|TRUNCATE)\b/i;

/**
 * Cancel a Cmd/Ctrl press on the rows. That press opens the click that
 * unfolds a subtree, and Firefox would otherwise select and outline the cells
 * under it. A plain press keeps its default, so a drag still selects text.
 *
 * @param event Mousedown event.
 */
function cancelModifiedPress( event: MouseEvent ) {
	if ( event.metaKey || event.ctrlKey ) {
		event.preventDefault();
	}
}

/**
 * Log Entries Table component.
 *
 * Every pair starts folded: `expandedSet` holds the pairIds the reader has
 * opened, and an empty set means everything is collapsed.
 *
 * @param props Component props.
 * @return Rendered component or null if there are no entries.
 */
export default function LogEntriesTable( {
	entries,
	realCount,
	revealRef,
	request,
}: {
	/** Array of indented log entries (from computeIndentedEntries). */
	entries: IndentedRow[];
	/**
	 * Count of real (non-placeholder) entries; the heading falls back to
	 * entries.length.
	 */
	realCount?: number;
	/** Ref the component fills with `reveal( n, path )`, the flame graph's way in. */
	revealRef?: WindowPageValue[ 'revealRef' ];
	/**
	 * The record the entries belong to; its `fatal_*` fields render on the
	 * request's terminal row, `(complete)` or `(aborted)`, whose stored entry
	 * `Request_Builder_Node` keeps without them.
	 */
	request?: {
		fatal_error?: string;
		fatal_file?: string;
		fatal_line?: number;
		fatal_plugin?: string;
	} | null;
} ): ReactElement | null {
	const tableRef = useRef< HTMLTableElement >( null );
	const searchContainerRef = useRef< HTMLDivElement >( null );
	const [ expandedSet, setExpandedSet ] = useState(
		() => new Set< number >()
	);
	// Bodies opened past BODY_FOLD_LINES, keyed by position in `entries`.
	const [ expandedBodies, setExpandedBodies ] = useState(
		() => new Set< number >()
	);
	// The row a shrink left, centered once laid out if its top is out of view.
	const centerAfterShrinkRef = useRef< RowSelector | null >( null );
	const [ highlightRange, setHighlightRange ] = useState< {
		start: number;
		end: number;
	} | null >( null );

	// Search state.
	const [ searchQuery, setSearchQuery ] = useState( '' );
	const [ matchedIndices, setMatchedIndices ] = useState< number[] >( [] );
	const [ currentMatchIndex, setCurrentMatchIndex ] = useState( -1 );
	// The fold and body state the first search navigation found.
	const preSearchRef = useRef< {
		expanded: Set< number >;
		bodies: Set< number >;
	} | null >( null );
	// The body opened only to show the current match; put back on the next one.
	const matchOpenedRef = useRef< number | null >( null );
	const searchTimerRef = useRef< ReturnType< typeof setTimeout > | null >(
		null
	);

	/**
	 * Each message body as shown, computed once per entry list and keyed on
	 * the message itself: render, search and fold all read this one text, so
	 * what is matched is what is marked, and a row rebuilt around the same
	 * message pays nothing. A merged row's complete side is covered because
	 * the complete row is itself in `entries`.
	 */
	const bodies = useMemo( () => {
		const map = new Map< unknown, string >();
		for ( const e of entries ) {
			if ( ! map.has( e.m ) ) {
				map.set( e.m, formatBody( e.m ) );
			}
		}
		return map;
	}, [ entries ] );

	/**
	 * The fatal the request ended on, as its row draws it: the message, then
	 * `file:line` with the plugin it was raised in. Null for a record with none.
	 */
	const fatal = useMemo( (): Fatal | null => {
		if ( ! request?.fatal_error ) {
			return null;
		}
		const where = `${ request.fatal_file }:${ request.fatal_line }`;
		return {
			message: request.fatal_error,
			where: request.fatal_plugin
				? sprintf(
						// translators: 1: file:line the fatal was raised at, 2: plugin slug.
						__(
							'%1$s (plugin %2$s)',
							'newspack-event-logger-nodes'
						),
						where,
						request.fatal_plugin
				  )
				: where,
		};
	}, [ request ] );

	/**
	 * The fatal a row draws: the record's fatal, on the request's terminal row.
	 *
	 * @param entry Log entry object.
	 * @return The fatal, or null.
	 */
	const fatalOf = useCallback(
		( entry: LogEntry ): Fatal | null =>
			isRequestTerminal( entry.k ) ? fatal : null,
		[ fatal ]
	);

	/**
	 * Recompute matches 150ms after the query settles.
	 *
	 * A match is a case-insensitive substring hit on the keyword or on the
	 * message (objects are matched against their JSON), which on the
	 * request's terminal row includes the fatal it draws; the trace labels
	 * `l` and `caller` render on the row but are not searched. One start/complete
	 * pair counts once: when the query matched the start's keyword, the
	 * complete's identical keyword is skipped unless its own message also
	 * matched. Keywords are tested suffix-anchored, like the parser, so a
	 * truncated tail such as `foo (start` opts out of the pairing rule.
	 * Placeholder gap rows never match.
	 */
	useEffect( () => {
		if ( searchTimerRef.current ) {
			clearTimeout( searchTimerRef.current );
		}

		if ( ! searchQuery ) {
			setMatchedIndices( [] );
			setCurrentMatchIndex( -1 );
			return;
		}

		searchTimerRef.current = setTimeout( () => {
			const query = searchQuery.toLowerCase();
			const matches: number[] = [];
			// Starts precede their completes, so one pass suffices.
			const startKeywordHits = new Set< number >();

			for ( let i = 0; i < entries.length; i++ ) {
				const e = entries[ i ];
				if ( e.isPlaceholder ) {
					continue;
				}
				const keyword = ( e.k || '' ).toLowerCase();
				const ended = fatalOf( e );
				const message = [
					bodies.get( e.m ) ?? '',
					ended?.message ?? '',
					ended?.where ?? '',
				]
					.join( '\n' )
					.toLowerCase();

				const keywordHit = keyword.includes( query );
				const messageHit = message.includes( query );
				if ( ! keywordHit && ! messageHit ) {
					continue;
				}
				const paired = hasPair( e );
				if ( keywordHit && paired && null !== pairBaseName( e.k ) ) {
					startKeywordHits.add( e.pairId );
				}
				// The pair's start already matched — count the pair once.
				if (
					! messageHit &&
					paired &&
					null !== pairCompleteName( e.k ) &&
					startKeywordHits.has( e.pairId )
				) {
					continue;
				}
				matches.push( i );
			}

			setMatchedIndices( matches );
			setCurrentMatchIndex( -1 );
		}, 150 );

		return () => {
			if ( searchTimerRef.current ) {
				clearTimeout( searchTimerRef.current );
			}
		};
	}, [ searchQuery, entries, bodies, fatalOf ] );

	/**
	 * Every pairId that can be unfolded — the set "Unfold All" applies and
	 * search navigation checks before expanding an ancestor. Empty pairs and
	 * the outermost `process` pair are excluded; neither has anything to
	 * reveal. `isFoldablePairStart()` owns that test and matches the base name
	 * exactly, so `process queue (start)` is a foldable pair like any other.
	 */
	const allPairIds = useMemo( () => {
		const ids = new Set< number >();
		for ( let i = 0; i < entries.length; i++ ) {
			const entry = entries[ i ];
			if (
				hasPair( entry ) &&
				isFoldablePairStart( entry.k ) &&
				! isEmptyPairStart( entries, i )
			) {
				ids.add( entry.pairId );
			}
		}
		return ids;
	}, [ entries ] );

	/**
	 * Jump to one search match: unfold its ancestors, scroll, and highlight.
	 *
	 * The first navigation of a search snapshots the reader's fold state so
	 * `clearSearch()` can restore it. A match that is itself half of an empty
	 * pair owns no row — the merged row stands in for both halves — so it is
	 * addressed by pairId; every other match by entry index.
	 *
	 * @param matchIdx Index into matchedIndices; out-of-range is ignored.
	 */
	const navigateToMatch = useCallback(
		( matchIdx: number ) => {
			if ( matchIdx < 0 || matchIdx >= matchedIndices.length ) {
				return;
			}

			// Snapshot fold and body state before first search navigation.
			if ( preSearchRef.current === null ) {
				preSearchRef.current = {
					expanded: new Set( expandedSet ),
					bodies: new Set( expandedBodies ),
				};
			}

			const entryIdx = matchedIndices[ matchIdx ];
			const ancestorIds = getAncestorPairIds( entryIdx, entries );

			setExpandedSet( ( prev ) => {
				const next = new Set( prev );
				for ( const id of ancestorIds ) {
					if ( allPairIds.has( id ) ) {
						next.add( id );
					}
				}
				return next;
			} );

			// @longform A match can sit past the fold, so the body opens with
			// the row. That open is TRANSIENT — stepping to the next match puts
			// it back, so walking a search leaves no trail of bodies the reader
			// never chose to open; one already open is left alone.
			const prior = matchOpenedRef.current;
			matchOpenedRef.current = expandedBodies.has( entryIdx )
				? null
				: entryIdx;

			setExpandedBodies( ( prev ) => {
				const next = new Set( prev );
				if ( null !== prior && prior !== entryIdx ) {
					next.delete( prior );
				}
				next.add( entryIdx );
				return next;
			} );

			setCurrentMatchIndex( matchIdx );

			// Empty-pair match: scroll by pairId (row carries start idx).
			const ownPairId = entries[ entryIdx ]?.pairId;
			const staysFolded =
				isEmptyPairStart( entries, entryIdx ) ||
				isEmptyPairComplete( entries, entryIdx );
			scrollToAndHighlight(
				tableRef,
				staysFolded ? { pairId: ownPairId } : { entryIdx }
			);
		},
		[ matchedIndices, entries, expandedSet, expandedBodies, allPairIds ]
	);

	/** Step to the next match, wrapping past the last one. */
	const gotoNext = useCallback( () => {
		navigateToMatch(
			currentMatchIndex + 1 >= matchedIndices.length
				? 0
				: currentMatchIndex + 1
		);
	}, [ navigateToMatch, currentMatchIndex, matchedIndices ] );

	/** Step to the previous match, wrapping past the first one. */
	const gotoPrev = useCallback( () => {
		navigateToMatch(
			currentMatchIndex - 1 < 0
				? matchedIndices.length - 1
				: currentMatchIndex - 1
		);
	}, [ navigateToMatch, currentMatchIndex, matchedIndices ] );

	/**
	 * Clear the search and restore the fold state the search expanded past.
	 */
	const clearSearch = useCallback( () => {
		setSearchQuery( '' );
		setMatchedIndices( [] );
		setCurrentMatchIndex( -1 );
		if ( preSearchRef.current !== null ) {
			setExpandedSet( preSearchRef.current.expanded );
			setExpandedBodies( preSearchRef.current.bodies );
			preSearchRef.current = null;
			matchOpenedRef.current = null;
		}
	}, [] );

	/**
	 * Document-level search keybindings, captured before other handlers see
	 * them: `/` focuses the input, `n` and `p` (or `N`) walk the matches
	 * wrapping at both ends, and Escape clears the search. Typing in an input
	 * suppresses `n`/`p`; Enter navigates from inside the field instead.
	 */
	useEffect( () => {
		const handleKeyDown = ( e: globalThis.KeyboardEvent ) => {
			// Escape clears a search; the next one reaches the window's close.
			if ( e.key === 'Escape' && searchQuery ) {
				e.preventDefault();
				e.stopPropagation();
				clearSearch();
				return;
			}

			// '/' focuses search input.
			const typing = isTypingTarget( e.target );
			if ( e.key === '/' && ! typing ) {
				e.preventDefault();
				e.stopPropagation();
				const input =
					searchContainerRef.current?.querySelector( 'input' );
				if ( input ) {
					input.focus();
				}
				return;
			}

			// Skip n/p while typing in an input (Enter navigates).
			if ( typing ) {
				return;
			}

			if ( ! searchQuery || matchedIndices.length === 0 ) {
				return;
			}

			if ( e.key === 'n' && ! e.shiftKey ) {
				e.preventDefault();
				gotoNext();
			} else if ( e.key === 'p' || e.key === 'N' ) {
				e.preventDefault();
				gotoPrev();
			}
		};

		document.addEventListener( 'keydown', handleKeyDown, true );
		return () =>
			document.removeEventListener( 'keydown', handleKeyDown, true );
	}, [ searchQuery, matchedIndices, gotoNext, gotoPrev, clearSearch ] );

	/** The rows the current fold state leaves on screen. */
	const visibleEntries = useMemo(
		() => computeVisibleEntries( entries, expandedSet ),
		[ entries, expandedSet ]
	);

	/**
	 * Map flame-graph paths to pairIds, so `reveal()` can resolve a frame that
	 * carries no entry position — one of a request folded under load — to a row.
	 *
	 * `Flame_Fold` builds such a frame, named by `Flame_Tree::node_name()` alone
	 * (`name: label`), so each open pair keys its node-name path. A folded row
	 * owns its path over a kept instance of it, because the merged frame is
	 * the folded row; otherwise the first occurrence does. The base-name path
	 * is the last resort, in a map of its own so it never shadows a node path,
	 * and both it and `pairForPath()` cut each name through `spanBaseName()`.
	 * A `(complete)` closes the innermost open pair of its base, as
	 * `computeIndentedEntries()` matches it, since a spliced start carries a
	 * label its complete does not.
	 */
	const pathToPairId = useMemo( () => {
		const byNode: Record< string, number > = {};
		const byBase: Record< string, number > = {};
		const stack: Array< { name: string; node: string } > = [];

		for ( const entry of entries ) {
			const keyword = entry.k || '';
			const name = pairBaseName( keyword );
			const closes = pairCompleteName( keyword );

			if ( null !== name && hasPair( entry ) ) {
				const label =
					typeof entry.l === 'string' && entry.l ? entry.l : '';
				stack.push( {
					name,
					node: label ? `${ name }: ${ label }` : name,
				} );
				const nodeKey = stack.map( ( s ) => s.node ).join( '/' );
				if ( entry.fromFold || ! ( nodeKey in byNode ) ) {
					byNode[ nodeKey ] = entry.pairId;
				}
				const baseKey = stack
					.map( ( s ) => spanBaseName( s.name ) )
					.join( '/' );
				if ( ! ( baseKey in byBase ) ) {
					byBase[ baseKey ] = entry.pairId;
				}
			} else if ( null !== closes ) {
				const base = spanBaseName( closes );
				for ( let i = stack.length - 1; i >= 0; i-- ) {
					if ( spanBaseName( stack[ i ].name ) === base ) {
						stack.splice( i, 1 );
						break;
					}
				}
			}
		}
		return { byNode, byBase };
	}, [ entries ] );

	/**
	 * The pair the frame's path names, for a frame carrying no entry position:
	 * the node-name path first, the base-name path after it. A path naming
	 * nothing is undefined.
	 *
	 * @param path Node names from the flame root down to the span.
	 * @return The pair id, or undefined.
	 */
	const pairForPath = useCallback(
		( path: string[] ): number | undefined => {
			// Flame graph paths have an extra "request" root — strip it.
			const cleanPath = path[ 0 ] === 'request' ? path.slice( 1 ) : path;
			const baseKey = cleanPath.map( spanBaseName ).join( '/' );
			return (
				pathToPairId.byNode[ cleanPath.join( '/' ) ] ??
				pathToPairId.byBase[ baseKey ]
			);
		},
		[ pathToPairId ]
	);

	/**
	 * Reveal the row a flame frame is: expand its ancestors and scroll to it.
	 *
	 * The frame carries the position of the entry it opened at, and that row
	 * is the answer whatever the span is called or numbered: two spans one
	 * caller opened share every name, and a nested render repeats n. Only a
	 * frame carrying no position — a folded request's — is resolved by its
	 * path. An unresolvable frame is a no-op, and an empty pair stays merged.
	 *
	 * @param i    The entry position the frame opened at, or null.
	 * @param path Segment names from the flame root down to the span.
	 */
	const reveal = useCallback(
		( i: number | null, path: string[] ) => {
			const opened =
				null === i ? undefined : entries.find( ( e ) => e.i === i );
			const targetPairId = hasPair( opened )
				? opened.pairId
				: pairForPath( path );
			if ( targetPairId === undefined ) {
				return;
			}

			const targetIdx = findStartIdx( entries, targetPairId );

			const ancestorIds =
				targetIdx >= 0
					? getAncestorPairIds( targetIdx, entries )
					: new Set< number >();
			ancestorIds.add( targetPairId );

			setExpandedSet( ( prev ) => {
				const next = new Set( prev );
				for ( const id of ancestorIds ) {
					if ( allPairIds.has( id ) ) {
						next.add( id );
					}
				}
				return next;
			} );

			scrollToAndHighlight( tableRef, { pairId: targetPairId } );
		},
		[ pairForPath, entries, allPairIds ]
	);

	// Hand reveal to the parent while mounted; the flame calls it on Cmd-click.
	useEffect( () => {
		if ( ! revealRef ) {
			return undefined;
		}
		revealRef.current = reveal;
		return () => {
			if ( revealRef.current === reveal ) {
				revealRef.current = null;
			}
		};
	}, [ revealRef, reveal ] );

	/**
	 * Toggle fold for a single pair. Folding also removes all descendant pairIds.
	 *
	 * `recursive` — a Cmd/Ctrl-click — only ever unfolds: an already-open pair
	 * stays open and its descendants open with it.
	 *
	 * @param pairId    The pairId to toggle.
	 * @param entryIdx  Index in the full entries array.
	 * @param recursive If true, unfold all descendants too.
	 */
	const toggleFold = useCallback(
		( pairId: number, entryIdx: number, recursive: boolean ) => {
			setExpandedSet( ( prev ) => {
				const next = new Set( prev );
				if ( next.has( pairId ) && ! recursive ) {
					// Folding: remove this and all descendants.
					next.delete( pairId );
					const descendants = collectDescendantPairIds(
						entries,
						entryIdx,
						pairId
					);
					for ( const id of descendants ) {
						next.delete( id );
					}
				} else {
					// Unfolding.
					next.add( pairId );
					if ( recursive ) {
						const descendants = collectDescendantPairIds(
							entries,
							entryIdx,
							pairId
						);
						for ( const id of descendants ) {
							next.add( id );
						}
					}
				}
				return next;
			} );
		},
		[ entries ]
	);

	/** Collapse every pair. */
	const foldAll = useCallback( () => {
		setExpandedSet( new Set< number >() );
	}, [] );

	/** Expand every pair that has children; empty pairs stay merged. */
	const unfoldAll = useCallback( () => {
		setExpandedSet( new Set( allPairIds ) );
	}, [ allPairIds ] );

	/**
	 * Find matching start/complete pair range in the visible entries for highlighting.
	 *
	 * A merged row spans itself alone. A complete whose start is folded away
	 * anchors on the merged row standing in for it.
	 *
	 * @param idx Index in visibleEntries.
	 * @return Range with {start, end} indices, or null.
	 */
	const findPairRange = useCallback(
		( idx: number ): { start: number; end: number } | null => {
			if ( ! visibleEntries?.length ) {
				return null;
			}
			const entry = visibleEntries[ idx ];
			const entryPairId = entry.pairId;

			if ( entryPairId === null || entryPairId === undefined ) {
				return null;
			}

			if ( entry.isMerged ) {
				// Merged rows are self-contained.
				return { start: idx, end: idx };
			}

			if ( null !== pairBaseName( entry.k ) ) {
				for ( let i = idx + 1; i < visibleEntries.length; i++ ) {
					if (
						visibleEntries[ i ].pairId === entryPairId &&
						null !== pairCompleteName( visibleEntries[ i ].k )
					) {
						return { start: idx, end: i };
					}
				}
			} else if ( null !== pairCompleteName( entry.k ) ) {
				for ( let i = idx - 1; i >= 0; i-- ) {
					if (
						visibleEntries[ i ].pairId === entryPairId &&
						( null !== pairBaseName( visibleEntries[ i ].k ) ||
							visibleEntries[ i ].isMerged )
					) {
						return { start: i, end: idx };
					}
				}
			}
			return null;
		},
		[ visibleEntries ]
	);

	/**
	 * Handle swatch click for pair highlighting. Clicking the highlighted
	 * range again clears it; the click never reaches the row's fold handler.
	 *
	 * @param entry The entry.
	 * @param idx   Index in visibleEntries.
	 * @param event Click event.
	 */
	const handleSwatchClick = useCallback(
		( entry: VisibleRow, idx: number, event: MouseEvent ) => {
			event.stopPropagation();
			// No guard: `findPairRange` already refuses a row with no pairId.
			const range = findPairRange( idx );
			if ( range ) {
				if (
					highlightRange?.start === range.start &&
					highlightRange?.end === range.end
				) {
					setHighlightRange( null );
				} else {
					setHighlightRange( range );
				}
			}
		},
		[ findPairRange, highlightRange ]
	);

	/**
	 * Handle row click for fold/unfold. Merged, `(start)` and `(complete)` rows
	 * toggle; everything else, including the outermost `process` pair, ignores
	 * the click. Cmd/Ctrl-click unfolds the whole subtree. A plain click on an
	 * open pair's `(complete)` row folds the pair and marks the folded row for
	 * `topOutOfView()` to recenter; a `(complete)` row can show for a folded
	 * pair whose spans nest improperly, and a click there unfolds it.
	 *
	 * @param entry Visible entry.
	 * @param idx   Index in visibleEntries.
	 * @param event Click event.
	 */
	const handleRowClick = useCallback(
		( entry: VisibleRow, idx: number, event: MouseEvent ) => {
			const foldable =
				entry.isMerged ||
				( hasPair( entry ) &&
					( isFoldablePairStart( entry.k ) ||
						isFoldablePairComplete( entry.k ) ) );
			if ( ! foldable ) {
				return;
			}
			const fullIdx = findStartIdx( entries, entry.pairId );
			if ( fullIdx < 0 ) {
				return;
			}
			const recursive = event.metaKey || event.ctrlKey;
			if (
				! recursive &&
				! entry.isMerged &&
				isFoldablePairComplete( entry.k ) &&
				expandedSet.has( entry.pairId )
			) {
				centerAfterShrinkRef.current = { pairId: entry.pairId };
			}
			toggleFold( entry.pairId, fullIdx, recursive );
		},
		[ entries, expandedSet, toggleFold ]
	);

	/**
	 * Open or close one message body. Closing marks its row for
	 * `topOutOfView()` to recenter once the shorter body renders; opening
	 * leaves the scroll alone. Stops the click there: the row beneath folds on
	 * click, and showing more must never move the fold.
	 *
	 * @param key   The body's fold key: its entry's position.
	 * @param row   The position the row holding the body stands at.
	 * @param open  Whether the body is open, as its link reads.
	 * @param event Click event.
	 */
	const toggleBody = useCallback(
		( key: number, row: number, open: boolean, event: MouseEvent ) => {
			event.stopPropagation();
			if ( open ) {
				centerAfterShrinkRef.current = { entryIdx: row };
			}
			setExpandedBodies( ( prev ) => {
				const next = new Set( prev );
				if ( next.has( key ) ) {
					next.delete( key );
				} else {
					next.add( key );
				}
				return next;
			} );
		},
		[]
	);

	/**
	 * Flash the row a shrink left, as a search match is flashed, so the eye
	 * finds it however little moved, and center it when its top is out of
	 * view. Runs after layout, so the check reads the height the shrink
	 * produced.
	 */
	useLayoutEffect( () => {
		const selector = centerAfterShrinkRef.current;
		centerAfterShrinkRef.current = null;
		const table = tableRef.current;
		const row = selector && table && findRow( table, selector );
		if ( ! row ) {
			return;
		}
		if ( topOutOfView( row ) ) {
			row.scrollIntoView( CENTERED );
		}
		highlightRow( row );
	}, [ expandedBodies, expandedSet ] );

	/**
	 * Get row style based on highlight state and entry type.
	 *
	 * Rows tint with the keyword's state color, alternating opacity for
	 * zebra striping; a highlighted pair range takes the blue tint instead.
	 * Foldable rows get a pointer cursor.
	 *
	 * @param entry Entry object.
	 * @param idx   Index in visibleEntries.
	 * @return Style object.
	 */
	const getRowStyle = useCallback(
		( entry: VisibleRow, idx: number ): CSSProperties => {
			const keyword = entry.k || '';
			const isFoldable =
				entry.isMerged ||
				isFoldablePairStart( keyword ) ||
				( hasPair( entry ) && isFoldablePairComplete( keyword ) );
			const isHighlighted =
				highlightRange &&
				idx >= highlightRange.start &&
				idx <= highlightRange.end;

			const eventColor = getStateColor( keyword );
			const baseOpacity = idx % 2 === 0 ? 0.15 : 0.08;

			const backgroundColor = isHighlighted
				? `color-mix(in srgb, var(--cyan, var(--np-primary)) ${
						idx % 2 === 0 ? 25 : 15
				  }%, transparent)`
				: hexToRgba( eventColor, baseOpacity );

			return {
				backgroundColor,
				cursor: isFoldable ? 'pointer' : undefined,
			};
		},
		[ highlightRange ]
	);

	/**
	 * The lines naming who opened a traced span.
	 *
	 * `l` is the origin frame the flame aggregates on; `caller` is the nearest
	 * frames beyond it, recorded only for the firings a rule's `trace_callers`
	 * budget covers. Both lead the value and render muted, because they say
	 * who asked rather than what the span did.
	 *
	 * @param entry Log entry object.
	 * @return Zero to two lines: the origin frame, then the callers.
	 */
	const traceLines = ( entry: VisibleRow ): string[] => {
		const lines: string[] = [];
		if ( 'string' === typeof entry.l && entry.l ) {
			lines.push( entry.l );
		}
		if ( 'string' === typeof entry.caller && entry.caller ) {
			lines.push( `called by ${ entry.caller }` );
		}
		return lines;
	};

	/**
	 * Format message content for display.
	 *
	 * Objects pretty-print with keys sorted. A row that already carries its own
	 * stats — merged, complete, or duration-bearing — or that carries a trace
	 * label shows nothing rather than a placeholder dash.
	 *
	 * @param entry Log entry object.
	 * @return Formatted message.
	 */
	const formatMessage = ( entry: VisibleRow ): string => {
		if ( entry.isPlaceholder ) {
			return '';
		}
		const body = bodies.get( entry.m );
		if ( body ) {
			return body;
		}
		// Merged/complete rows and duration-stat entries carry their own stats.
		const carriesStats =
			entry.isMerged ||
			null !== pairCompleteName( entry.k ) ||
			hasDuration( entry );
		return carriesStats || traceLines( entry ).length ? '' : '-';
	};

	/**
	 * Render the keyword cell content. Foldable rows lead with a disclosure
	 * triangle: right when merged, down when unfolded.
	 *
	 * @param entry Entry object.
	 * @return Keyword content.
	 */
	const renderKeyword = ( entry: VisibleRow ): ReactNode => {
		if ( entry.isPlaceholder ) {
			return '';
		}

		const keyword = entry.k || '';

		if ( ! entry.isMerged && ! isFoldablePairStart( keyword ) ) {
			return keyword || '-';
		}

		return (
			<>
				<span
					className="newspack-nodes-status is-info"
					style={ {
						marginRight: '4px',
					} }
				>
					{ entry.isMerged ? '▶' : '▼' }
				</span>
				{ keyword }
			</>
		);
	};

	/**
	 * Render the figures a row carries — an HTTP span's method, the duration,
	 * a query span's row count, the peak memory — or nothing when it carries
	 * none of them.
	 *
	 * @param entry Log entry; `http_method`, `duration_ms`, `rows` and `peak_mb` may be absent.
	 * @return Stats span, or null.
	 */
	const renderStats = ( entry: VisibleRow ): ReactElement | null => {
		const hasPeak = undefined !== entry.peak_mb && entry.peak_mb > 0;
		const { rows } = entry;
		const hasRows = 'number' === typeof rows;
		const method =
			'string' === typeof entry.http_method ? entry.http_method : '';
		if ( ! hasDuration( entry ) && ! hasPeak && ! hasRows && ! method ) {
			return null;
		}
		return (
			<span className="newspack-nodes-status">
				{ method && (
					<span
						className="newspack-nodes-status is-info"
						style={ { marginRight: '6px' } }
					>
						{ method }
					</span>
				) }
				{ hasDuration( entry ) &&
					`(${ entry.duration_ms.toFixed( 3 ) }ms)` }
				{ hasRows && (
					<span
						className="newspack-nodes-status is-muted"
						style={ { marginLeft: '6px' } }
					>
						{ sprintf(
							// translators: %d: rows a query selected, or a write touched.
							_n(
								'%d row',
								'%d rows',
								rows,
								'newspack-event-logger-nodes'
							),
							rows
						) }
					</span>
				) }
				{ hasPeak && (
					<span
						className="newspack-nodes-status is-warning"
						style={ { marginLeft: '6px' } }
					>
						[{ entry.peak_mb }MB]
					</span>
				) }
			</span>
		);
	};

	/**
	 * The figures on a line of their own under the body, with whatever else
	 * rides beside them and a transport span's error below, or nothing when
	 * there is nothing to put there. A figure on the body's last line reads as
	 * part of it.
	 *
	 * @param entry Log entry object.
	 * @param extra Anything else the line carries.
	 * @return The line, or null.
	 */
	const renderStatsLine = (
		entry: VisibleRow,
		extra: ReactNode = null
	): ReactElement | null => {
		const stats = renderStats( entry );
		const error =
			'string' === typeof entry.error && entry.error ? (
				<div className="log-entries-error newspack-nodes-status is-error">
					{ markSearchTerm( entry.error ) }
				</div>
			) : null;
		return stats || extra || error ? (
			<div className="log-entries-stats">
				{ stats }
				{ extra }
				{ error }
			</div>
		) : null;
	};

	/**
	 * Render the trace labels above a span's value.
	 *
	 * @param entry Log entry object.
	 * @return One block per label line.
	 */
	const renderTraceLines = ( entry: VisibleRow ): ReactNode =>
		traceLines( entry ).map( ( line ) => (
			<div
				className="log-entries-trace newspack-nodes-status is-muted"
				key={ line }
			>
				{ line }
			</div>
		) );

	/**
	 * Render the message cell of a merged row.
	 *
	 * The start message and the complete message run together on one line,
	 * unless the complete message spans several or the pair is a command span,
	 * which reads as a REPL does: the command line, then its result below. The
	 * stats and a badge counting the entries the fold hides follow on the next
	 * line, and break to it only when the row has content to break away from —
	 * an empty pair would otherwise open with a blank line.
	 *
	 * @param entry Merged entry.
	 * @return Message content.
	 */
	const renderMergedMessage = ( entry: MergedRow ): ReactElement => {
		const startMsg = formatMessage( entry );
		const completeMsg = bodies.get( entry.completeMessage ) ?? '';
		const childBadge = entry.childCount > 0 && (
			<span
				className="newspack-nodes-status is-muted"
				style={ {
					marginLeft: '6px',
				} }
			>
				{ sprintf(
					// translators: %d: number of nested log entries hidden inside this collapsed pair.
					_n(
						'[%d entry]',
						'[%d entries]',
						entry.childCount,
						'newspack-event-logger-nodes'
					),
					entry.childCount
				) }
			</span>
		);
		return (
			<>
				{ renderTraceLines( entry ) }
				{ renderFoldedBody( entry, startMsg ) }
				{ startMsg &&
					completeMsg &&
					( completeMsg.includes( '\n' ) || isCommandSpan( entry.k )
						? '\n'
						: ' ' ) }
				{ completeMsg &&
					renderFoldedBody( entry, completeMsg, entry.completeIdx ) }
				{ renderTruncatedMark( entry ) }
				{ renderStatsLine( entry, childBadge ) }
			</>
		);
	};

	/**
	 * Wrap every case-insensitive occurrence of the live search term in a
	 * `<mark>`, so the reason a row matched is visible in a long body rather
	 * than left for the eye to find.
	 *
	 * @param text The body text to mark up.
	 * @return The text, with matches marked.
	 */
	const markSearchTerm = ( text: string ): ReactNode => {
		const needle = searchQuery.trim();
		if (
			'' === needle ||
			! text.toLowerCase().includes( needle.toLowerCase() )
		) {
			return text;
		}
		const out: ReactNode[] = [];
		const hay = text.toLowerCase();
		const lower = needle.toLowerCase();
		let at = 0;
		for (
			let hit = hay.indexOf( lower );
			-1 !== hit;
			hit = hay.indexOf( lower, at )
		) {
			out.push( text.slice( at, hit ) );
			out.push(
				<mark key={ `${ hit }-${ out.length }` }>
					{ text.slice( hit, hit + needle.length ) }
				</mark>
			);
			at = hit + needle.length;
		}
		out.push( text.slice( at ) );
		return out;
	};

	/**
	 * A message body past `BODY_FOLD_LINES` folds, with a link to see the rest;
	 * a keyword in `NEVER_FOLDED` or a body opening as a statement is exempt. The trace labels and the stats
	 * stay outside the fold, so folding never hides a number.
	 *
	 * @param entry Visible row.
	 * @param msg   The formatted message body.
	 * @param key   What the fold is remembered under: the entry's position in
	 *              `entries`, which every row has, a rebuilt fold row
	 *              included. A merged row's complete side folds under the
	 *              complete's own position.
	 * @return The body, folded or whole.
	 */
	const renderFoldedBody = (
		entry: ShownRow | MergedRow,
		msg: string,
		key: number = entry.originalIdx
	): ReactNode => {
		if ( 'string' !== typeof msg ) {
			return msg;
		}
		const lines = msg.split( '\n' );
		if (
			NEVER_FOLDED.has( entry.k ) ||
			STATEMENT_LEAD.test( msg ) ||
			lines.length <= BODY_FOLD_LINES
		) {
			return markSearchTerm( msg );
		}
		const open = expandedBodies.has( key );
		return (
			<>
				{ markSearchTerm(
					open ? msg : lines.slice( 0, BODY_FOLD_LINES ).join( '\n' )
				) }
				<div className="log-entries-fold">
					<button
						type="button"
						className="button-link"
						onClick={ ( event ) =>
							toggleBody( key, entry.originalIdx, open, event )
						}
					>
						{ open
							? __( 'Show less', 'newspack-event-logger-nodes' )
							: __( 'Show more', 'newspack-event-logger-nodes' ) }
					</button>
				</div>
			</>
		);
	};

	/**
	 * Mark an entry whose value `Log_Manager` trims to fit the firehose line.
	 * The mark takes its own line, in the muted ink the trace labels wear, so
	 * the value above it is never mistaken for the whole of it.
	 *
	 * @param entry Log entry object.
	 * @return The mark, or null.
	 */
	const renderTruncatedMark = ( entry: VisibleRow ): ReactNode =>
		entry.truncated ? (
			<div className="log-entries-truncated newspack-nodes-status is-muted">
				{ '[truncated]' }
			</div>
		) : null;

	/**
	 * The fatal that ended the request, on the row that ends it: the message,
	 * folding under the row's own position as its empty body never does, then
	 * where it was raised, muted as the trace labels are.
	 *
	 * @param entry Log entry object.
	 * @return The fatal, or null.
	 */
	const renderFatal = ( entry: ShownRow | MergedRow ): ReactNode => {
		const ended = fatalOf( entry );
		return ended ? (
			<div className="log-entries-fatal">
				<div className="newspack-nodes-status is-error">
					{ renderFoldedBody( entry, ended.message ) }
				</div>
				<div className="newspack-nodes-status is-muted">
					{ markSearchTerm( ended.where ) }
				</div>
			</div>
		) : null;
	};

	/**
	 * Render the message cell of a non-merged row: the trace labels, the
	 * message body, a fatal the request ended on, the truncation mark, then
	 * the stats inline after them.
	 *
	 * @param entry Entry object.
	 * @return Message content.
	 */
	const renderEntryMessage = ( entry: VisibleRow ): ReactNode => {
		if ( entry.isPlaceholder ) {
			return '';
		}
		const msg = formatMessage( entry );
		return (
			<>
				{ renderTraceLines( entry ) }
				{ renderFoldedBody( entry, msg ) }
				{ renderFatal( entry ) }
				{ renderTruncatedMark( entry ) }
				{ renderStatsLine( entry ) }
			</>
		);
	};

	if ( ! entries || entries.length === 0 ) {
		return null;
	}

	return (
		<div className="event-logger-log-entries">
			<div className="newspack-nodes-section-heading event-logger-heading-row">
				<h3>
					{ sprintf(
						// translators: %d: number of log entries in the request.
						__( 'Log Entries (%d)', 'newspack-event-logger-nodes' ),
						realCount ?? entries.length
					) }
				</h3>
				<div className="log-entries-actions">
					<button
						type="button"
						className="button-link"
						onClick={ foldAll }
					>
						&minus;{ ' ' }
						{ __( 'Fold All', 'newspack-event-logger-nodes' ) }
					</button>
					<button
						type="button"
						className="button-link"
						onClick={ unfoldAll }
					>
						+ { __( 'Unfold All', 'newspack-event-logger-nodes' ) }
					</button>
				</div>
			</div>
			<div className="log-entries-search">
				<div ref={ searchContainerRef } style={ { flex: 1 } }>
					<SearchControl
						label={ __(
							'Search entries',
							'newspack-event-logger-nodes'
						) }
						placeholder={ __(
							'Search entries…',
							'newspack-event-logger-nodes'
						) }
						value={ searchQuery }
						onChange={ ( term ) =>
							term ? setSearchQuery( term ) : clearSearch()
						}
						onKeyDown={ ( e ) => {
							if (
								e.key === 'Enter' &&
								matchedIndices.length > 0
							) {
								e.preventDefault();
								// Blur so n/p keybindings work immediately.
								( e.target as HTMLInputElement ).blur();
								if ( e.shiftKey ) {
									gotoPrev();
								} else {
									gotoNext();
								}
							}
						} }
					/>
				</div>
				{ searchQuery && (
					<div className="log-entries-search__controls">
						<span className="log-entries-search__count newspack-nodes-status">
							{ matchedIndices.length === 0 &&
								__(
									'No matches',
									'newspack-event-logger-nodes'
								) }
							{ matchedIndices.length > 0 &&
								currentMatchIndex >= 0 &&
								`${ currentMatchIndex + 1 }/${
									matchedIndices.length
								}` }
							{ matchedIndices.length > 0 &&
								currentMatchIndex < 0 &&
								sprintf(
									// translators: %d: number of entries matching the search query.
									_n(
										'%d match',
										'%d matches',
										matchedIndices.length,
										'newspack-event-logger-nodes'
									),
									matchedIndices.length
								) }
						</span>
						<button
							type="button"
							className="button button-small log-entries-search__nav"
							onClick={ gotoPrev }
							disabled={ matchedIndices.length === 0 }
							title={ __(
								'Previous match (p)',
								'newspack-event-logger-nodes'
							) }
						>
							&#9650;
						</button>
						<button
							type="button"
							className="button button-small log-entries-search__nav"
							onClick={ gotoNext }
							disabled={ matchedIndices.length === 0 }
							title={ __(
								'Next match (n)',
								'newspack-event-logger-nodes'
							) }
						>
							&#9660;
						</button>
					</div>
				) }
			</div>
			<div>
				<table
					ref={ tableRef }
					className="newspack-nodes-table newspack-nodes-table--undivided"
				>
					<thead>
						<tr>
							<th style={ { width: '6px', padding: 0 } }></th>
							<th style={ { width: '45px' } }>#</th>
							<th style={ { width: '120px' } }>
								{ __( 'Time', 'newspack-event-logger-nodes' ) }
							</th>
							<th style={ { whiteSpace: 'nowrap' } }>
								{ __(
									'Keyword',
									'newspack-event-logger-nodes'
								) }
							</th>
							<th>
								{ __(
									'Message',
									'newspack-event-logger-nodes'
								) }
							</th>
						</tr>
					</thead>
					<tbody>
						{ visibleEntries.map( ( entry, idx ) => {
							const keyword = entry.k || '';
							const eventColor = getStateColor( keyword );
							// Gap and fold rows carry no i; idx is unique.
							return (
								<tr
									key={ idx }
									data-ask={
										undefined !== entry.i
											? `entry:${ entry.i }`
											: undefined
									}
									data-pair-id={
										hasPair( entry )
											? entry.pairId
											: undefined
									}
									data-entry-idx={
										entry.originalIdx !== undefined
											? entry.originalIdx
											: undefined
									}
									onMouseDown={ cancelModifiedPress }
									onClick={ ( e ) =>
										handleRowClick( entry, idx, e )
									}
									style={ getRowStyle( entry, idx ) }
								>
									<td
										onClick={ ( e ) =>
											handleSwatchClick( entry, idx, e )
										}
										style={ {
											width: '6px',
											padding: '4px 2px',
											background: hexToRgba(
												eventColor,
												0.45
											),
											cursor: hasPair( entry )
												? 'pointer'
												: undefined,
										} }
										title={
											hasPair( entry )
												? __(
														'Click to highlight pair',
														'newspack-event-logger-nodes'
												  )
												: undefined
										}
									/>
									<td>{ entry.n }</td>
									<td
										className="newspack-nodes-table__terminal-data"
										style={ {
											whiteSpace: 'nowrap',
										} }
									>
										{ entry.isMerged
											? renderMergedTime( entry )
											: entry.displayTime }
									</td>
									<td
										className="newspack-nodes-table__terminal-data"
										style={ {
											whiteSpace: 'nowrap',
											paddingLeft: `${
												8 + entry.indent * 16
											}px`,
										} }
									>
										{ renderKeyword( entry ) }
									</td>
									<td
										className="newspack-nodes-table__terminal-data"
										style={ {
											whiteSpace: 'pre-wrap',
											wordBreak: 'break-all',
											paddingLeft: `${
												8 + entry.indent * 16
											}px`,
										} }
									>
										{ entry.isMerged
											? renderMergedMessage( entry )
											: renderEntryMessage( entry ) }
									</td>
								</tr>
							);
						} ) }
					</tbody>
				</table>
			</div>
		</div>
	);
}
