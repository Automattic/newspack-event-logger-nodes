/**
 * Log-entry view model for the request-detail table.
 *
 * A request arrives from `Request_Builder_Node` as a flat list of log
 * entries — `n` line number, `k` keyword, `m` message, `l` a span's argument,
 * `ts` Unix timestamp, with `duration_ms` and `peak_mb` on the ones that carry
 * them. This module turns that list into the nested, foldable, time-ruled rows
 * that `LogEntriesTable` renders, in three passes:
 *
 * 1. `spliceFoldedSpans()` numbers every stored entry `i`, its place in the
 *    record and the identity every row is found by, then puts a folded
 *    record's merged tree back where its entries were, as ordinary
 *    `(start)`/`(complete)` rows, so everything below reads one list whether
 *    the record was folded or not. An unfolded record still passes through it.
 * 2. `computeIndentedEntries()` derives an indent level and a `pairId` for
 *    every entry from its `(start)`/`(complete)` keyword, and spans time
 *    gaps with placeholder rows.
 * 3. `computeVisibleEntries()` applies the fold state, replacing each
 *    collapsed pair with a single merged row, then rewrites the placeholder
 *    runs and the `displayTime` column for the rows that survive.
 *
 * The split is what keeps folding cheap: the first two are memoized on the
 * request, the last on the fold set, which changes with every click.
 *
 * `displayTime` is a time ruler, not a per-row clock. A row shows a full
 * timestamp at a 100ms mark and bullets for the 10ms ticks between marks,
 * so scanning the column reads elapsed time down the request.
 *
 * The gap rows that carry that ruler across an interval are only drawn where
 * the interval IS elapsed time. A sequence-break marker stands in for entries
 * that were removed, so the intervals either side of one are missing detail,
 * and a folded record has no measurable interval at all: everything past its
 * marker was selected out of the middle rather than kept consecutive.
 */

import {
	formatDuration,
	spanBaseName,
} from '@newspack-nodes/shared/utils/formatUtils';
import { formatGroupedCount } from '@newspack-nodes/shared/utils/formatters';
import type { FlameNode } from '../FlameGraph';

/**
 * A log entry: one `Request_Builder_Node` stored, which always carries `n`,
 * `ts`, `k` and `m`, or one the splice put back from the merged tree.
 */
export interface LogEntry {
	/** The line number; '' where a spliced row has no place of its own. */
	n: number | string;
	/** The keyword. */
	k: string;
	/** The message. */
	m: unknown;
	/** Unix seconds; 0 where a spliced row has no place in the sequence. */
	ts: number;
	/** A span's stable label. */
	l?: string;
	caller?: string;
	/** `Log_Manager` trimmed the entry to fit. */
	truncated?: boolean;
	duration_ms?: number | null;
	peak_mb?: number;
	rows?: number;
	error?: string;
	http_method?: string;
	file?: string;
	line?: number;
	owner?: string;
	silenced?: boolean;
	/** The stored entry's place in the record; a spliced row has none. */
	i?: number;
	/** A row the splice put back from the merged tree. */
	fromFold?: boolean;
	/** Where a spliced `(complete)` ended, though it has no place. */
	endTs?: number;
}

/** A row `computeIndentedEntries()` places: an entry, or a gap placeholder. */
interface PlacedEntry extends LogEntry {
	indent: number;
	/** The pair it opens, closes or sits in; null outside every pair. */
	pairId: number | null;
	isPlaceholder?: false;
}

/** A gap row: the ruler's dots or timestamp, standing for no entry. */
interface GapRow extends LogEntry {
	n: '';
	k: '';
	indent: number;
	/** The pair the gap sits in; null outside every pair. */
	pairId: number | null;
	isPlaceholder: true;
}

/** A row `computeIndentedEntries()` places: an entry, or a gap row. */
export type IndentedRow = PlacedEntry | GapRow;

/** An entry `computeVisibleEntries()` shows as it is. */
export type ShownRow = PlacedEntry & {
	isMerged?: false;
	/** The ruler's text for this row. */
	displayTime?: string;
	/** Its place in the indented rows. */
	originalIdx: number;
};

/** A gap row `computeVisibleEntries()` lays out afresh. */
type RulerRow = GapRow & {
	isMerged?: false;
	/** The dots or the timestamp. */
	displayTime: string;
	originalIdx?: undefined;
};

/** The row `computeVisibleEntries()` shows for a folded pair. */
export type MergedRow = PlacedEntry & {
	isMerged: true;
	/** The folded pair. */
	pairId: number;
	/** The `(complete)`'s peak, or 0 where it carried none. */
	peak_mb: number;
	/** The ruler's text for this row. */
	displayTime?: string;
	/** Its `(start)`'s place in the indented rows. */
	originalIdx: number;
	/** The pair's start; its `ts` is its end. */
	startTs: number;
	endTs: number;
	/** The folded `(complete)`'s message. */
	completeMessage: unknown;
	/** The folded `(complete)`'s place, where the pair has one. */
	completeIdx?: number;
	/** The rows it folds away. */
	childCount: number;
};

/**
 * A row `computeVisibleEntries()` shows: an entry, a gap row of the
 * recomputed ruler, or the merged row standing in for a folded pair.
 */
export type VisibleRow = ShownRow | RulerRow | MergedRow;

/** A span the pair walk holds open: its base name and its tree node name. */
interface OpenFrame {
	base: string;
	name: string;
}

/**
 * Matches a `<name> (start)` keyword, capturing the pair's name.
 */
const START_REGEX = /^(.+?) \(start\)$/;

/**
 * Matches a `<name> (complete)` keyword, capturing the pair's name. Every pair
 * but the request's own closes this way.
 */
const COMPLETE_REGEX = /^(.+?) \(complete\)$/;

/**
 * The record's own close, whatever ended it. Every other pair closes as
 * `(complete)`; the REQUEST closes as a terminal carrying the disposition —
 * `aborted` from `Gyrobase::Log::abort_process()`, any suffix at all from
 * `Log_Manager::complete()`. Matching only `(complete)` leaves the terminal
 * closing nothing, so it draws one level deeper than the `(start)` it ends.
 */
const TERMINAL_REGEX = /^(.+?) \(.+\)$/;

/**
 * A 24-hour clock for the time column. The 12-hour form adds a meridiem the
 * column has no room for and varies the width of every full timestamp.
 */
const TIME_FORMAT_OPTIONS = { hour12: false };

/**
 * The base name of the outermost pair — the request itself, which never folds.
 *
 * `Log_Manager::REQUEST_LABEL` owns this word, since that class opens the frame
 * and closes it. This is the one duplicate a separate deploy unit needs.
 */
