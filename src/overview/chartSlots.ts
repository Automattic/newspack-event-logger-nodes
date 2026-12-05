/**
 * What the Performance charts read off a `performance` reply: the time axis
 * and the series drawn over it.
 *
 * The axis is the buckets a reply read — the `overview` reply's `slots`, or a
 * `query` answer's echoed selection through `answerSlots()`: one five-minute
 * slot per bucket key, `YYYY-MM-DD-HH-MM`, as many as the reply sent, ending
 * at the bucket the reply read the clock in. Every slot carries the seconds
 * it spans. Nothing here reads a clock or knows the window's length: the
 * reply said which buckets it read, and the axis is those. A selection holds
 * at most as many buckets as the reply charted, the limit the server holds
 * it to.
 *
 * A series is a `query` answer grouped by `bucket` and the dimensions it
 * breaks down by, one positional row per bucket and tuple. `decodeRows()` is
 * the one reader of that shape: it checks it once and hands every row back
 * under its measures' names, so a chart never indexes a row by number.
 */

import { useCallback, useMemo } from '@wordpress/element';
import { __, _n, sprintf } from '@wordpress/i18n';
import {
	BUCKET_MS,
	BUCKET_SECONDS,
} from '@newspack-nodes/shared/hooks/useTimeChart';
import type {
	Additive,
	SlotClick,
	SlotRange,
} from '@newspack-nodes/shared/hooks/useTimeChart';

/** One five-minute slot of a chart's time axis. */
export interface ChartSlot {
	/** Its opening. */
	date: Date;
	bucketKey: string;
	seconds: number;
}

/** Takes a clicked slot's bucket key, and whether the click was additive. */
export type BucketClick = ( bucketKey: string, click: Additive ) => void;

/** Takes the bucket keys a drag crossed, and whether it was additive. */
export type BucketRange = ( bucketKeys: string[], drag: Additive ) => void;

/** The axes a breakdown chart groups by. */
interface ChartAxes {
	/** Its first. */
	breakdown: string;
	/** Its second; '' for none. */
	thenBy: string;
}

/** Each series' measures, by series name, by bucket key. */
type ByBucket = Record< string, Record< string, Record< string, number > > >;

/**
 * The first instant of a bucket key, in UTC, which is how the server keys it.
 *
 * @param key `YYYY-MM-DD-HH-MM`.
 * @return The bucket's first instant.
 */
const keyStart = ( key: string ): Date => {
	const [ y, m, d, h, i ] = key.split( '-' ).map( Number );
	return new Date( Date.UTC( y, m - 1, d, h, i ) );
};

/**
 * The bucket key an instant falls in, `YYYY-MM-DD-HH-MM` UTC.
 *
 * @param ms A bucket's first instant, in milliseconds.
 * @return Its key.
 */
const keyAt = ( ms: number ): string =>
	new Date( ms ).toISOString().slice( 0, 16 ).replace( /[T:]/g, '-' );

/**
 * Where one piece of a spelling opens: the twin of `Bucket::of_key()`, so a
 * key passes only when it is the key of its own first instant.
 *
 * @param key A piece of a spelling.
 * @return The bucket's first instant, in milliseconds; null for a piece that
 *         is not a five-minute key.
 */
const selectedStart = ( key: string ): number | null => {
	if ( ! /^\d{4}(-\d{2}){4}$/.test( key ) ) {
		return null;
	}
	const ms = keyStart( key ).getTime();
	return keyAt( ms ) === key && 0 === ms % BUCKET_MS ? ms : null;
};

/**
 * The bucket keys a selection's spelling names, ascending, each once: the
 * twin of `Bucket::selection()`, selecting nothing where that one refuses.
 *
 * A spelling is comma-separated runs over bucket keys, each a lone key, its
 * one bucket, or `start..end`, the buckets from `start` up to the one `end`
 * opens, `end` not among them; `bucketSpelling()` writes the canonical one.
 * '' selects nothing, and so does a piece that is not a five-minute key, a
 * run not ending after it starts, or more than `max` buckets.
 *
 * @param spelling A selection's spelling.
 * @param max      Most buckets it may hold: the slots the reply charted.
 * @return Its keys, ascending; [] when refused.
 */
