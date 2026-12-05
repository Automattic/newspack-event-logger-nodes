/**
 * The time-breakdown panel: a request's `profiles{}` drawn as a proportional
 * summary bar over a table of categories ranked by time, either of which
 * opens a category to the origins that raised it.
 *
 * One component serves two shapes. A single request supplies its own record,
 * and the request window's profile block and `CurrentRequestTab` mount
 * `RequestProfile` directly. The two averaged views — the Overview card and the URL modal — go
 * through `ProfileWithCaption`, which captions the same panel with how many
 * requests the average covers.
 */

import { useState, useMemo, useId, Fragment } from '@wordpress/element';
import { __, _n, sprintf } from '@wordpress/i18n';

import {
	formatDuration,
	phosphorColor,
} from '@newspack-nodes/shared/utils/formatUtils';
import { chartColor } from '@newspack-nodes/shared/hooks/useTimeChart';

import SortHeaderButton, { useColumnSort } from './components/SortHeaderButton';
import './styles/request-profile.scss';

/**
 * Rows a ranked table draws before it truncates; the rest wait behind the
 * Show-more button. The summary bar above is never truncated, so a row held
 * back from the table still has a segment.
 */
const DEFAULT_VISIBLE_COUNT = 10;

/**
 * Slowest origins drawn inside an expanded category; the rest are counted.
 */
const VISIBLE_ENTRY_COUNT = 10;

/** An origin breakdown, keyed by origin; PHP sends an empty one as `[]`. */
type Entries = Record< string, number[] > | [];

/** One category of a profile: its time, its count, and its origins. */
interface CategoryProfile {
	time: number | null;
	count: number | null;
	entries: Entries;
}

/** A request's or an average's profile, by category name; none is `[]`. */
export type Profiles = Record< string, CategoryProfile > | [];

/** A category as the table lists it: named, its absent figures read as 0. */
interface ProfileRow {
	state: string;
	time: number;
	count: number;
	entries: Entries;
}

/**
 * Test whether a profile category names one wrapped listener rather than a
 * span of its own. `App\Core::wrap_callbacks()` mints those as
 * `<callable> @N` for priority N, and a listener's time is already inside the
 * hook that dispatched it, so counting one into Total Profiled or giving it a
 * segment of the summary bar bills the same work twice.
 *
 * @param state Category name.
 * @return True when the name ends in the ` @N` priority suffix, N signed.
 */
const isCallbackCategory = ( state: string ): boolean =>
	/ @-?\d+$/.test( state );

/**
 * Test whether a category OVERLAYS time the others already count, as
 * `Flame_Tree::is_overlay_span()` reads it: a wrapped listener, whose time is
 * its hook's, or a Query Monitor timer (`qm`), laid over whatever it timed.
 * Neither joins Total Profiled nor takes a segment of the bar, or the bar's
 * segments would no longer tile the time measured.
 *
 * @param state Category name.
 * @return True for a listener or a Query Monitor timer.
 */
const isOverlayCategory = ( state: string ): boolean =>
	isCallbackCategory( state ) || 'qm' === state.split( ': ' )[ 0 ];

/**
 * The breakdown of one expanded category by the code that raised it: the
 * slowest origins by time, then a count of what was left out.
 *
 * An origin is the `Class::method` frame `App\Core` records as a span's `l`
 * label, so a hook fired from four places splits into four rows rather than
 * one total. An empty origin renders as "(anonymous)".
 *
 * Counts are rounded because the averaged views divide their sums by the
 * request count before sending them, which lands most origins on a fraction.
 *
 * @param props Component props.
 * @return The nested breakdown table.
 */