const OUTERMOST_PAIR = 'process';

/**
 * The keyword the pressure fold leaves where it merged the record's middle
 * away.
 *
 * `Request_Builder_Node::SEQUENCE_BREAK_KEYS` owns the vocabulary, since that
 * class mints the marker. This is the one deliberate duplicate, because the
 * dashboard is a separate deploy unit.
 */
const FOLD_MARKER = 'entries (aggregated)';

/**
 * Keywords that announce a break in the record: entries were dropped, or merged
 * away by the pressure fold. What went missing came from the MIDDLE, so a span
 * the record closes later spans the break and keeps its surviving children —
 * the request itself, and any job or engine pass the fold cut the inside out
 * of. Every other span still open was severed, and closes at the marker —
 * a producer drains its stack as `(orphaned)` completes before any terminal,
 * so a span with none left was cut by the fold rather than by the ending.
 */
const SEQUENCE_BREAK_KEYWORDS = new Set( [ 'entries (lost)', FOLD_MARKER ] );

/**
 * The base name of the pair a `<name> (start)` keyword opens, or null when the
 * keyword does not open one.
 *
 * @param keyword Entry keyword.
 * @return Base name, or null.
 */
export const pairBaseName = ( keyword: string ): string | null =>
	( keyword || '' ).match( START_REGEX )?.[ 1 ] ?? null;

/**
 * The base name of the pair a `<name> (complete)` keyword closes, or null when
 * the keyword does not close one.
 *
 * @param keyword Entry keyword.
 * @return Base name, or null.
 */
export const pairCompleteName = ( keyword: string ): string | null =>
	( keyword || '' ).match( COMPLETE_REGEX )?.[ 1 ] ?? null;

/**
 * Whether a keyword opens a pair the reader may fold.
 *
 * THE rule, in one place: `isFoldableBase()`. The disclosure triangle, the
 * pointer cursor, the click handler and "Unfold All" all reach it through here
 * or `isFoldablePairComplete()`, because a second spelling disagrees with it on
 * real input: a `startsWith( 'process ' )` test drops `process queue (start)`
 * from "Unfold All" while the same row still folds on click.
 *
 * @param keyword Entry keyword.
 * @return True when the pair is foldable.
 */
export const isFoldablePairStart = ( keyword: string ): boolean =>
	isFoldableBase( pairBaseName( keyword ) );

/**
 * Whether a keyword closes a pair the reader may fold — the same rule as
 * `isFoldablePairStart()`, read off the `(complete)` side.
 *
 * @param keyword Entry keyword.
 * @return True when the pair is foldable.
 */
export const isFoldablePairComplete = ( keyword: string ): boolean =>
	isFoldableBase( pairCompleteName( keyword ) );

/**
 * Whether a pair of this base name may fold: any but the outermost.
 *
 * @param base A pair's base name, or null.
 * @return True when a pair of that name folds.
 */
const isFoldableBase = ( base: string | null ): boolean =>
	null !== base && base !== OUTERMOST_PAIR;

/**
 * The request's own closes, `Request_Builder_Node::TERMINAL_KEYWORDS`: the
 * entries a fatal is read off, which `Request_Builder_Node::carry_fatal()`
 * lifts onto the record as `fatal_*`. The one deliberate duplicate, because
 * the dashboard is a separate deploy unit.
 */
const TERMINAL_KEYWORDS = new Set( [
	`${ OUTERMOST_PAIR } (complete)`,
	`${ OUTERMOST_PAIR } (aborted)`,
] );

/**
 * Whether a keyword is the request's own terminal, complete or aborted.
 *
 * @param keyword Entry keyword.
 * @return True for either of the request's terminals.
 */
export const isRequestTerminal = ( keyword: string ): boolean =>
	TERMINAL_KEYWORDS.has( keyword );

/**
 * Whether an entry belongs to a `(start)`/`(complete)` pair.
 *
 * @param entry Log entry.
 * @return True when the entry carries a pairId.
 */
export const hasPair = < Row extends IndentedRow >(
	entry: Row | undefined
): entry is Row & { pairId: number } =>
	null !== entry?.pairId && undefined !== entry?.pairId;

/**
 * Step over the ruler's gap rows in either direction, which is what makes a
 * pair spanning a gap read as the empty pair it is.
 *
 * @param entries Indented entries.
 * @param idx     Index to step from.
 * @param step    +1 forwards, -1 backwards.
 * @return Index of the nearest logged entry, or -1 past the ends.
 */
const skipPlaceholders = (
	entries: IndentedRow[],
	idx: number,
	step: number
): number => {
	for ( let j = idx + step; j >= 0 && j < entries.length; j += step ) {
		if ( ! entries[ j ].isPlaceholder ) {
			return j;
		}
	}
	return -1;
};

/**
 * Whether the entry at `idx` opens a pair its own `(complete)` closes with
 * nothing logged in between. Such a pair renders as one merged row however the
 * fold state reads, so unfolding it reveals nothing.
 *
 * The ruler's dot and timestamp rows sit between the halves of any pair that
 * spans a gap, and they are filler rather than children — counting them would
 * let a childless pair unfold to nothing but its own elapsed time.
 *
 * @param entries Indented entries.
 * @param idx     Index of the candidate `(start)`.
 * @return True when the pair is empty.
 */
export const isEmptyPairStart = (
	entries: IndentedRow[],
	idx: number
): boolean => {
	const entry = entries[ idx ];
	const next = entries[ skipPlaceholders( entries, idx, 1 ) ];
	return (
		!! next &&
		hasPair( entry ) &&
		null !== pairBaseName( entry.k ) &&
		next.pairId === entry.pairId &&
		null !== pairCompleteName( next.k )
	);
};

/**
 * Whether the entry at `idx` closes such a pair — the half that owns no row of
 * its own, since the merged row stands in for both.
 *
 * @param entries Indented entries.
 * @param idx     Index of the candidate `(complete)`.
 * @return True when the pair is empty.
 */
export const isEmptyPairComplete = (
	entries: IndentedRow[],
	idx: number
): boolean => isEmptyPairStart( entries, skipPlaceholders( entries, idx, -1 ) );

/**
 * Format a count of 10ms dots with a space every 3 for readability.
 *
 * @param count Number of dots.
 * @return Formatted dot string (e.g. "••• ••• •••").
 */
export const formatDots = ( count: number ): string => {
	if ( count <= 0 ) {
		return '';
	}
	const groups: string[] = [];
	for ( let remaining = count; remaining > 0; remaining -= 3 ) {
		groups.push( '•'.repeat( Math.min( 3, remaining ) ) );
	}
	return groups.join( ' ' );
};