export const bucketsOf = ( spelling: string, max: number ): string[] => {
	const keys = new Set< string >();
	for ( const run of '' === spelling ? [] : spelling.split( ',' ) ) {
		const cut = run.indexOf( '..' );
		const first = selectedStart( -1 === cut ? run : run.slice( 0, cut ) );
		const close =
			-1 === cut ? first : selectedStart( run.slice( cut + 2 ) );
		if ( null === first || null === close ) {
			return [];
		}
		const last = -1 === cut ? first : close - BUCKET_MS;
		if ( last < first ) {
			return [];
		}
		for (
			let at = first;
			at <= last && keys.size <= max;
			at += BUCKET_MS
		) {
			keys.add( keyAt( at ) );
		}
		if ( keys.size > max ) {
			return [];
		}
	}
	return [ ...keys ].sort();
};

/**
 * Split ascending keys into runs of adjacent buckets.
 *
 * @param keys Bucket keys, ascending, each once.
 * @return The runs, each its keys in order.
 */
export const runsOf = ( keys: string[] ): string[][] =>
	keys.reduce< string[][] >( ( runs, key ) => {
		const run = runs.at( -1 );
		if (
			run &&
			keyStart( key ).getTime() ===
				keyStart( run[ run.length - 1 ] ).getTime() + BUCKET_MS
		) {
			run.push( key );
		} else {
			runs.push( [ key ] );
		}
		return runs;
	}, [] );

/**
 * A clock time in the viewer's locale and zone, `11:40 AM` or `11:40`.
 */
const CLOCK = new Intl.DateTimeFormat( undefined, {
	hour: 'numeric',
	minute: '2-digit',
} );

/**
 * A clock time with its date, for a run crossing local midnight.
 */
const DATED = new Intl.DateTimeFormat( undefined, {
	month: 'short',
	day: 'numeric',
	hour: 'numeric',
	minute: '2-digit',
} );

/**
 * A clock time with its zone, for a run the clocks change inside.
 */
const ZONED = new Intl.DateTimeFormat( undefined, {
	hour: 'numeric',
	minute: '2-digit',
	timeZoneName: 'short',
} );

/**
 * Whether the viewer's locale tells time on a 12-hour clock.
 *
 * @return True where `CLOCK` writes AM and PM.
 */
export const twelveHourClock = (): boolean =>
	true === CLOCK.resolvedOptions().hour12;

/**
 * A pair of formatted ends with a trailing day period they share written
 * once, at the end, as `11:40–11:45 AM`.
 *
 * @param ends The start's parts and the end's.
 * @return The pair, a shared period once.
 */
const sharePeriod = ( [
	from,
	to,
]: Intl.DateTimeFormatPart[][] ): Intl.DateTimeFormatPart[][] =>
	'dayPeriod' === from[ from.length - 1 ].type &&
	from[ from.length - 1 ].value === to[ to.length - 1 ].value
		? [ from.slice( 0, -2 ), to ]
		: [ from, to ];

/**
 * A run as the span it covers in the viewer's zone, from its first bucket's
 * opening to its last bucket's close: dated where it crosses local midnight,
 * zoned where the clocks change inside it.
 *
 * @param run Adjacent bucket keys, ascending.
 * @return `11:40–11:45 AM`, in the viewer's locale.
 */
