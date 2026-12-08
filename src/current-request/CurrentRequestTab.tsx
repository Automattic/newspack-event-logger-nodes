/**
 * Current-Request overlay tab (Debugbar/Telescope-toolbar pattern): a compact
 * summary of THE request the overlay is riding — duration, status, errors, peak
 * memory — and a deep link to the full performance trace. It does NOT duplicate
 * the dashboard; it summarizes in-page and links out for history.
 *
 * The page localizes `{ rid, perfUrl }` into
 * `window.NewspackEventLoggerNodes.currentRequest`; the summary, flame graph,
 * and profile breakdown are fetched from the `performance` CI's `dump_request`
 * command (by rid). The request, flame and stats builders process the firehose
 * asynchronously, so a just-loaded page has no request row for a beat — that's
 * the "still processing" state. There is no Refresh: the tab asks each tick
 * until the record and its flame land, so a button would only repeat an ask
 * the tick already makes.
 */

import { useState, useEffect, useMemo } from '@wordpress/element';
import { __ } from '@wordpress/i18n';
import { formatCommandArgs, useNodeField } from '@newspack-nodes/runtime';
import { isRecord } from '@newspack-nodes/runtime/guards';
import { isRequestDetail } from '../overview/requestDetail';
import { useBatchedPoll } from '@newspack-nodes/shared/hooks/useBatchedPoll';
import { isSliceViewNode } from '@newspack-nodes/shared/nodes/slice-view-node';
import { addSliceFetcher } from '@newspack-nodes/shared/helpers/addSliceFetcher';
import { views } from './nodes/register';
import RequestSummary from '../components/RequestSummary';
import { errorStatus } from '../components/errorStatus';
// Reuse the perf dashboard's trace + profile; its flame graph is lazy.
import RequestTrace, {
	FlameCutNote,
} from '../overview/components/RequestTrace';
import RequestProfile, { profileOrder } from '../overview/RequestProfile';
import FindingList from '../overview/components/FindingList';
import { egressPath } from '@newspack-nodes/shared/helpers/egressPath';
import { GROUPS } from '../overview/constants';

/** The view node's name: the poll fills it, `useNodeField` reads it. */
const VIEW = 'current-request:view';

/** Every router tick: the record lands the moment the worker writes it. */
const POLL_INTERVAL_MS = 1000;

/** Replies carrying the record the poll asks past for a flame lookup cut. */
const FLAME_RETRY_TICKS = 5;

/**
 * The tail of `Performance_CI_Node::stats_outage()`'s refusal: the stats rows
 * did not open, as on a site running no `stats-builder` topology, so a later
 * ask can never find the request by its row.
 */
const STATS_OUTAGE = 'the stats rows did not open';

/**
 * The page-injected anchor for THIS request.
 *
 * `Current_Request_Overlay::enqueue_inline_data()` writes it, and only on a
 * page that enqueued this bundle, so an empty object is a normal miss — as is
 * an empty `rid`, which is what an unlogged request leaves behind.
 *
 * @return The blob, or {}.
 */
function currentRequestData(): Partial< CurrentRequestData > {
	return (
		( typeof window !== 'undefined' &&
			window.NewspackEventLoggerNodes &&
			window.NewspackEventLoggerNodes.currentRequest ) ||
		{}
	);
}

/**
 * The overlay's "Request" tab.
 *
 * Five states, in the order they render: `idle` when the page localized no rid
 * (logging off, running as root, or no matching `log` rule), `loading` until
 * the poll graph mounts the view node, `outage` once `dump_request` answers
 * that the stats rows did not open, or answers a record of another shape,
 * either of which stops the asking, `processing`
 * until a request row names the record, and `found` once
 * `dump_request` answers with one.
 *
 * The load is desired state rather than an event: the tab POLLS for its own
 * record until one arrives, so a record written a second after the page
 * rendered — or a session refused and later renewed — converges on its own,
 * and the ask rides the same tick as everything else on the page.
 *
 * A found record then holds the poll open a few more ticks for `flame_data`.
 * The row trails its flame, because `Stats_Builder_Node` writes it only after
 * reading the flame, so the first found reply carries the flame unless
 * `MAX_SCAN_S` cut its lookup.
 *
 * @return The tab.
 */