/**
 * Format a full timestamp string from a Unix ts.
 *
 * @param ts Unix timestamp.
 * @return Formatted time `HH:MM:SS.cc` at 10ms precision, or empty without a
 *         ts.
 */
export const formatFullTimestamp = ( ts: number ): string => {
	if ( ! ts ) {
		return '';
	}
	const hundredth = Math.round( ts * 100 );
	const centis = hundredth % 100;
	const date = new Date( hundredth * 10 );
	return (
		date.toLocaleTimeString( 'en-US', TIME_FORMAT_OPTIONS ) +
		'.' +
		String( centis ).padStart( 2, '0' )
	);
};

/**
 * Rule one row of the time column: a full timestamp at a 100ms mark, a dot per
 * 10ms tick since the row above, nothing inside the same tick.
 *
 * @param ts            Current timestamp.
 * @param lastHundredth Last displayed hundredth (10ms interval), -1 before any
 *                      row has been ruled.
 * @return `displayTime` for this row, and `newHundredth` for the next call to
 *         measure against.
 */
const formatTimeDisplay = (
	ts: number,
	lastHundredth: number
): { displayTime: string; newHundredth: number } => {
	if ( ! ts ) {
		return {
			displayTime: '',
			newHundredth: lastHundredth,
		};
	}

	const currentHundredth = Math.round( ts * 100 );

	// Within the same tick, or behind the ruler: shows nothing, moves nothing.
	if ( currentHundredth <= lastHundredth ) {
		return {
			displayTime: '',
			newHundredth: lastHundredth,
		};
	}

	const dots = currentHundredth - lastHundredth;

	// The first row, an exact 100ms mark, or a jump that skipped one.
	if ( lastHundredth < 0 || currentHundredth % 10 === 0 || dots > 9 ) {
		return {
			displayTime: formatFullTimestamp( ts ),
			newHundredth: currentHundredth,
		};
	}

	// Ticks inside the same tenth of a second draw as grouped dots.
	return {
		displayTime: formatDots( dots ),
		newHundredth: currentHundredth,
	};
};

/**
 * Indented rows plus the pre-placeholder entry count.
 *
 * `entries` carries the gap placeholders this pass inserts, so its length is
 * not the number of logged entries; `realCount` is, and the request-detail
 * header reports it.
 */
export interface IndentedEntries {
	/**
	 * Rows with `indent`, `pairId`, the stored rows' `i`, and the inserted
	 * `isPlaceholder` gap rows.
	 */
	entries: IndentedRow[];
	/** Count of real (non-placeholder) entries. */
	realCount: number;
}

/**
 * Walk `(start)`/`(complete)` rows, LIFO, reporting every `(complete)` as it
 * matches. THE pair walk: three readers want one, differing only in what they
 * accumulate and whether the rows the splice injected count.
 *
 * Frames carry both names the tree uses: it MATCHES a `(complete)` on the base
 * but PATHS the span by `base: label`, so a reader keying paths needs `name`
 * and a reader counting spans needs `base`.
 *
 * `onClose( base, at, opened )` sees the base name, the stack index its
 * `(start)` sat at (-1 when it was never opened), and the stack before
 * unwinding, whose first `at` frames are the span's ancestors.
 *
 * `outlive` picks WHICH unwind, and the two readers genuinely differ. The
 * merged tree pops every frame above the match — `Flame_Fold::close()` is
 * "pop everything above it" — so its paths and depths only line up with a
 * truncating walk. `computeIndentedEntries` closes the match alone, leaving a
 * child that outlived its parent open, so the budget feeding its stack has to
 * count the same way. Sharing one unwind mis-nests whichever reader loses.
 *
 * @param entries Rows, spliced or not.
 * @param opts    Bounds, filter and unwind.
 * @param onClose Called per matched or orphaned `(complete)`.
 * @return Frames still open, innermost last.
 */
const walkPairs = (
	entries: LogEntry[],
	{
		from = 0,
		to = entries.length,
		folded = true,
		outlive = false,
	}: {
		/** Index to start at. */
		from?: number;
		/** Exclusive index to stop at. */
		to?: number;
		/** Whether rows the splice injected count. */
		folded?: boolean;
		/** Whether a child outliving its parent stays. */
		outlive?: boolean;
	},
	onClose?: ( base: string, at: number, opened: OpenFrame[] ) => void
): OpenFrame[] => {
	const opened: OpenFrame[] = [];
	for ( let i = from; i < to; i++ ) {
		const entry = entries[ i ];
		if ( ! folded && entry.fromFold ) {
			continue;
		}
		const keyword = entry.k || '';
		const starts = keyword.match( START_REGEX );
		if ( starts ) {
			const base = starts[ 1 ];
			opened.push( {
				base,
				name: entry.l ? `${ base }: ${ entry.l }` : base,
			} );
			continue;
		}
		const completes = keyword.match( COMPLETE_REGEX );
		if ( ! completes ) {
			continue;
		}
		let at = -1;
		for ( let j = opened.length - 1; j >= 0; j-- ) {
			if ( opened[ j ].base === completes[ 1 ] ) {
				at = j;
				break;
			}
		}
		onClose?.( completes[ 1 ], at, opened );
		if ( at >= 0 ) {
			opened.splice( at, outlive ? 1 : opened.length - at );
		}
	}
	return opened;
};

/**
 * How many spans of each base name the KEPT rows close after `from` without
 * having opened them there — the spans a break falls INSIDE rather than severs.
 *
 * Counted, not collected: with two frames of one name open and a single
 * `(complete)` to come, exactly one of them straddles the break.
 *
 * Rows the splice put back are skipped. They are the merged MIDDLE of these
 * very spans, and a synthetic `(start)` repeating an open span's name would
 * otherwise swallow the real `(complete)` that proves the span straddles.
 *
 * @param entries Rows, spliced or not.
 * @param from    Index to start at (the marker).
 * @return Base name to the number of `(complete)` rows still to come.
 */
const spansClosedAfter = (
	entries: LogEntry[],
	from: number
): Map< string, number > => {
	const closed = new Map< string, number >();
	walkPairs(
		entries,
		{ from, folded: false, outlive: true },
		( name, at ) => {
			if ( at < 0 ) {
				// Keyed by BASE, so a decorated frame finds its bare close.
				const base = spanBaseName( name );
				closed.set( base, ( closed.get( base ) || 0 ) + 1 );
			}
		}
	);
	return closed;
};