export const runSpan = ( run: string[] ): string => {
	const start = keyStart( run[ 0 ] );
	const end = new Date(
		keyStart( run[ run.length - 1 ] ).getTime() + BUCKET_MS
	);
	const lastMinute = new Date( end.getTime() - 60000 );
	const parts = ( format: Intl.DateTimeFormat ) =>
		[ start, end ].map( ( at ) => format.formatToParts( at ) );
	const written = ( ends: Intl.DateTimeFormatPart[][] ) =>
		ends
			.map( ( side ) => side.map( ( part ) => part.value ).join( '' ) )
			.join( '–' );
	if ( start.toDateString() !== lastMinute.toDateString() ) {
		return written( parts( DATED ) );
	}
	if ( start.getTimezoneOffset() !== end.getTimezoneOffset() ) {
		return written( parts( ZONED ) );
	}
	return written( sharePeriod( parts( CLOCK ) ) );
};

/**
 * A selection's canonical spelling: its keys as runs, each adjacent pair
 * merged, a lone bucket spelled as its key and a run of several as its first
 * key and the key closing it. The twin of `Bucket::spelling()`.
 *
 * @param keys Bucket keys, ascending, each once.
 * @return The spelling; '' for none.
 */
export const bucketSpelling = ( keys: string[] ): string =>
	runsOf( keys )
		.map( ( run ) =>
			1 === run.length
				? run[ 0 ]
				: `${ run[ 0 ] }..${ keyAt(
						keyStart( run[ run.length - 1 ] ).getTime() + BUCKET_MS
				  ) }`
		)
		.join( ',' );

/**
 * The selection a chart click leaves: a plain click selects its bucket
 * alone, or clears the selection when that bucket is already held; an
 * additive one adds or removes it.
 *
 * @param spelling The held selection.
 * @param key      The clicked bucket.
 * @param additive Whether cmd or ctrl was held.
 * @param max      Most buckets the held selection may hold.
 * @return The new selection's spelling.
 */
const clickSelection = (
	spelling: string,
	key: string,
	additive: boolean,
	max: number
): string => {
	const held = bucketsOf( spelling, max );
	if ( ! additive ) {
		return held.includes( key ) ? '' : key;
	}
	return bucketSpelling(
		held.includes( key )
			? held.filter( ( k ) => k !== key )
			: [ ...held, key ].sort()
	);
};

/**
 * The selection a chart drag leaves: a plain drag selects its span alone, an
 * additive one adds the span to what is held.
 *
 * @param spelling The held selection.
 * @param keys     The dragged buckets, ascending.
 * @param additive Whether cmd or ctrl was held.
 * @param max      Most buckets the held selection may hold.
 * @return The new selection's spelling.
 */
const rangeSelection = (
	spelling: string,
	keys: string[],
	additive: boolean,
	max: number
): string =>
	bucketSpelling(
		[
			...new Set( [
				...( additive ? bucketsOf( spelling, max ) : [] ),
				...keys,
			] ),
		].sort()
	);

/**
 * A selection as local spans, one per run, the way a filter names it.
 *
 * @param spelling A candidate selection's spelling.
 * @param max      Most buckets it may hold: the slots the reply charted.
 * @return Each run's `runSpan()`, comma-joined; null for none or for a
 *         spelling the server would refuse.
 */
export const bucketSpan = (
	spelling: string | null,
	max: number
): string | null => {
	const runs = runsOf(
		'string' === typeof spelling ? bucketsOf( spelling, max ) : []
	);
	return runs.length ? runs.map( runSpan ).join( ', ' ) : null;
};

/**
 * A selection as a reader sees it. A spelling of another shape — a stale or
 * hand-edited `?bucket=` the server refuses — reads as it arrived, so the
 * control that clears it can still name it.
 *
 * @param spelling A candidate selection's spelling.
 * @param max      Most buckets it may hold: the slots the reply charted.
 * @return Its `bucketSpan()`, or the spelling itself.
 */
export const bucketLabel = ( spelling: string, max: number ): string =>
	bucketSpan( spelling, max ) ?? spelling;