function ProfileEntries( {
	entries,
	category,
}: {
	/**
	 * Per-origin `[ time, count ]`, keyed by origin; the averaged shape
	 * appends a sample count this table ignores.
	 */
	entries: Entries;
	/** The category it breaks down, which names the table. */
	category: string;
} ) {
	const hiddenCount = Object.keys( entries ).length - VISIBLE_ENTRY_COUNT;

	return (
		<table
			className="newspack-nodes-table newspack-nodes-table--undivided event-logger-profile-entries"
			aria-label={ sprintf(
				// translators: %s: the category the origins break down.
				__( '%s by origin', 'newspack-event-logger-nodes' ),
				category
			) }
		>
			<tbody>
				{ Object.entries( entries )
					.sort( ( a, b ) => b[ 1 ][ 0 ] - a[ 1 ][ 0 ] )
					.slice( 0, VISIBLE_ENTRY_COUNT )
					.map( ( [ name, [ time, count ] ] ) => (
						<tr key={ name }>
							<td
								className="event-logger-profile-entries__name"
								title={ name }
							>
								{ name ||
									__(
										'(anonymous)',
										'newspack-event-logger-nodes'
									) }
							</td>
							<td className="newspack-nodes-table__terminal-data event-logger-profile-entries__time">
								{ formatDuration( time ) }
							</td>
							<td className="newspack-nodes-table__terminal-data event-logger-profile-entries__count">
								×{ Math.round( count ) }
							</td>
						</tr>
					) ) }
				{ hiddenCount > 0 && (
					<tr>
						<td
							colSpan={ 3 }
							className="newspack-nodes-status event-logger-profile-entries__more"
						>
							{ sprintf(
								// translators: %d: number of additional entries not shown.
								__(
									'… and %d more',
									'newspack-event-logger-nodes'
								),
								hiddenCount
							) }
						</td>
					</tr>
				) }
			</tbody>
		</table>
	);
}

/**
 * A profile's categories as its table lists them: longest first, leaving out
 * one that took no time and made no call.
 *
 * @param profiles Category name to `{ time, count, entries }`.
 * @return The rows.
 */
const sortProfiles = ( profiles: Profiles | null ): ProfileRow[] => {
	if ( ! profiles || typeof profiles !== 'object' ) {
		return [];
	}
	return Object.entries( profiles )
		.map( ( [ state, data ] ) => ( {
			state,
			count: data.count || 0,
			time: data.time || 0,
			entries: data.entries || {},
		} ) )
		.filter( ( p ) => p.time > 0 || p.count > 0 )
		.sort( ( a, b ) => b.time - a.time );
};

/**
 * The order the Time Breakdown hands out its colours in: the bar's segments
 * longest first, then the rows with no segment, longest first. Neighbouring
 * segments take neighbouring chart slots, which the palette keeps apart, and
 * a flame graph beside the breakdown gives each category the same CRT green.
 *
 * @param profiles Category name to `{ time, count, entries }`.
 * @return Category names.
 */
export const profileOrder = ( profiles: Profiles | null ): string[] => {
	const states = sortProfiles( profiles ).map( ( p ) => p.state );
	return [
		...states.filter( ( state ) => ! isOverlayCategory( state ) ),
		...states.filter( isOverlayCategory ),
	];
};

/**
 * One request's Total Profiled: its category times summed, the overlays left
 * out, since their time already sits inside the spans they ran in.
 *
 * @param profiles Category name to `{ time, count, entries }`.
 * @return Milliseconds.
 */
export const profiledTotal = ( profiles: Profiles | null ): number =>
	sortProfiles( profiles )
		.filter( ( p ) => ! isOverlayCategory( p.state ) )
		.reduce( ( sum, p ) => sum + p.time, 0 );

/**
 * A row of segments, each as wide as its share, coloured by its caller.
 *
 * A segment that takes `onSelect` is a button, reached by click, Enter or
 * Space. A bar with no such segment only pictures numbers its table also
 * carries, so it is hidden from a screen reader.
 *
 * @param props Component props.
 * @return The bar.
 */
export function ShareBar( {
	segments,
}: {
	/** Segments in drawing order; `share` is a percentage. */
	segments: Array< {
		key: string;
		share: number;
		title: string;
		fill: string;
		onSelect?: () => void;
	} >;
} ) {
	const decorative = segments.every( ( { onSelect } ) => ! onSelect );
	return (
		<div
			className="event-logger-profile-bar"
			aria-hidden={ decorative ? 'true' : undefined }
		>
			{ segments.map( ( { key, share, title, fill, onSelect } ) =>
				onSelect ? (
					<div
						key={ key }
						role="button"
						tabIndex={ 0 }
						title={ title }
						style={ {
							width: `${ share }%`,
							background: fill,
							cursor: 'pointer',
						} }
						onClick={ onSelect }
						onKeyDown={ ( e ) => {
							if ( e.key === 'Enter' || e.key === ' ' ) {
								e.preventDefault();
								onSelect();
							}
						} }
					/>
				) : (
					<div
						key={ key }
						title={ title }
						style={ { width: `${ share }%`, background: fill } }
					/>
				)
			) }
		</div>
	);
}