/**
 * Drop the frames above a closing parent that the record never closes.
 *
 * A child CAN outlive its parent — improper nesting is legal and the later
 * `(complete)` proves it — so a frame with a close still to come stays. One
 * with none was severed: the fold ate its close, or the producer's drain did
 * not reach it. Left in place it adopts every row after the parent, putting an
 * aborted render's whole tail under spans that have ended.
 *
 * Same budget as `pruneSeveredSpans`, at a close rather than at a break.
 *
 * @param pairStack  Open frames, innermost last. Mutated.
 * @param matchedIdx Index of the frame being closed; below it is safe.
 * @param entries    Rows, spliced or not.
 * @param from       Index of the closing row.
 */
const pruneUnclosedAbove = (
	pairStack: Array< { name: string } >,
	matchedIdx: number,
	entries: LogEntry[],
	from: number
) => {
	if ( pairStack.length - 1 <= matchedIdx ) {
		return;
	}
	const budget = spansClosedAfter( entries, from );
	for ( let i = pairStack.length - 1; i > matchedIdx; i-- ) {
		const name = spanBaseName( pairStack[ i ].name );
		const owed = budget.get( name ) || 0;
		if ( owed < 1 ) {
			pairStack.splice( i, 1 );
			continue;
		}
		budget.set( name, owed - 1 );
	}
};

/**
 * Drop the spans a break severed, before they adopt the rows that follow.
 *
 * A span survives where the record still closes it after the break — counted
 * per name, so two open frames against one later `(complete)` sever the outer.
 *
 * Only the request's own frame is exempt: `process (aborted)` is a terminal
 * that matches no `(complete)`, so nothing here can close it. Every OTHER span
 * gets one, because a producer drains its open stack as `(orphaned)` completes
 * before writing a terminal — `Log_Manager::finish()` and `Gyrobase::Log`'s
 * `_unwind_to()` both do. A span still open at the end of a well-formed record
 * means the fold ate its close, and it cannot keep the tail.
 *
 * @param pairStack Open frames, innermost last. Mutated.
 * @param entries   Rows, spliced or not.
 * @param from      Index of the break keyword.
 */
const pruneSeveredSpans = (
	pairStack: Array< { name: string } >,
	entries: LogEntry[],
	from: number
) => {
	const budget = spansClosedAfter( entries, from );
	for ( let i = pairStack.length - 1; i >= 0; i-- ) {
		// The request IS the record; its terminal closes it whatever it says.
		if ( 0 === i && OUTERMOST_PAIR === pairStack[ i ].name ) {
			continue;
		}
		const name = spanBaseName( pairStack[ i ].name );
		const owed = budget.get( name ) || 0;
		if ( owed < 1 ) {
			pairStack.splice( i, 1 );
			continue;
		}
		budget.set( name, owed - 1 );
	}
};

/**
 * Derive an indent level and a pairId for every entry from its
 * `(start)`/`(complete)` keyword, matching LIFO so an improperly nested span
 * still pairs.
 *
 * Inserts placeholder rows to span time gaps — but never across a
 * sequence-break marker, and never at all in a folded record, where the
 * interval is missing detail rather than elapsed time. The `displayTime`
 * column belongs to `computeVisibleEntries()`, which recomputes the whole
 * ruler per fold state.
 *
 * A break also severs the spans the record never closes, so a span the fold
 * cut short cannot adopt the rows after it.
 *
 * @param entries Log entries array.
 * @return Indented rows and the real-entry count.
 */
export const computeIndentedEntries = (
	entries: LogEntry[] | null | undefined
): IndentedEntries => {
	if ( ! entries?.length ) {
		return { entries: [], realCount: 0 };
	}
	// Everything past a fold marker was selected out of the middle.
	const folded = entries.some( ( e ) => FOLD_MARKER === ( e.k || '' ) );
	// Index of a break whose prune is waiting for the folded rows to pass.
	let pendingPrune: number | null = null;
	let prevWasBreak = false;
	let lastHundredth = -1;
	const result: IndentedRow[] = [];
	let realCount = 0;
	// Stack of { name, pairId } for LIFO start/complete matching.
	const pairStack: Array< { name: string; pairId: number } > = [];
	let pairCounter = 0;

	entries.forEach( ( entry, idx ) => {
		const keyword = entry.k || '';
		const ts = entry.ts || 0;

		// Extract base name from keyword.
		const startMatch = keyword.match( START_REGEX );
		// The outermost pair also closes on its terminal, whatever it says.
		const terminalMatch = startMatch
			? null
			: keyword.match( TERMINAL_REGEX );
		const completeMatch =
			keyword.match( COMPLETE_REGEX ) ||
			( terminalMatch && OUTERMOST_PAIR === terminalMatch[ 1 ]
				? terminalMatch
				: null );

		// For complete entries, find matching start using LIFO name matching.
		let matchedIdx = -1;
		if ( completeMatch ) {
			const baseName = completeMatch[ 1 ];
			// @longform Matched on the BASE. A span carries its argument in
			// `l`, and the flame fuses the two into one node name, so the
			// spliced `include: /Macros/Global.html (start)` and the record's
			// own `include (complete)` name one span in two spellings —
			// `foldedSpanEntries()` already defers to that complete rather
			// than emitting its own, which only works if they can pair.
			const wanted = spanBaseName( baseName );
			for ( let i = pairStack.length - 1; i >= 0; i-- ) {
				if ( spanBaseName( pairStack[ i ].name ) === wanted ) {
					matchedIdx = i;
					break;
				}
			}
		}

		const isBreak = SEQUENCE_BREAK_KEYWORDS.has( keyword );

		// @longform A break severs the spans the record never closes, so they
		// cannot adopt the rows after it. The folded interior spliced in AT the
		// marker is the exception: the tree puts those rows INSIDE the open
		// span, and the fold is what ate its close. Pruning first makes every
		// merged row a sibling of the parent it ran in. So the prune waits for
		// the first row the record itself resumes with.
		if ( isBreak && entries[ idx + 1 ]?.fromFold ) {
			pendingPrune = idx;
		} else if ( isBreak ) {
			pruneSeveredSpans( pairStack, entries, idx );
		}
		if ( null !== pendingPrune && ! entry.fromFold && ! isBreak ) {
			pruneSeveredSpans( pairStack, entries, pendingPrune );
			pendingPrune = null;
		}

		// Current indent is stack depth.
		const indent = pairStack.length;

		// Insert compressed placeholder rows for gaps; escalating intervals.
		const measurable = ! folded && ! isBreak && ! prevWasBreak;
		if ( measurable && lastHundredth >= 0 && ts > 0 ) {
			const currentHundredth = Math.round( ts * 100 );
			if ( currentHundredth > lastHundredth + 1 ) {
				let interval = 1;
				let rowsAtInterval = 0;
				let h = lastHundredth + 1;
				const pairIdForGap =
					pairStack.length > 0
						? pairStack[ pairStack.length - 1 ].pairId
						: null;
				while ( h < currentHundredth ) {
					// Placeholder ts from hundredth counter (recomputed later).
					result.push( {
						n: '',
						k: '',
						m: '',
						ts: h / 100,
						indent,
						isPlaceholder: true,
						pairId: pairIdForGap,
					} );
					rowsAtInterval++;
					if ( rowsAtInterval >= 10 ) {
						interval *= 10;
						rowsAtInterval = 0;
						// Jump to next interval-aligned boundary.
						h = ( Math.floor( h / interval ) + 1 ) * interval;
					} else {
						h += interval;
					}
				}
			}
		}

		// Update lastHundredth for placeholder gap tracking; it never falls.
		if ( ts > 0 ) {
			lastHundredth = Math.max( lastHundredth, Math.round( ts * 100 ) );
		}
		prevWasBreak = isBreak;

		// Track start/complete pairs; displayTime recomputed per visible set.
		let pairId = null;
		realCount++;
		if ( startMatch ) {
			pairId = ++pairCounter;
			pairStack.push( { name: startMatch[ 1 ], pairId } );
			result.push( { ...entry, indent, pairId } );
		} else if ( completeMatch && matchedIdx >= 0 ) {
			// A matching start is on the stack, so the pair keeps its id.
			pairId = pairStack[ matchedIdx ].pairId;
			// A severed child would adopt every row after its parent.
			pruneUnclosedAbove( pairStack, matchedIdx, entries, idx );
			pairStack.splice( matchedIdx, 1 );
			result.push( {
				...entry,
				indent: matchedIdx, // Indent at the matched level.
				pairId,
			} );
		} else if ( completeMatch ) {
			// Orphan: its start was merged away. Show it where the record is.
			result.push( { ...entry, indent, pairId: null } );
		} else {
			// A leaf entry sits at the depth of the innermost open pair.
			pairId =
				pairStack.length > 0
					? pairStack[ pairStack.length - 1 ].pairId
					: null;
			result.push( { ...entry, indent, pairId } );
		}
	} );

	return { entries: result, realCount };
};