/**
 * Most buckets a selection may hold: as many as the reply charted, and no
 * limit before a reply names its slots, the server holding the selection to
 * its window meanwhile.
 *
 * @param slots The reply's slots, or the axis built from them; null before one.
 * @return The limit.
 */
export const selectionLimit = ( slots: unknown[] | null ): number =>
	slots?.length ?? Infinity;

/**
 * Build the slots a chart's time axis is drawn over, oldest first.
 *
 * @param slots The reply's bucket keys, newest first.
 * @return A five-minute slot per key; none before a reply names its slots.
 */
export const buildChartSlots = ( slots: string[] | null ): ChartSlot[] =>
	[ ...( slots ?? [] ) ].reverse().map( ( bucket ) => ( {
		date: keyStart( bucket ),
		bucketKey: bucket,
		seconds: BUCKET_SECONDS,
	} ) );

/**
 * Minutes in the hour a caption counts whole hours by.
 */
const MINUTES_PER_HOUR = 60;

/**
 * The span a reply's slots cover, as a caption names the window.
 *
 * @param slots The reply's slots, or the axis built from them.
 * @return `2 hours`, `90 minutes` or `3 hours 5 minutes`.
 */
export const slotSpan = ( slots: unknown[] ): string =>
	windowSpan( slots.length );

/**
 * The span `buckets` five-minute buckets cover, as a caption names it: whole
 * hours as hours, anything under two hours as minutes, the rest as hours and
 * minutes, so a span never reads as 0 hours or rounds to an hour it is not.
 *
 * @param buckets The buckets.
 * @return `2 hours`, `90 minutes` or `3 hours 5 minutes`.
 */
export const windowSpan = ( buckets: number ): string => {
	const minutes = ( buckets * BUCKET_SECONDS ) / 60;
	const hours = Math.floor( minutes / MINUTES_PER_HOUR );
	const past = minutes % MINUTES_PER_HOUR;
	const inMinutes = ( count: number ) =>
		sprintf(
			// translators: %d: minutes the window spans.
			_n(
				'%d minute',
				'%d minutes',
				count,
				'newspack-event-logger-nodes'
			),
			count
		);
	const inHours = sprintf(
		// translators: %d: whole hours the window spans.
		_n( '%d hour', '%d hours', hours, 'newspack-event-logger-nodes' ),
		hours
	);
	if ( hours > 0 && 0 === past ) {
		return inHours;
	}
	if ( minutes < 2 * MINUTES_PER_HOUR ) {
		return inMinutes( minutes );
	}
	return sprintf(
		// translators: 1: whole hours, e.g. 3 hours, 2: the minutes past them, e.g. 5 minutes.
		__( '%1$s %2$s', 'newspack-event-logger-nodes' ),
		inHours,
		inMinutes( past )
	);
};

/**
 * Map the slot index `AreaTimeChart` reports back to that slot's bucket key,
 * passing on whether the click was additive.
 *
 * @param axis        The axis the series sample.
 * @param onSlotClick The chart's listener.
 * @return The frame's click, held stable; none without a listener.
 */
export const useSlotClick = (
	axis: Array< { bucketKey: string } >,
	onSlotClick?: BucketClick
): SlotClick | undefined =>
	useMemo(
		() =>
			onSlotClick &&
			( ( at: number, { additive }: Additive ) =>
				onSlotClick( axis[ at ].bucketKey, { additive } ) ),
		[ axis, onSlotClick ]
	);

/**
 * Map the slot range `AreaTimeChart` reports for a drag to the bucket keys
 * from `axis[ from ]` to `axis[ to ]`, ascending, whichever end the drag
 * started from, passing on whether it was additive.
 *
 * @param axis        The axis the series sample.
 * @param onSlotRange The chart's listener.
 * @return The frame's drag, held stable; none without a listener.
 */