/**
 * A ranked table's first `DEFAULT_VISIBLE_COUNT` rows, and a toggle to the
 * rest; `ShowMoreRow` draws the toggle.
 *
 * @param rows The table's rows, in drawing order.
 * @return The rows to draw, how many wait behind the toggle, and its state.
 */
export function useShowMore< T >( rows: T[] ): {
	visible: T[];
	hidden: number;
	showAll: boolean;
	toggle: () => void;
} {
	const [ showAll, setShowAll ] = useState( false );
	const hidden = Math.max( 0, rows.length - DEFAULT_VISIBLE_COUNT );
	return {
		visible: showAll ? rows : rows.slice( 0, DEFAULT_VISIBLE_COUNT ),
		hidden,
		showAll,
		toggle: () => setShowAll( ! showAll ),
	};
}

/**
 * The table row that toggles a `useShowMore()` table; nothing when the
 * table holds back no row.
 *
 * @param props Component props.
 * @return The row.
 */
export function ShowMoreRow( {
	more,
	label,
	colSpan,
}: {
	/** The table's `useShowMore()`. */
	more: ReturnType< typeof useShowMore >;
	/** Already-translated "Show N more" text, read while rows are held back. */
	label: string;
	/** The table's column count. */
	colSpan: number;
} ) {
	if ( 0 === more.hidden ) {
		return null;
	}
	return (
		<tr>
			<td colSpan={ colSpan } style={ { textAlign: 'center' } }>
				<button
					type="button"
					className="button-link event-logger-profile-expansion"
					onClick={ more.toggle }
				>
					{ more.showAll
						? __( 'Show less', 'newspack-event-logger-nodes' )
						: label }
				</button>
			</td>
		</tr>
	);
}

/**
 * The time breakdown for one request, or for an average of many.
 *
 * Every percentage divides by `totalMs`, the wall clock, rather than by the
 * profiled total. The bar's unfilled remainder is therefore the uninstrumented
 * time, and the footer reads as how much of the request the logger saw.
 *
 * A category's time is exclusive of its children, `Request_Builder_Node`
 * having subtracted each closing span from its ancestors, so the segments
 * tile rather than nest and Total Profiled is a plain sum. The overlays —
 * wrapped listeners and Query Monitor timers — are what that sum and that
 * bar leave out, their time being already inside the spans they ran in. They
 * keep their table rows, which is where a hook's slowest callback is found,
 * so the percentage column does not add up
 * to the footer's. With no wall clock measured every share reads `—`.
 *
 * @param props Component props.
 * @return The panel, or null when every category carries zero time and zero count.
 */
