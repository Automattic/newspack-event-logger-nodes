/**
 * Response Time Chart
 *
 * D3 scatter plot of individual request response times, mounted by the
 * overview dashboard's URL detail view. One dot per request on a continuous
 * time axis — not the slot-bucketed series its `AreaTimeChart` siblings draw —
 * colored by HTTP status class and clickable to open that request; a monotone
 * trend line and a dashed mean line sit behind them, and the legend beside
 * the plot lists the status classes present. Picking a class there
 * keeps its dots alone on the plot, trend and mean recomputed over them. On
 * a narrow screen (`useNarrow`) the legend folds below the plot, as the
 * shared `AreaTimeChart`'s does.
 *
 * D3 owns this SVG subtree, not React: `useTimeChart` calls the render
 * function on mount, on data change and on container resize, and it redraws
 * from an emptied container each time. Every DOM write belongs inside that
 * function — React never reconciles anything below the container.
 */

import { useCallback, useEffect, useRef, useMemo } from '@wordpress/element';
import { __, sprintf } from '@wordpress/i18n';
import * as d3 from 'd3';
import {
	drawAxes,
	openFrame,
	useTimeChart,
} from '@newspack-nodes/shared/hooks/useTimeChart';
import type { ChartRefs } from '@newspack-nodes/shared/hooks/useTimeChart';
import ChartLegend from '@newspack-nodes/shared/components/ChartLegend';
import useNarrow from '@newspack-nodes/shared/hooks/useNarrow';
import { useSeriesSelection } from '@newspack-nodes/shared/hooks/useSeriesSelection';
import {
	getStatusCategory,
	getStatusColor,
	phosphorColor,
	STATUS_COLORS,
} from '@newspack-nodes/shared/utils/formatUtils';
import { axisDuration } from '@newspack-nodes/shared/utils/axis-ticks';

/**
 * Each status class's place in CRT's greens: the four classes brighten with
 * severity, each pair at least 1.3 apart in lightness, and unknown takes the
 * green furthest from all four, since the set holds no fifth place 1.3
 * from every one of them.
 *
 * @testonly Exported for its test; the chart below is the only production reader.
 */
export const STATUS_PLACE = {
	'2xx': 5,
	'3xx': 1,
	'4xx': 7,
	'5xx': 2,
	unknown: 0,
};

/** The trend line's place in CRT's greens; a line, so its shape sets it apart. */
const TREND_PLACE = 4;

/** The mean line's and its label's place in CRT's greens. */
const MEAN_PLACE = 3;

/**
 * Total SVG height in pixels. Only the width responds to resize.
 */
const CHART_HEIGHT = 250;

/** A status class, as `getStatusCategory()` names it. */
type StatusClass = ReturnType< typeof getStatusCategory >;

/** The classes the legend can carry, in its order. */
const LEGEND_CLASSES: StatusClass[] = [ '2xx', '3xx', '4xx', '5xx' ];

/** One request as the chart plots it. */
interface ResponsePoint {
	time: Date;
	duration: number;
	rid: string;
	status: number;
	klass: StatusClass;
}

/** One request row as the chart reads it. */
interface ResponseRow {
	rid: string;
	timestamp?: number;
	duration_ms?: number | null;
	status_code?: number | null;
	error_status?: string | null;
}

/**
 * Response Time Chart component.
 *
 * Renders null while `requests` is empty; the render function draws as soon as
 * data arrives, so mounting it empty is fine.
 *
 * @param props Component props.
 * @return The chart, or null without data.
 */