/**
 * The spans still open at a given index — the head's unclosed `(start)` chain,
 * innermost last.
 *
 * @param entries Stored entries.
 * @param upto    Exclusive index to stop at.
 * @return Tree node names of the spans still open.
 */
const openSpansAt = ( entries: LogEntry[], upto: number ): string[] =>
	walkPairs( entries, { to: upto } ).map( ( frame ) => frame.name );

/**
 * How many complete pairs of each base name the KEPT rows already show.
 *
 * The fold replays the kept head into its tree and adds every tail entry to it,
 * so those instances are counted in the merged nodes as well. A node whose
 * whole count is already on screen is a ghost of rows the reader can see.
 *
 * Keyed by the PATH the pair ran at, because the tree merges by path too: a
 * `sql` inside `gyrobase` must not cancel out a `sql` beside it.
 *
 * @param entries Stored entries — kept head, marker, kept tail.
 * @return Slash-joined tree-node-name path to the number of complete pairs
 *         kept.
 */
const keptPairCounts = ( entries: LogEntry[] ): Map< string, number > => {
	const counts = new Map< string, number >();
	// @longform A frame the record never closes is not on the TREE's path to
	// these rows either — the fold ate its close, and the render prunes it —
	// so leaving it in makes every path miss and redraws rows already shown.
	// `outlive` finds it: the truncating unwind pops a child with its parent,
	// so the unclosed frame vanishes at the request's own close.
	const severed = new Set(
		walkPairs( entries, { outlive: true } ).map( ( frame ) => frame.name )
	);
	walkPairs( entries, {}, ( name, at, opened ) => {
		if ( at < 0 ) {
			return;
		}
		const path = opened
			.slice( 0, at + 1 )
			.filter(
				// The request's own frame stays: the tree's paths start there.
				( frame, i ) =>
					0 === i || i === at || ! severed.has( frame.name )
			)
			.map( ( frame ) => frame.name )
			.join( '/' );
		counts.set( path, ( counts.get( path ) || 0 ) + 1 );
	} );
	return counts;
};

/**
 * The deepest path each base name reaches in the tree, keyed by that base.
 *
 * A span closes in the reverse of the order it opened, so the instance a
 * trailing `(orphaned)` complete belongs to is the INNERMOST one still open —
 * and in the merged tree that is the deepest frame carrying the name. Only that
 * frame may spend the complete; a shallower sibling closed normally earlier,
 * had its own close eaten by the fold, and must emit one.
 *
 * Read from the tree's shape rather than from its timings. The deepest path by
 * `t` finds the last span to START, which is a sibling that already closed
 * whenever the drained chain began earlier — and then the orphan closes nothing
 * and renders at its parent's indent instead of one level in.
 *
 * @param flame Merged tree from Flame_Fold::tree().
 * @return Base name to the slash-joined path of its deepest frame.
 */
const deepestByBase = ( flame: FlameNode | null ): Map< string, string > => {
	const deepest = new Map< string, string >();
	const depths = new Map< string, number >();
	const walk = (
		nodes: FlameNode[] | undefined,
		depth: number,
		path: string
	) => {
		( nodes || [] ).forEach( ( node ) => {
			const name = String( node.name );
			const base = node.k;
			const here = '' === path ? name : `${ path }/${ name }`;
			if ( undefined !== base && depth > ( depths.get( base ) ?? -1 ) ) {
				depths.set( base, depth );
				deepest.set( base, here );
			}
			walk( node.children, depth + 1, here );
		} );
	};
	walk( flame?.children, 0, '' );
	return deepest;
};