export const useSlotRange = (
	axis: Array< { bucketKey: string } >,
	onSlotRange?: BucketRange
): SlotRange | undefined =>
	useMemo(
		() =>
			onSlotRange &&
			( ( from: number, to: number, { additive }: Additive ) =>
				onSlotRange(
					axis
						.slice( Math.min( from, to ), Math.max( from, to ) + 1 )
						.map( ( slot ) => slot.bucketKey ),
					{ additive }
				) ),
		[ axis, onSlotRange ]
	);

/**
 * A selection held as its spelling, read as the keys a chart shades and
 * edited by a chart click or drag. Each edit is an updater over the held
 * spelling, so every edit of one batch lands on the selection the one before
 * it left. The selection holds at most as many buckets as the reply charted;
 * before a reply names its slots it holds no limit, the server holding it to
 * its window.
 *
 * @param spelling The held selection's spelling.
 * @param onChange The holder's setter, taking a spelling or an updater of one.
 * @param slots    The reply's bucket keys, newest first; null before one.
 * @return The selection's keys, the click that edits it and the drag that
 *         edits it, both held stable.
 */
export const useBucketSelection = (
	spelling: string,
	onChange: ( update: string | ( ( held: string ) => string ) ) => void,
	slots: string[] | null
): [ string[], BucketClick, BucketRange ] => {
	const max = selectionLimit( slots );
	return [
		useMemo( () => bucketsOf( spelling, max ), [ spelling, max ] ),
		useCallback(
			( key: string, { additive }: Additive ) =>
				onChange( ( held ) =>
					clickSelection( held, key, additive, max )
				),
			[ onChange, max ]
		),
		useCallback(
			( keys: string[], { additive }: Additive ) =>
				onChange( ( held ) =>
					rangeSelection( held, keys, additive, max )
				),
			[ onChange, max ]
		),
	];
};

/**
 * The axis indexes a chart shades for the selected buckets.
 *
 * @param axis            The axis the series sample.
 * @param selectedBuckets The selection's keys.
 * @return The indexes of the selected buckets the axis draws.
 */
export const useSelectedSlots = (
	axis: Array< { bucketKey: string } >,
	selectedBuckets: string[]
): Set< number > =>
	useMemo( () => {
		const selected = new Set( selectedBuckets );
		return new Set(
			axis.flatMap( ( slot, at ) =>
				selected.has( slot.bucketKey ) ? [ at ] : []
			)
		);
	}, [ axis, selectedBuckets ] );

/**
 * How a field's value reads in a series name where the answer's own spelling
 * would not, and how a typed one reads back: a status class as `5xx`, and
 * the class of a request that never returned a status as `Unknown` in any
 * case.
 */
const SPELLINGS: Record<
	string,
	{ name: ( value: unknown ) => string; read: ( typed: string ) => string }
> = {
	status_class: {
		name: ( value ) =>
			/^\d$/.test( String( value ) ) ? `${ value }xx` : String( value ),
		read: ( typed ) =>
			typed
				.replace( /^(\d)xx$/i, '$1' )
				.replace( /^unknown$/i, 'Unknown' ),
	},
};

/**
 * A field's value as a series name or a chip spells it: a status class as
 * `5xx`, anything else as it is.
 *
 * @param field The field it is a value of.
 * @param value The value, as an answer or a chip holds it.
 * @return Its name.
 */
export const valueName = ( field: string, value: unknown ): string =>
	( SPELLINGS[ field ]?.name ?? String )( value );

/**
 * A typed filter value as the answer spells it, so `status_class=5xx`
 * filters what a `5xx` series names.
 *
 * @param field The field it filters.
 * @param typed The value as typed.
 * @return The value as `query` matches it.
 */
export const filterValue = ( field: string, typed: string ): string =>
	SPELLINGS[ field ]?.read( typed ) ?? typed;

/**
 * A chip's parts: the field it names, whether it negates, as
 * `field!=value` does, and its value. A chip with no `=` names no field.
 *
 * @param chip A chip, `field=value` or `field!=value`.
 * @return Its parts.
 */