export default function ResponseTimeChart( {
	requests,
	onRequestClick,
}: {
	/**
	 * Request rows: { rid, timestamp (seconds), duration_ms, status_code,
	 * error_status }.
	 */
	requests: ResponseRow[];
	/** Called with the clicked dot's rid. */
	onRequestClick: ( rid: string ) => void;
} ) {
	const onRequestClickRef = useRef( onRequestClick );

	// Ref-held so a new callback never re-runs the render.
	useEffect( () => {
		onRequestClickRef.current = onRequestClick;
	}, [ onRequestClick ] );

	/**
	 * Plottable points, ascending by time.
	 *
	 * A request needs both a timestamp and a duration to place a dot; `dump_url`
	 * sends a null duration where nothing was measured (decision 24), so a
	 * timeout's eviction wait never reaches the mean or the trend.
	 * Timestamps arrive in seconds and become `Date` objects for the time
	 * scale.
	 */
	const allPoints = useMemo( (): ResponsePoint[] => {
		if ( ! requests || requests.length === 0 ) {
			return [];
		}
		return requests
			.flatMap( ( r ): ResponsePoint[] => {
				const { timestamp, duration_ms: duration } = r;
				if ( ! timestamp || 'number' !== typeof duration ) {
					return [];
				}
				return [
					{
						time: new Date( timestamp * 1000 ),
						duration,
						rid: r.rid,
						status: r.status_code || 0,
						klass: getStatusCategory( r.status_code || 0 ),
					},
				];
			} )
			.sort( ( a, b ) => a.time.getTime() - b.time.getTime() );
	}, [ requests ] );

	// The four classes only; a status-less dot is grey and unlegended.
	const legendItems = useMemo( () => {
		const present = new Set( allPoints.map( ( d ) => d.klass ) );
		return LEGEND_CLASSES.filter( ( key ) => present.has( key ) ).map(
			( key ) => ( {
				color: phosphorColor(
					STATUS_PLACE[ key ],
					STATUS_COLORS[ key ]
				),
				label: key,
			} )
		);
	}, [ allPoints ] );
	const labels = useMemo(
		() => legendItems.map( ( i ) => i.label ),
		[ legendItems ]
	);
	const { selected, onSelect, isShown } = useSeriesSelection( labels );
	const chartData = useMemo(
		() => allPoints.filter( ( d ) => isShown( d.klass ) ),
		[ allPoints, isShown ]
	);

	/**
	 * Draw every mark, into the container `useTimeChart` hands back.
	 *
	 * Draw order is stacking order: the trend line and the mean line go down
	 * first, the dots last, so nothing is painted over a dot's hover and
	 * click target.
	 *
	 * Neither guard duplicates the component's own empty check. `useTimeChart`
	 * renders on mount whether or not the component drew a container, so an
	 * empty `requests` reaches this function with nothing to draw into; and a
	 * `requests` array whose entries all lack a timestamp or a duration mounts
	 * the container and still leaves no point to plot, where `d3.extent` and
	 * `d3.max` have no domain to give.
	 *
	 * @param params Refs from `useTimeChart`; this draws into `containerRef`.
	 */
	const renderFn = useCallback(
		( { containerRef }: ChartRefs ) => {
			if ( ! containerRef.current || 0 === chartData.length ) {
				return;
			}

			const { g, innerW, innerH } = openFrame(
				containerRef.current,
				CHART_HEIGHT
			);

			const [ first, last ] = d3.extent( chartData, ( d ) => d.time );
			const peak = d3.max( chartData, ( d ) => d.duration );
			const avgDuration = d3.mean( chartData, ( d ) => d.duration );
			if (
				undefined === first ||
				undefined === last ||
				undefined === peak ||
				undefined === avgDuration
			) {
				throw new Error( 'ResponseTimeChart: points missing' );
			}
			const x = d3
				.scaleTime()
				.domain( [ first, last ] )
				.range( [ 0, innerW ] );
			const y = d3
				.scaleLinear()
				.domain( [ 0, peak * 1.1 ] )
				.range( [ innerH, 0 ] );

			// @longform Built from the domain, so the whole plot reads in one
			// unit — milliseconds on a fast request, seconds on a slow one.
			// The average line's label uses it too: ticks in seconds beside an
			// `avg:` in milliseconds is the chart disagreeing with itself.
			const formatDurationTick = axisDuration( peak );

			drawAxes( g, {
				x,
				y,
				innerH,
				tickCount: chartData.length,
				yFormat: formatDurationTick,
				yLabel: __( 'Response Time', 'newspack-event-logger-nodes' ),
			} );

			if ( chartData.length > 1 ) {
				g.append( 'path' )
					.datum( chartData )
					.attr( 'fill', 'none' )
					.style(
						'stroke',
						phosphorColor( TREND_PLACE, 'var(--chart-1)' )
					)
					.attr( 'stroke-width', 1.5 )
					.attr( 'stroke-opacity', 0.5 )
					// Hit tests stroke the curve; the dots own the pointer.
					.attr( 'pointer-events', 'none' )
					.attr(
						'd',
						d3
							.line< ResponsePoint >()
							.x( ( d ) => x( d.time ) )
							.y( ( d ) => y( d.duration ) )
							.curve( d3.curveMonotoneX )
					);
			}

			g.append( 'line' )
				.attr( 'x1', 0 )
				.attr( 'x2', innerW )
				.attr( 'y1', y( avgDuration ) )
				.attr( 'y2', y( avgDuration ) )
				.style( 'stroke', phosphorColor( MEAN_PLACE, 'var(--oxide)' ) )
				.attr( 'stroke-width', 1 )
				.attr( 'stroke-dasharray', '5,5' );
			g.append( 'text' )
				.attr( 'x', innerW - 5 )
				.attr( 'y', y( avgDuration ) - 5 )
				.attr( 'text-anchor', 'end' )
				.style( 'font-size', 'var(--np-text-2xs)' )
				.style(
					'fill',
					phosphorColor( MEAN_PLACE, 'var(--oxide-text)' )
				)
				.text(
					sprintf(
						// translators: %s: average response time, e.g. 68ms or 130s.
						__( 'avg: %s', 'newspack-event-logger-nodes' ),
						formatDurationTick( avgDuration )
					)
				);

			g.append( 'g' )
				.selectAll( 'circle' )
				.data( chartData )
				.join( 'circle' )
				.attr( 'r', 5 )
				.attr( 'cx', ( d ) => x( d.time ) )
				.attr( 'cy', ( d ) => y( d.duration ) )
				.style( 'fill', ( d ) =>
					phosphorColor(
						STATUS_PLACE[ d.klass ],
						getStatusColor( d.status )
					)
				)
				// A ring of the paper keeps overlapping dots apart.
				.style( 'stroke', 'var(--paper, #fff)' )
				.attr( 'stroke-width', 1 )
				.style( 'cursor', 'pointer' )
				.on( 'mouseover', function () {
					d3.select( this ).attr( 'r', 7 ).attr( 'opacity', 0.8 );
				} )
				.on( 'mouseout', function () {
					d3.select( this ).attr( 'r', 5 ).attr( 'opacity', 1 );
				} )
				.on( 'click', ( _, d ) => {
					if ( onRequestClickRef.current && d.rid ) {
						onRequestClickRef.current( d.rid );
					}
				} )
				.append( 'title' )
				.text( ( d ) =>
					[
						d.time.toLocaleString(),
						sprintf(
							// translators: %s: HTTP status code.
							__( 'Status: %s', 'newspack-event-logger-nodes' ),
							d.status
								? String( d.status )
								: __( 'N/A', 'newspack-event-logger-nodes' )
						),
						sprintf(
							// translators: %d: duration in milliseconds.
							__(
								'Duration: %dms',
								'newspack-event-logger-nodes'
							),
							Math.round( d.duration )
						),
						__(
							'Click to view details',
							'newspack-event-logger-nodes'
						),
					].join( '\n' )
				);
		},
		[ chartData ]
	);

	const { containerRef } = useTimeChart( renderFn );
	const narrow = useNarrow();

	if ( ! requests || requests.length === 0 ) {
		return null;
	}

	return (
		<div className="event-logger-response-chart">
			<h3 className="newspack-nodes-section-heading">
				{ __(
					'Response Times (Recent Requests)',
					'newspack-event-logger-nodes'
				) }
			</h3>
			<div
				className={ `newspack-nodes-chart__row${
					narrow ? ' is-narrow' : ''
				}` }
			>
				<div
					ref={ containerRef }
					className="newspack-nodes-chart__plot"
					style={ { minHeight: `${ CHART_HEIGHT }px` } }
				/>
				<ChartLegend
					items={ legendItems }
					selected={ selected }
					onSelect={ onSelect }
					height={ CHART_HEIGHT }
				/>
			</div>
		</div>
	);
}