/**
 * Expand a folded request's merged tree into log rows.
 *
 * The fold replaces thousands of entries with one node per distinct path. Those
 * nodes are already a tree, and the log table already renders a tree, so they
 * go in the log as ordinary `(start)`/`(complete)` pairs rather than a separate
 * flat table that stringifies the nesting into `a / b / c`. The existing
 * fold/unfold interaction then works on them unchanged.
 *
 * A start row is numbered and stamped from the node's first start (`n`, `t`),
 * a complete row from its last end (`n_end`, `t_end`) — carried as `endTs`
 * alone when the node merged several spans, since that end has no place in the
 * sequence the ruler draws. A row whose instance is
 * a kept row, or whose tree never recorded one, goes unnumbered and unstamped
 * rather than repeating that row or borrowing the other end's.
 *
 * Spans that STRADDLE a boundary are not emitted twice. The one instance open
 * when the head ended is skipped — that row exists, and its tail `(complete)`
 * was already deducted. Instances the node merged BEYOND that one began
 * in the middle and do get a frame, as does a sibling merely sharing the base
 * name. A frame the tail closes with a complete that an open span never
 * claimed leaves its own `(complete)` off, because that real one closes it.
 *
 * Durations stay INCLUSIVE, as every other duration in the log is.
 *
 * @param flame    Merged tree from Flame_Fold::tree().
 * @param openPath Tree node names the kept head left open, outermost first.
 * @param tailEnds Base name to completes left over for the tree, the spans the
 *                 display leaves open having taken theirs.
 * @param kept     Path to complete pairs the kept rows already show.
 * @param drained  Base name to the path of its deepest frame.
 * @param originTs Unix seconds the request started at.
 * @param shown    `n|k` to the times of the kept rows carrying it.
 * @return Synthetic log entries.
 */
const foldedSpanEntries = (
	flame: FlameNode,
	openPath: string[],
	tailEnds: Map< string, number >,
	kept: Map< string, number >,
	drained: Map< string, string >,
	originTs: number,
	shown: Map< string, number[] >
): LogEntry[] => {
	const rows: LogEntry[] = [];
	const owedByName = new Map( tailEnds );
	const unshown = new Map( kept );
	// @longform The fold replays the kept head and folds the kept tail, so a
	// node's first start or last end can be a row already on screen; that
	// instance's number and time are not for this row to repeat.
	const place = (
		n: number | null | undefined,
		k: string,
		offset: number | null | undefined
	): { n: number | string; ts: number } => {
		const ts =
			'number' === typeof offset &&
			Number.isFinite( offset ) &&
			Number.isFinite( originTs )
				? originTs + offset / 1000
				: 0;
		// A nested render reuses n, so the time has to agree as well.
		const onScreen = ( shown.get( `${ n }|${ k }` ) || [] ).some(
			( seen ) => Math.abs( seen - ts ) < 0.001
		);
		return onScreen ? { n: '', ts: 0 } : { n: n ?? '', ts };
	};

	const walk = (
		nodes: FlameNode[] | undefined,
		depth: number,
		onChain: boolean,
		path: string
	) => {
		// The head left ONE span open here, not every node sharing its base.
		let onScreen = false;
		( nodes || [] ).forEach( ( node ) => {
			const name = String( node.name );
			const base = node.k;
			const here = '' === path ? name : `${ path }/${ name }`;
			// Spent once: labelled siblings share a path.
			const owns = Math.min(
				Number( node.count ),
				unshown.get( here ) || 0
			);
			unshown.set( here, ( unshown.get( here ) || 0 ) - owns );
			const claimed = onChain && ! onScreen && openPath[ depth ] === name;
			// `owns` counts completed PAIRS, so an OPEN one deducts here.
			const merged = Number( node.count ) - owns - ( claimed ? 1 : 0 );
			if ( claimed ) {
				onScreen = true;
				// Instances past it began in the middle and need a frame.
				if ( merged < 1 ) {
					walk( node.children, depth + 1, true, here );
					return;
				}
			} else if ( merged < 1 && ! node.children?.length ) {
				return;
			}
			// A node restored without its key has no base to pair on.
			if ( undefined === base ) {
				walk( node.children, depth + 1, claimed, here );
				return;
			}
			const k = `${ base } (start)`;
			rows.push( {
				...place( node.n, k, node.t ),
				k,
				l: node.l,
				m: '',
				fromFold: true,
			} );
			walk( node.children, depth + 1, claimed, here );
			// @longform Only a node the producer's drain closed may
			// spend the debt. The record's trailing `(orphaned)` completes name
			// the spans still open at the end, innermost first — the tree's
			// deepest path by `t`. Keyed on the bare base alone, the FIRST
			// same-base node in walk order takes it instead: a sibling that
			// closed normally long before, whose own complete the fold ate,
			// stays open across everything after it.
			// A tree with no timings cannot say which path the drain closed;
			// the gate stands down rather than refusing every debt.
			const onDrained = drained.get( base ) === here;
			const owed = onDrained ? owedByName.get( base ) || 0 : 0;
			if ( owed > 0 ) {
				owedByName.set( base, owed - 1 );
				return;
			}
			const end = `${ base } (complete)`;
			const closed = place( node.n_end, end, node.t_end );
			rows.push( {
				n: closed.n,
				// A merged node's last end has no place in the sequence.
				ts: node.merged ? 0 : closed.ts,
				endTs: closed.ts,
				k: end,
				m: mergedBody( node, merged ),
				duration_ms: node.value,
				fromFold: true,
			} );
		} );
	};

	walk( flame?.children, 0, true, '' );
	return rows;
};

/**
 * The body a merged `(complete)` row shows: how many instances it stands for,
 * then the statements or URLs they ran, worst first.
 *
 * `Flame_Fold` builds the table and keeps it on merged transport nodes; see its
 * `fold_shape()` for what is in it and what bounds it.
 *
 * @param node   A merged flame node.
 * @param merged Instances this row stands for.
 * @return The row's message.
 */
const mergedBody = ( node: FlameNode, merged: number ): string => {
	if ( merged < 1 ) {
		return '';
	}
	const head = `${ formatGroupedCount( merged ) } merged`;
	const rows = Object.entries( node.shapes || {} ).sort(
		( a, b ) => b[ 1 ][ 1 ] - a[ 1 ][ 1 ]
	);
	if ( ! rows.length ) {
		return head;
	}
	const calls = Number( node.count ) || 0;
	// The table counts every instance; the header counts the shown-less ones.
	const lead =
		calls === merged ? '' : `, of ${ formatGroupedCount( calls ) } in all`;
	return [
		`${ head }${ lead }`,
		...rows.map(
			( [ shape, [ count, ms ] ] ) =>
				`${ formatGroupedCount( count ) }× ${ formatDuration(
					ms
				) }  ${ shape }`
		),
	].join( '\n\n' );
};

/**
 * Every kept row's time under its `n|k`, which a nested render can repeat.
 *
 * @param entries Stored entries.
 * @return `n|k` to the times of the rows carrying it.
 */
const keptTimes = ( entries: LogEntry[] ): Map< string, number[] > => {
	const times = new Map< string, number[] >();
	for ( const e of entries ) {
		const key = `${ e.n }|${ e.k }`;
		const seen = times.get( key );
		if ( seen ) {
			seen.push( e.ts );
		} else {
			times.set( key, [ e.ts ] );
		}
	}
	return times;
};

