/**
 * The request window's blocks, each the section the window showed, over the
 * component that draws it: the summary line, the findings, the flame graph,
 * the flame lookup's note, the time breakdown with its owners, and the log
 * entries.
 *
 * Each reads `dump_request` for the request page state names, through the
 * window's one source (`./windowQuestions`), and hides itself where its part
 * of the record is empty. The flame graph and the log talk through the
 * page's `revealRef`: the log publishes its `reveal` there, and a Cmd/Ctrl
 * click on a frame calls it to unfold and scroll to the frame's entry.
 */

import { useMemo } from '@wordpress/element';
import { __ } from '@wordpress/i18n';
import { attributeless } from '@newspack-nodes/shared/composition/CompositionView';
import { usePageState } from '../sources';
import { useWindowPage } from '../performancePageData';
import RequestSummary from '../../components/RequestSummary';
import { errorStatus } from '../../components/errorStatus';
import RequestTrace, { FlameCutNote } from '../components/RequestTrace';
import LogEntriesTable from '../components/LogEntriesTable';
import FindingList from '../components/FindingList';
import { ProfileWithOwners } from '../OwnerTable';
import { profileOrder } from '../RequestProfile';
import { requestEntries, useRequestDetail } from './windowQuestions';
import type { RequestDetail } from '../requestDetail';
import type { CompositionViews } from '@newspack-nodes/shared/composition/CompositionView';

/**
 * Whether the record carries a flame to draw.
 *
 * @param detail The `dump_request` answer.
 * @return Whether it does.
 */
const hasFlame = ( detail: RequestDetail ): boolean =>
	( detail.flame_data?.children?.length ?? 0 ) > 0;

/**
 * The request's URL, time, duration, memory and status, and its error as a
 * badge.
 *
 * @return The summary, or nothing before an answer.
 */
function SummaryView() {
	const { data } = useRequestDetail();
	if ( ! data ) {
		return null;
	}
	const status = errorStatus( data.error_status );
	return (
		<div className="event-logger-request-info">
			<RequestSummary
				request={ data }
				errorRow={
					status && (
						<p>
							<strong>
								{ __(
									'Error:',
									'newspack-event-logger-nodes'
								) }
							</strong>{ ' ' }
							<span
								className={ `newspack-nodes-badge newspack-nodes-status ${ status.tone }` }
							>
								{ status.label }
							</span>
						</p>
					)
				}
			/>
		</div>
	);
}

/**
 * What is wrong, worst first: the answer before the evidence. A record with
 * nothing to show says so; a folded record's findings say what the merge
 * cost its sequence.
 *
 * @return The findings, or nothing.
 */
function FindingsView() {
	const { data } = useRequestDetail();
	if ( ! data ) {
		return null;
	}
	// A folded record answers for itself in its findings, not as "no entries".
	const hasNoDetail =
		0 === requestEntries( data ).entries.length &&
		! hasFlame( data ) &&
		! data.profiles &&
		! data.folded;
	return (
		<>
			<div>
				<h3 className="newspack-nodes-section-heading">
					{ __( 'Findings', 'newspack-event-logger-nodes' ) }
				</h3>
				<FindingList findings={ data.findings } />
			</div>
			{ hasNoDetail && (
				<p className="event-logger-request-detail-empty newspack-nodes-no-selection">
					{ __(
						'No log entries available for this request.',
						'newspack-event-logger-nodes'
					) }
				</p>
			) }
		</>
	);
}

/**
 * The request's flame graph, built by `Flame_Builder_Node`, in its
 * breakdown's category order, with its memory track over its entries.
 *
 * @return The graph, or nothing for none.
 */
function TraceView() {
	const { data } = useRequestDetail();
	const { revealRef } = useWindowPage();
	const profiles = data?.profiles ?? null;
	const order = useMemo( () => profileOrder( profiles ), [ profiles ] );
	return data && hasFlame( data ) ? (
		<div>
			<RequestTrace
				flameData={ data.flame_data ?? null }
				order={ order }
				entries={ requestEntries( data ).entries }
				onRevealEntry={ ( n, path ) => revealRef.current?.( n, path ) }
			/>
		</div>
	) : null;
}

/**
 * The note standing where a flame lookup that ran out of time left none.
 *
 * @return The note, or nothing.
 */
function FlameCutView() {
	const { data } = useRequestDetail();
	return data && ! hasFlame( data ) && data.flame_cut ? (
		<FlameCutNote />
	) : null;
}

/**
 * The request's time breakdown, with the Time By Owner table beneath it.
 *
 * @return The profile, or nothing for none.
 */
function ProfileView() {
	const { data } = useRequestDetail();
	if ( ! data || ! ( data.profiles || data.owners.length > 0 ) ) {
		return null;
	}
	return (
		<ProfileWithOwners
			profile={ data.profiles ? { categories: data.profiles } : null }
			totalMs={ data.duration_ms || 0 }
			owners={ data.owners }
			perRequest={ false }
		/>
	);
}

/**
 * The request's log, or what a folded request kept instead, mounted afresh
 * for each request, so a fold state never carries over.
 *
 * @return The log, or nothing for none.
 */
function EntriesView() {
	const { data } = useRequestDetail();
	const [ rid ] = usePageState( 'request' );
	const { revealRef } = useWindowPage();
	const { entries, realCount } = requestEntries( data );
	return entries.length > 0 ? (
		<LogEntriesTable
			key={ rid }
			entries={ entries }
			realCount={ realCount }
			revealRef={ revealRef }
			request={ data }
		/>
	) : null;
}

/** Each request window block, by block name. */
export const REQUEST_WINDOW_VIEWS: CompositionViews = {
	'newspack-event-logger-nodes/request-summary': attributeless( SummaryView ),
	'newspack-event-logger-nodes/request-findings':
		attributeless( FindingsView ),
	'newspack-event-logger-nodes/request-trace': attributeless( TraceView ),
	'newspack-event-logger-nodes/request-flame-cut':
		attributeless( FlameCutView ),
	'newspack-event-logger-nodes/request-profile': attributeless( ProfileView ),
	'newspack-event-logger-nodes/request-entries': attributeless( EntriesView ),
};