export default function CurrentRequestTab() {
	const { rid = '', perfUrl = '' } = currentRequestData();

	// The record lives on the view node for as long as the tab is mounted.
	const model = useNodeField( VIEW, isSliceViewNode, 'view' );
	const answered = isRecord( model ) ? model : null;
	const error = 'string' === typeof answered?.error ? answered.error : null;
	const record = answered?.request ?? null;
	const request = useMemo(
		() => ( isRequestDetail( record ) ? record : null ),
		[ record ]
	);
	const flameData = request?.flame_data;
	const hasFlame = ( flameData?.children?.length ?? 0 ) > 0;
	const outage = ! request && error?.includes( STATS_OUTAGE ) ? error : null;
	const refusal =
		null !== record && ! request
			? __(
					'dump_request answered a record this dashboard does not read.',
					'newspack-event-logger-nodes'
			  )
			: outage;

	// @longform
	// The row trails its flame, so a reply that finds the request carries the
	// flame unless MAX_SCAN_S cut its lookup. Asking on past the record
	// delivers a cut trace without a reload, and the retry bound keeps an
	// unprofiled request from asking for one forever.
	const [ asksSinceFound, setAsksSinceFound ] = useState( 0 );
	useEffect( () => {
		if ( request ) {
			setAsksSinceFound( ( n ) => n + 1 );
		}
	}, [ model, request ] );

	// The breakdown's ranking, so the flame paints each category its green.
	const profiles = request?.profiles ?? null;
	const order = useMemo( () => profileOrder( profiles ), [ profiles ] );

	// @longform
	// The ask keeps going until the record exists, which serves both failure
	// modes at once: dump_request answers nothing until a request row names
	// the record, and a refused command answers the same way, so an expired
	// session recovers on the same retry a slow write does. Settling PAUSES
	// rather than disabling: `enabled` tears the graph down, taking the view
	// node that owns the answer with it.
	useBatchedPoll( {
		build: ( { interpreter, tee } ) =>
			addSliceFetcher( interpreter, {
				fetcher: 'current-request:fetch',
				receiver: 'current-request:in',
				command: 'dump_request',
				argsFn: () => formatCommandArgs( [ rid ] ),
				view: VIEW,
				viewClass: views.CurrentRequestView,
				tee,
				target: egressPath( GROUPS.currentRequest, 'performance' ),
			} ),
		timerName: 'current-request:timer',
		teeName: 'current-request:tee',
		enabled: Boolean( rid ),
		paused:
			hasFlame || asksSinceFound > FLAME_RETRY_TICKS || null !== refusal,
		intervalMs: POLL_INTERVAL_MS,
	} );

	if ( ! rid ) {
		return (
			<div className="eln-current-request eln-current-request--empty newspack-nodes-empty-state">
				<p>
					{ __(
						'No request to inspect on this page yet.',
						'newspack-event-logger-nodes'
					) }
				</p>
			</div>
		);
	}

	if ( undefined === model ) {
		return (
			<div className="eln-current-request eln-current-request--loading newspack-nodes-performance-loading">
				<p>{ __( 'Loading…', 'newspack-event-logger-nodes' ) }</p>
			</div>
		);
	}

	if ( null !== refusal ) {
		return (
			<div className="eln-current-request eln-current-request--outage newspack-nodes-status">
				<p>{ refusal }</p>
			</div>
		);
	}

	if ( ! request ) {
		return (
			<div className="eln-current-request eln-current-request--processing newspack-nodes-status">
				<p>
					{ __(
						'This request is still processing — it hasn’t been logged yet.',
						'newspack-event-logger-nodes'
					) }
				</p>
			</div>
		);
	}

	const stamped = request.error_status ?? '-';
	const status = errorStatus( stamped );
	// An unrecognized code shows itself rather than being hidden as "ok".
	const isError = '-' !== stamped && '' !== stamped;
	const traceUrl = `${ perfUrl }&request=${ encodeURIComponent( rid ) }`;
	const hasProfiles = !! request.profiles;

	return (
		<div className="eln-current-request">
			<div className="eln-current-request__head">
				<h2 className="eln-current-request__title newspack-dashboard-title">
					{ __( 'Request:', 'newspack-event-logger-nodes' ) } { rid }
				</h2>
				<a
					className="button button-secondary eln-current-request__trace"
					href={ traceUrl }
				>
					{ __( 'View full trace', 'newspack-event-logger-nodes' ) }
				</a>
			</div>
			<div className="eln-current-request__info">
				<RequestSummary
					request={ request }
					statusNote={ isError ? status?.label ?? stamped : '' }
				/>
			</div>
			<div className="eln-current-request__findings">
				<h3 className="newspack-nodes-section-heading">
					{ __( 'Findings', 'newspack-event-logger-nodes' ) }
				</h3>
				<FindingList findings={ request.findings } />
			</div>
			{ hasFlame && (
				<RequestTrace flameData={ flameData ?? null } order={ order } />
			) }
			{ ! hasFlame && request.flame_cut && <FlameCutNote /> }
			{ hasProfiles && (
				<div className="eln-current-request__profiles">
					<RequestProfile
						profiles={ request.profiles ?? null }
						totalMs={ Number( request.duration_ms ) || 0 }
					/>
				</div>
			) }
		</div>
	);
}