export const chipParts = (
	chip: string
): { field: string; negated: boolean; value: string } => {
	const cut = chip.indexOf( '=' );
	const negated = cut > 0 && '!' === chip[ cut - 1 ];
	return {
		field: cut < 0 ? '' : chip.slice( 0, negated ? cut - 1 : cut ),
		negated,
		value: cut < 0 ? '' : chip.slice( cut + 1 ),
	};
};

/**
 * One `--filter=` token for each filter, since the commands take the option
 * repeated where `formatCommandArgs()` would join a list on commas.
 *
 * @param filters Each filter as `field=value`.
 * @return The tokens.
 */
export const filterTokens = ( filters: string[] ): string[] =>
	filters.map( ( filter ) => `--filter=${ filter }` );

/**
 * The chips a question about one URL or one page keeps: every one but a chip
 * on the field it keys on, which names the URLs or pages a table was narrowed
 * to rather than a narrowing of the one asked about.
 *
 * @param chips Each chip as `field=value` or `field!=value`.
 * @param field The field the question keys on, `url` or `page`.
 * @return The chips, less any on `field`.
 */
export const withoutChips = ( chips: string[], field: string ): string[] =>
	chips.filter( ( chip ) => field !== chipParts( chip ).field );

/**
 * One row's series name: its dimensions' values, ` · `-joined.
 *
 * @param row  The answer's row.
 * @param dims The dimensions, in name order.
 * @param at   Each dimension's column.
 * @return The name.
 */
const seriesName = ( row: unknown[], dims: string[], at: number[] ): string =>
	dims.map( ( dim, i ) => valueName( dim, row[ at[ i ] ] ) ).join( ' · ' );

/**
 * The axes the aggregate chart draws for the axes chosen. One server draws a
 * single bar, and a server filter draws that server against itself, so
 * neither can chart `server`: a first `server` axis falls back to
 * `status_class` and a second one falls away. The fallback is derived, never
 * written back over the choice, so a reply carrying one server before its
 * sibling reports does not strand the choice for the session; `serverNames`
 * null is a reply not yet landed, which is neither.
 *
 * @param arg Named arguments.
 * @return The axes drawn, and whether `server` is one it can draw.
 */
export const activeChart = ( {
	breakdown,
	thenBy,
	serverFilter,
	serverNames,
}: ChartAxes & {
	/** Server scope; '' means every server. */
	serverFilter: string;
	/** The servers the overview names, or null before it answers. */
	serverNames: string[] | null;
} ): ChartAxes & { canBreakDownByServer: boolean } => {
	const canBreakDownByServer =
		! serverFilter && ( serverNames === null || serverNames.length >= 2 );
	const fallsBack = ( axis: string ) =>
		'server' === axis && ! canBreakDownByServer;
	return {
		breakdown: fallsBack( breakdown ) ? 'status_class' : breakdown,
		thenBy: fallsBack( thenBy ) ? '' : thenBy,
		canBreakDownByServer,
	};
};

/**
 * A Then by under a Breakdown: none where it repeats the Breakdown, which
 * adds no dimension. Every chart's question, its pickers and the `then`
 * and `url_then` parses read it.
 *
 * @param breakdown The Breakdown.
 * @param then      The Then by.
 * @return The Then by kept.
 */
export const thenUnder = ( breakdown: string, then: string ): string =>
	then === breakdown ? '' : then;

/**
 * A Breakdown picker's setter: it writes the Breakdown, and clears a Then by
 * the new Breakdown repeats in the same event, before any chart asks again.
 *
 * @param writeBreakdown Writes the Breakdown.
 * @param writeThen      Writes the Then by.
 * @param then           The Then by held.
 * @return The setter.
 */
export const breakdownSetter =
	(
		writeBreakdown: ( next: string ) => void,
		writeThen: ( next: string ) => void,
		then: string
	): ( ( next: string ) => void ) =>
	( next ) => {
		writeBreakdown( next );
		if ( thenUnder( next, then ) !== then ) {
			writeThen( '' );
		}
	};