/**
 * The tail `(complete)` rows left over for the merged tree.
 *
 * Spans the DISPLAY leaves open take theirs first: a tail row closing one of
 * those closes it on screen, whatever the tree merged underneath. Which spans
 * those are is the outlive reading, not the truncating path the tree indexes
 * by — they differ exactly when a child outlives its parent.
 *
 * @param entries Stored entries.
 * @param at      Index of the marker.
 * @return Base name to the completes the tree may still claim.
 */
const owedToTree = (
	entries: LogEntry[],
	at: number
): Map< string, number > => {
	const owed = spansClosedAfter( entries, at );
	walkPairs( entries, { to: at, outlive: true } ).forEach( ( frame ) => {
		const left = owed.get( frame.base ) || 0;
		if ( left > 0 ) {
			owed.set( frame.base, left - 1 );
		}
	} );
	return owed;
};

/**
 * Put a folded request's merged spans back where its entries were: directly
 * after the `entries (aggregated)` marker, which is the boundary the fold left.
 *
 * Every stored entry is first numbered `i`, its place in the record, because
 * the rows spliced in shift every index after them and `n` is not an identity: a
 * nested render restarts it under the same request id. The spliced rows carry
 * no `i`; they were never stored.
 *
 * @param input Stored entries — kept head, marker, kept tail.
 * @param flame Merged tree from Flame_Fold::tree().
 * @return Entries numbered, with the merged spans spliced in.
 */
export const spliceFoldedSpans = (
	input: LogEntry[] | null | undefined,
	flame: FlameNode | null | undefined
): LogEntry[] | undefined => {
	const entries = input?.map( ( entry, i ) => ( { ...entry, i } ) );
	if ( ! entries?.length || ! flame ) {
		return entries;
	}
	const at = entries.findIndex( ( e ) => FOLD_MARKER === ( e.k || '' ) );
	if ( at < 0 ) {
		return entries;
	}
	const origin = entries.find( ( e ) => e.ts > 0 )?.ts ?? 0;
	return [
		...entries.slice( 0, at + 1 ),
		...foldedSpanEntries(
			flame,
			openSpansAt( entries, at ),
			owedToTree( entries, at ),
			keptPairCounts( entries ),
			deepestByBase( flame ),
			origin,
			keptTimes( entries )
		),
		...entries.slice( at + 1 ),
	];
};

/**
 * Filter indented entries by fold state, emitting one merged row per collapsed
 * pair, then rewrite the placeholder runs and the `displayTime` column over
 * what is left.
 *
 * The ruler is recomputed here rather than carried from
 * `computeIndentedEntries()` because folding removes rows: a collapsed pair
 * takes its whole interior with it, placeholders included, so the interval
 * between the rows that survive is not the one the first pass measured.
 *
 * @param entries     Output of computeIndentedEntries().entries.
 * @param expandedSet pairIds the reader has unfolded; an empty set folds every
 *                    pair.
 * @return Visible rows, each collapsed pair replaced by one merged row.
 */
export const computeVisibleEntries = (
	entries: IndentedRow[] | null | undefined,
	expandedSet: Set< number >
): VisibleRow[] => {
	if ( ! entries?.length ) {
		return [];
	}

	const result: Array<
		| MergedRow
		| ( IndentedRow & { originalIdx: number; displayTime?: string } )
	> = [];
	let i = 0;

	while ( i < entries.length ) {
		const entry = entries[ i ];
		const keyword = entry.k || '';
		const startMatch = keyword.match( START_REGEX );

		if ( startMatch && hasPair( entry ) && ! entry.isPlaceholder ) {
			const baseName = startMatch[ 1 ];

			if (
				isFoldablePairStart( keyword ) &&
				! expandedSet.has( entry.pairId )
			) {
				// Collapsed: scan forward for complete, emit merged row.
				let childCount = 0;
				let completeEntry: IndentedRow | null = null;
				let j = i + 1;
				while ( j < entries.length ) {
					const inner = entries[ j ];
					if (
						inner.pairId === entry.pairId &&
						null !== pairCompleteName( inner.k )
					) {
						completeEntry = inner;
						break;
					}
					// At or above its own level is a sibling, not a child.
					if (
						! inner.isPlaceholder &&
						inner.indent <= entry.indent
					) {
						break;
					}
					if ( ! inner.isPlaceholder ) {
						childCount++;
					}
					j++;
				}
				result.push( {
					...entry,
					k: baseName,
					// Past the pair; at its start when its end has no place.
					ts: completeEntry?.ts || entry.ts,
					startTs: entry.ts,
					endTs:
						completeEntry?.endTs || completeEntry?.ts || entry.ts,
					duration_ms: completeEntry?.duration_ms ?? null,
					peak_mb: completeEntry?.peak_mb || 0,
					// What a transport span came to rides its close.
					rows: completeEntry?.rows,
					error: completeEntry?.error,
					http_method: completeEntry?.http_method,
					completeMessage: completeEntry?.m ?? '',
					// The complete's own position: what its body folds under.
					completeIdx: null !== completeEntry ? j : undefined,
					childCount,
					isMerged: true,
					originalIdx: i,
				} );
				// Past the complete, or up to the sibling that ended the scan.
				i = null !== completeEntry ? j + 1 : j;
				continue;
			}

			// Expanded (or outermost process): emit start row as-is.
			result.push( { ...entry, originalIdx: i } );
			i++;
			continue;
		}

		// Non-start entry (complete, leaf, placeholder): emit as-is.
		result.push( { ...entry, originalIdx: i } );
		i++;
	}

	// Collapse placeholder rows and recompute displayTime (≤9 dots per row).
	const collapsed: VisibleRow[] = [];
	let lastH = -1;

	for ( let idx = 0; idx < result.length; idx++ ) {
		const e = result[ idx ];

		if ( e.isPlaceholder ) {
			// Collect the full run of consecutive placeholders.
			let runEnd = idx;
			while (
				runEnd + 1 < result.length &&
				result[ runEnd + 1 ].isPlaceholder
			) {
				runEnd++;
			}
			// Compute hundredth range for the run.
			const runStartH = Math.round( ( result[ idx ].ts || 0 ) * 100 );
			const runEndH = Math.round( ( result[ runEnd ].ts || 0 ) * 100 );

			// Phase 1: dots + the first two timestamps, then switch to phase 2.
			let h = runStartH;
			let timestampCount = 0;

			while ( h <= runEndH && timestampCount < 2 ) {
				const tenthBoundary = ( Math.floor( h / 10 ) + 1 ) * 10;
				const dotsToTenth = Math.min(
					tenthBoundary - h,
					runEndH - h + 1
				);

				if ( dotsToTenth > 0 && dotsToTenth <= 9 ) {
					collapsed.push( {
						n: '',
						k: '',
						m: '',
						ts: h / 100,
						indent: e.indent,
						isPlaceholder: true,
						pairId: e.pairId,
						displayTime: formatDots( dotsToTenth ),
					} );
					lastH = h + dotsToTenth - 1;
					h += dotsToTenth;
				}

				if ( h <= runEndH && h % 10 === 0 ) {
					collapsed.push( {
						n: '',
						k: '',
						m: '',
						ts: h / 100,
						indent: e.indent,
						isPlaceholder: true,
						pairId: e.pairId,
						displayTime: formatFullTimestamp( h / 100 ),
					} );
					lastH = h;
					timestampCount++;
					h++;
				}
			}

			// Phase 2: timestamps only, escalating (100ms, 1s, 10s, 1m, ...).
			if ( h <= runEndH ) {
				const intervals = [ 10, 100, 1000, 6000 ];
				let intervalIdx = 0;
				let rowsAtInterval = 0;

				// Snap to next aligned boundary for current interval.
				let step = intervals[ intervalIdx ];
				h = ( Math.floor( h / step ) + 1 ) * step;

				while ( h <= runEndH ) {
					collapsed.push( {
						n: '',
						k: '',
						m: '',
						ts: h / 100,
						indent: e.indent,
						isPlaceholder: true,
						pairId: e.pairId,
						displayTime: formatFullTimestamp( h / 100 ),
					} );
					lastH = h;
					rowsAtInterval++;

					if (
						rowsAtInterval >= 10 &&
						intervalIdx < intervals.length - 1
					) {
						intervalIdx++;
						rowsAtInterval = 0;
						step = intervals[ intervalIdx ];
					}

					h = ( Math.floor( h / step ) + 1 ) * step;
				}
			}

			idx = runEnd; // Skip past the run.
			continue;
		}

		// Non-placeholder: compute displayTime normally.
		const ts = e.ts || 0;
		const { displayTime, newHundredth } = formatTimeDisplay( ts, lastH );
		lastH = newHundredth;
		collapsed.push(
			displayTime !== e.displayTime ? { ...e, displayTime } : e
		);
	}

	// Ensure last visible row has a timestamp.
	if ( collapsed.length > 0 ) {
		const last = collapsed[ collapsed.length - 1 ];
		if ( ! last.displayTime || last.displayTime.startsWith( '•' ) ) {
			const ts = last.ts || 0;
			if ( ts ) {
				collapsed[ collapsed.length - 1 ] = {
					...last,
					displayTime: formatFullTimestamp( ts ),
				};
			}
		}
	}

	return collapsed;
};