export default function RequestProfile( {
	profiles,
	totalMs,
	totalProfiledTime,
	title = __( 'Time Breakdown', 'newspack-event-logger-nodes' ),
	labelledBy,
	totaled = true,
}: {
	/** Per-category `{ count, time, entries }`, keyed by category name. */
	profiles: Profiles | null;
	/**
	 * Wall-clock duration in ms — the denominator for every percentage; null
	 * or 0 where unmeasured.
	 */
	totalMs: number | null;
	/**
	 * Profiled total the averaged views compute server-side, null where
	 * unmeasured; summed from the non-listener categories when omitted.
	 */
	totalProfiledTime?: number | null;
	/**
	 * Heading text, or null to omit the heading; defaults to "Time
	 * Breakdown".
	 */
	title?: string | null;
	/**
	 * Id of the heading that names the table when `title` is null and a
	 * wrapper carries it.
	 */
	labelledBy?: string;
	/**
	 * False to leave the Total Profiled row to a table below that closes for
	 * both.
	 */
	totaled?: boolean;
} ) {
	const headingId = useId();
	const [ expandedState, setExpandedState ] = useState< string | null >(
		null
	);

	const sortedProfiles = useMemo(
		() => sortProfiles( profiles ),
		[ profiles ]
	);

	// Use the pre-calculated total (aggregated) or sum it (single request).
	const profiledTime = useMemo(
		() =>
			totalProfiledTime !== undefined
				? totalProfiledTime
				: profiledTotal( profiles ),
		[ profiles, totalProfiledTime ]
	);

	const { sorted, dirOf, onSort } = useColumnSort( 'time' );

	// Colours follow the bar, so a sorted row keeps its segment's.
	const colourOf = useMemo(
		() =>
			new Map(
				profileOrder( profiles ).map( ( state, index ) => [
					state,
					phosphorColor( index, chartColor( index ) ),
				] )
			),
		[ profiles ]
	);

	const tableRows = sorted( sortedProfiles, ( row, field ) =>
		'category' === field
			? row.state
			: row[ 'count' === field ? 'count' : 'time' ]
	);
	const more = useShowMore( tableRows );

	if ( sortedProfiles.length === 0 ) {
		return null;
	}

	// A share of the wall clock, or null where nothing was measured.
	const shareOf = ( time: number | null ): number | null =>
		null !== totalMs && totalMs > 0 && null !== time
			? ( time / totalMs ) * 100
			: null;
	const shareText = ( share: number | null ) =>
		null === share ? '—' : `${ share.toFixed( 1 ) }%`;

	const toggleExpand = ( state: string ) => {
		setExpandedState( expandedState === state ? null : state );
	};
	const colourFor = ( state: string ): string => {
		const colour = colourOf.get( state );
		if ( undefined === colour ) {
			throw new Error( 'RequestProfile: a category has no colour' );
		}
		return colour;
	};

	return (
		<div className="event-logger-request-profile">
			{ title && (
				<h3 id={ headingId } className="newspack-nodes-section-heading">
					{ title }
				</h3>
			) }

			<ShareBar
				segments={ sortedProfiles.flatMap( ( { state, time } ) => {
					if ( isOverlayCategory( state ) ) {
						return [];
					}
					const share = shareOf( time );
					return [
						{
							key: state,
							share: share ?? 0,
							title: `${ state }: ${ formatDuration(
								time
							) } (${ shareText( share ) })`,
							fill: colourFor( state ),
							onSelect: () => toggleExpand( state ),
						},
					];
				} ) }
			/>

			<table
				className="newspack-nodes-table newspack-nodes-table--undivided"
				aria-labelledby={ title ? headingId : labelledBy }
			>
				<thead>
					<tr className="newspack-nodes-table__header">
						{ [
							[
								'category',
								__( 'Category', 'newspack-event-logger-nodes' ),
							],
							[
								'time',
								__( 'Time', 'newspack-event-logger-nodes' ),
							],
							[
								'share',
								__(
									'% of Total',
									'newspack-event-logger-nodes'
								),
							],
							[
								'count',
								__( 'Count', 'newspack-event-logger-nodes' ),
							],
						].map( ( [ field, label ] ) => (
							<th scope="col" key={ field }>
								<SortHeaderButton
									field={ field }
									label={ label }
									dir={ dirOf( field ) }
									variant={
										'category' === field ? '' : 'numeric'
									}
									onSort={ onSort }
								/>
							</th>
						) ) }
					</tr>
				</thead>
				<tbody>
					{ more.visible.map( ( { state, count, time, entries } ) => {
						const share = shareOf( time );
						const hasEntries = Object.keys( entries ).length > 0;
						const isExpanded = expandedState === state;

						return (
							<Fragment key={ state }>
								<tr
									data-ask={
										isCallbackCategory( state )
											? undefined
											: `category:${ state }`
									}
									style={ {
										cursor: hasEntries
											? 'pointer'
											: 'default',
									} }
									onClick={ () =>
										hasEntries && toggleExpand( state )
									}
								>
									<td>
										<span
											className="event-logger-profile-swatch"
											style={ {
												background:
													colourOf.get( state ),
											} }
										/>
										{ state }
										{ hasEntries && (
											<span
												className="newspack-nodes-status"
												style={ {
													marginLeft: '6px',
												} }
											>
												{ isExpanded ? '▼' : '▶' }
											</span>
										) }
									</td>
									<td className="newspack-nodes-table__terminal-data">
										{ formatDuration( time ) }
									</td>
									<td className="newspack-nodes-table__terminal-data">
										{ shareText( share ) }
									</td>
									<td className="newspack-nodes-table__terminal-data">
										{ Math.round( count ) }
									</td>
								</tr>
								{ isExpanded && hasEntries && (
									<tr className="newspack-nodes-table__details">
										<td colSpan={ 4 }>
											<ProfileEntries
												entries={ entries }
												category={ state }
											/>
										</td>
									</tr>
								) }
							</Fragment>
						);
					} ) }
					<ShowMoreRow
						more={ more }
						colSpan={ 4 }
						label={ sprintf(
							// translators: %d: number of additional categories that can be shown.
							_n(
								'Show %d more category',
								'Show %d more categories',
								more.hidden,
								'newspack-event-logger-nodes'
							),
							more.hidden
						) }
					/>
				</tbody>
				{ totaled && (
					<tfoot>
						<tr className="newspack-nodes-table__summary">
							<td>
								{ __(
									'Total Profiled',
									'newspack-event-logger-nodes'
								) }
							</td>
							<td className="newspack-nodes-table__terminal-data">
								{ null === profiledTime
									? '—'
									: formatDuration( profiledTime ) }
							</td>
							<td className="newspack-nodes-table__terminal-data">
								{ shareText( shareOf( profiledTime ) ) }
							</td>
							<td />
						</tr>
					</tfoot>
				) }
			</table>
		</div>
	);
}