/**
 * The dimensions a chart breaks down by: its first, and its second where one
 * is chosen and differs from the first.
 *
 * @param chart The chart's dimensions.
 * @return One or two field names.
 */
export const chartDims = ( { breakdown, thenBy }: ChartAxes ): string[] => {
	const then = thenUnder( breakdown, thenBy );
	return then ? [ breakdown, then ] : [ breakdown ];
};

/**
 * Decode a `query` answer grouped by `bucket` and `dims` into one series per
 * tuple of `dims`, checking the shape once. An answer that breaks it anywhere
 * is refused whole, so a caller draws its empty state rather than a series
 * with holes it cannot see.
 *
 * @param answer   The `query` answer: `{ columns, rows }`.
 * @param dims     The non-time fields it groups by.
 * @param measures The measures each series reads.
 * @return `names` in the order the answer ranked them, and
 *         `byBucket[ bucket ][ name ]` one row's measures by name; null for a
 *         malformed answer.
 */
export const decodeRows = (
	answer: { columns?: unknown; rows?: unknown } | null,
	dims: string[],
	measures: string[]
): {
	/** The series, in the order the answer ranked them. */
	names: string[];
	/** Each bucket's row of the series' measures. */
	byBucket: ByBucket;
} | null => {
	const columns = answer?.columns;
	const rows = answer?.rows;
	if ( ! Array.isArray( columns ) || ! Array.isArray( rows ) ) {
		return null;
	}
	const bucketAt = columns.indexOf( 'bucket' );
	const dimAt = dims.map( ( dim ) => columns.indexOf( dim ) );
	const measureAt = measures.map( ( measure ) => columns.indexOf( measure ) );
	if ( [ bucketAt, ...dimAt, ...measureAt ].includes( -1 ) ) {
		return null;
	}
	const names: string[] = [];
	const byBucket: ByBucket = {};
	for ( const row of rows ) {
		if (
			! Array.isArray( row ) ||
			columns.length !== row.length ||
			! /^\d{4}(-\d{2}){4}$/.test( row[ bucketAt ] ) ||
			! measureAt.every( ( at ) => Number.isFinite( row[ at ] ) )
		) {
			return null;
		}
		const name = seriesName( row, dims, dimAt );
		if ( ! names.includes( name ) ) {
			names.push( name );
		}
		byBucket[ row[ bucketAt ] ] = {
			...byBucket[ row[ bucketAt ] ],
			[ name ]: Object.fromEntries(
				measures.map( ( measure, i ) => [
					measure,
					row[ measureAt[ i ] ],
				] )
			),
		};
	}
	return { names, byBucket };
};

/**
 * True when a decoded answer holds a series to draw.
 *
 * @param decoded A `decodeRows()` result.
 * @return True when it names at least one series.
 */
export const hasRows = ( decoded: { names: string[] } | null ): boolean =>
	null !== decoded && decoded.names.length > 0;

/**
 * The buckets a `query` answer read, as its echoed selection names them:
 * the axis its series are drawn over. The server held that selection to its
 * window before it answered, so the echo is read whole, however long.
 *
 * @param answer A `query` answer, or null.
 * @return Bucket keys, newest first; null before an answer.
 */
export const answerSlots = (
	answer: { filters: { bucket: string } } | null
): string[] | null =>
	answer ? bucketsOf( answer.filters.bucket, Infinity ).reverse() : null;

/**
 * Whether a chart's answer ranked more series than it holds.
 *
 * @param decoded The chart's decoded answer.
 * @param groups  The tuples its selection holds.
 * @return True when the top left some series out.
 */
export const leavesSeriesOut = (
	decoded: { names: string[] } | null,
	groups: number | null
): boolean =>
	null !== decoded &&
	null !== groups &&
	hasRows( decoded ) &&
	groups > decoded.names.length;