/**
 * Walk backwards from a target entry index to collect ancestor pairIds
 * that must be expanded for the target to be visible.
 *
 * A `(complete)` carries its own `(start)`'s indent, so the walk begins at the
 * target's own level and picks up its pair first; every other row is one level
 * inside the pair that contains it.
 *
 * @param targetIdx       Index in the full indented entries array.
 * @param indentedEntries Full indented entries array.
 * @return pairIds to expand: the enclosing pairs, plus the target's own when it
 *         opens or closes one.
 */
export const getAncestorPairIds = (
	targetIdx: number,
	indentedEntries: IndentedRow[]
): Set< number > => {
	const ids = new Set< number >();
	const targetEntry = indentedEntries[ targetIdx ];
	if ( ! targetEntry ) {
		return ids;
	}

	// The target's containing pair must be expanded for it to show.
	const isStart = null !== pairBaseName( targetEntry.k );
	const isComplete = null !== pairCompleteName( targetEntry.k );

	if ( isStart && hasPair( targetEntry ) ) {
		ids.add( targetEntry.pairId );
	}

	// Walk back to the nearest enclosing start pairId per indent level.
	const closesOwn = isComplete && hasPair( targetEntry );
	let needIndent = closesOwn ? targetEntry.indent : targetEntry.indent - 1;
	for ( let i = targetIdx - 1; i >= 0 && needIndent >= 0; i-- ) {
		const e = indentedEntries[ i ];
		if (
			e.indent === needIndent &&
			hasPair( e ) &&
			null !== pairBaseName( e.k )
		) {
			ids.add( e.pairId );
			needIndent--;
		}
	}

	return ids;
};

/**
 * A message's structured value: the object it is, or the object a JSON
 * string it carries parses to. A hook argument reaches the wire compact —
 * the producer spends no bytes on indentation — and a string the wire clipped
 * no longer parses, so it stays the text it is. A scalar JSON string is a
 * scalar and is not sniffed.
 *
 * @testonly Production reaches it through `formatBody()`.
 * @param    m The entry's message.
 * @return The value to pretty-print, or undefined for a scalar or an
 *         unparseable string.
 */
export function structuredValue( m: unknown ): object | undefined {
	if ( 'object' === typeof m && null !== m ) {
		return m;
	}
	if ( 'string' !== typeof m || ! /^[[{]/.test( m ) ) {
		return undefined;
	}
	try {
		const parsed = JSON.parse( m );
		return 'object' === typeof parsed && null !== parsed
			? parsed
			: undefined;
	} catch {
		return undefined;
	}
}

/**
 * A structured value on indented lines, keys alpha-sorted at the top level:
 * the table's own shape, where `wp nodes reqgrep` indents by four in wire order.
 *
 * @testonly Production reaches it through `formatBody()`.
 * @param    value The value.
 * @return Its indented JSON.
 */
export const prettyJson = ( value: object ): string =>
	JSON.stringify(
		Array.isArray( value )
			? value
			: Object.fromEntries(
					Object.entries( value ).sort( ( [ a ], [ b ] ) =>
						a < b ? -1 : 1
					)
			  ),
		null,
		2
	);

/**
 * A message body as the readers show it: a structured value indented, a
 * scalar as itself, the `-` placeholder as nothing. Computed once per entry,
 * because render, search and fold all read the same text.
 *
 * @param m The entry's message.
 * @return The body text; '' for a message that is nothing to show.
 */
export function formatBody( m: unknown ): string {
	const structured = structuredValue( m );
	if ( undefined !== structured ) {
		return prettyJson( structured );
	}
	if ( 'string' === typeof m ) {
		return '-' === m ? '' : m;
	}
	return null === m || undefined === m ? '' : String( m );
}