/**
 * Averaged profile breakdown over the caption naming how many requests it
 * averages — and, under a server filter, which server they ran on.
 *
 * The caption is the panel's own wording, so both plural forms live here as
 * literal `_n()` calls the `serverName` prop selects between. The caller
 * supplies the heading, because only the caller knows what its scope is called; giving
 * one replaces the profile's built-in title rather than stacking on it.
 *
 * @param props Component props.
 * @return Rendered panel.
 */
export function ProfileWithCaption( {
	profiles,
	totalMs,
	totalProfiledTime,
	count = 0,
	heading = null,
	serverName = '',
}: {
	/**
	 * Per-category `{ count, time, entries }`, already averaged over `count`
	 * requests.
	 */
	profiles: Profiles | null;
	/**
	 * Average wall-clock duration in ms — the denominator for every
	 * percentage; null or 0 where unmeasured.
	 */
	totalMs: number | null;
	/**
	 * Profiled total computed server-side, null where unmeasured; summed from
	 * `profiles` when omitted.
	 */
	totalProfiledTime?: number | null;
	/** Requests the average covers. */
	count?: number;
	/** Already-translated heading; omitted leaves the profile's own title. */
	heading?: string | null;
	/** Server the breakdown is scoped to; '' captions it site-wide. */
	serverName?: string;
} ) {
	const headingId = useId();
	return (
		<div className="event-logger-request-profile">
			{ heading && (
				<h3 id={ headingId } className="newspack-nodes-section-heading">
					{ heading }
				</h3>
			) }
			<RequestProfile
				profiles={ profiles }
				totalMs={ totalMs }
				totalProfiledTime={ totalProfiledTime }
				title={ heading ? null : undefined }
				labelledBy={ heading ? headingId : undefined }
			/>
			<p
				className="newspack-nodes-status"
				style={ { fontSize: '12px', marginTop: '8px' } }
			>
				{ averageCaption( count, serverName ) }
			</p>
		</div>
	);
}

/**
 * How many requests an averaged breakdown covers, and on which server.
 *
 * @param count      Requests the average covers.
 * @param serverName Server it is scoped to; '' captions it site-wide.
 * @return The caption.
 */
export function averageCaption( count: number, serverName: string ): string {
	return serverName
		? sprintf(
				// translators: 1: number of requests, 2: the server name.
				_n(
					'Average breakdown across %1$d request on %2$s',
					'Average breakdown across %1$d requests on %2$s',
					count,
					'newspack-event-logger-nodes'
				),
				count,
				serverName
		  )
		: sprintf(
				// translators: %d: number of requests.
				_n(
					'Average breakdown across %d request',
					'Average breakdown across %d requests',
					count,
					'newspack-event-logger-nodes'
				),
				count
		  );
}
