/**
 * The Performance page's header controls — the Ask trigger, the request-ID
 * or `/url` pattern search and the refresh cadence every poll asks at — and,
 * as `SearchFindings`, what a pattern search matched and the lines it
 * skipped. Every value and setter arrives from the page, which runs the
 * searches; the page's frame puts the controls in the shell header.
 */

import { SearchControl } from '@wordpress/components';
import { __, _n, sprintf } from '@wordpress/i18n';
import { usePageState } from '@newspack-nodes/shared/composition/page/pageState';
import RefreshPicker from '@newspack-nodes/shared/components/RefreshPicker';
import UnparseableLinesNotice from '@newspack-nodes/shared/components/UnparseableLinesNotice';
import { writeStorage } from '@newspack-nodes/shared/utils/storage';
import { AskButton } from './AskPanel';
import type { AskState } from './AskPanel';
import { DASHBOARD_REFRESH_OPTIONS } from '../constants';
import { REFRESH_KEY } from '../sources';
import { requestedUrl } from '../../log-table/urlIdentity';
import type { PageSlot } from '../sources';

/** One request a pattern search matched. */
export interface GrepMatch {
	rid: string;
	url: string;
	method: string;
	ts: number;
	match_count: number;
	first_match_excerpt: string;
}

/** What the header's controls take. */
interface HeaderProps {
	/** The `useAsk` state. */
	ask: AskState;
	/** The search box's text. */
	searchQuery: string;
	/** Takes its new text. */
	setSearchQuery: ( query: string ) => void;
	/** Runs a search, given the raw query. */
	onSearch: ( query: string ) => void;
	/** Whether a search is out. */
	searchLoading: boolean;
	/** Its refusal, already translated, or null. */
	searchError: string | null;
}

/** What a pattern search matched, as its list takes it. */
interface SearchResultsProps {
	/** The matched requests, or null. */
	results: GrepMatch[] | null;
	/** Whether the server capped them. */
	truncated: boolean;
	/** Opens a matched request by its rid. */
	onSelect: ( rid: string ) => void;
}

/**
 * The page's header controls: the Ask trigger, the request search, the
 * refresh cadence every poll asks at.
 *
 * @param props Component props.
 * @return The controls.
 */
function HeaderControls( {
	ask,
	searchQuery,
	setSearchQuery,
	onSearch,
	searchLoading,
	searchError,
}: HeaderProps ) {
	const [ refresh, setRefresh ] = usePageState( 'refresh', {
		writes: true,
	} ) as PageSlot< string >;
	return (
		<div
			style={ {
				display: 'flex',
				flexWrap: 'wrap',
				justifyContent: 'flex-end',
				alignItems: 'center',
				gap: '16px',
			} }
		>
			<AskButton ask={ ask } />
			<div
				style={ { display: 'flex', alignItems: 'center', gap: '8px' } }
			>
				<SearchControl
					label={ __(
						'Request ID or /url pattern',
						'newspack-event-logger-nodes'
					) }
					placeholder={ __(
						'Request ID or /url pattern…',
						'newspack-event-logger-nodes'
					) }
					value={ searchQuery }
					onChange={ setSearchQuery }
					onKeyDown={ ( e ) => {
						if ( e.key === 'Enter' ) {
							onSearch( searchQuery );
						}
					} }
					style={ { width: '250px' } }
				/>
			</div>
			{ searchLoading && (
				<span
					className="newspack-nodes-status is-muted"
					style={ { fontSize: '12px' } }
				>
					{ __( 'Searching…', 'newspack-event-logger-nodes' ) }
				</span>
			) }
			{ searchError && (
				<span
					className="newspack-nodes-status is-error"
					style={ { fontSize: '12px' } }
				>
					{ searchError }
				</span>
			) }
			<div
				style={ { display: 'flex', alignItems: 'center', gap: '8px' } }
			>
				<span
					className="newspack-nodes-status"
					style={ { fontSize: '13px' } }
				>
					{ __( 'Refresh:', 'newspack-event-logger-nodes' ) }
				</span>
				<RefreshPicker
					value={ refresh }
					options={ DASHBOARD_REFRESH_OPTIONS }
					onChange={ ( next ) => {
						writeStorage( REFRESH_KEY, String( next ) );
						// Every DASHBOARD_REFRESH_OPTIONS value is a string.
						setRefresh( next as string );
					} }
				/>
			</div>
		</div>
	);
}

/**
 * What a pattern search matched in recent traffic, each match opening its
 * request.
 *
 * @param props Component props.
 * @return The list, or nothing.
 */
function SearchResults( { results, truncated, onSelect }: SearchResultsProps ) {
	if ( ! Array.isArray( results ) || 0 === results.length ) {
		return null;
	}
	return (
		<div className="event-logger-search-results">
			<p className="event-logger-search-results-caption newspack-nodes-status">
				{ __(
					'Matches in recent traffic',
					'newspack-event-logger-nodes'
				) }
			</p>
			<ul>
				{ results.map( ( result ) => (
					<li key={ result.rid }>
						<button
							type="button"
							className="button button-small event-logger-search-result"
							onClick={ () => onSelect( result.rid ) }
						>
							<span className="event-logger-search-result-method newspack-nodes-status">
								{ result.method }
							</span>
							<span className="event-logger-search-result-url">
								{ requestedUrl( result.url ) || result.rid }
							</span>
							<span className="event-logger-search-result-count newspack-nodes-status">
								{ sprintf(
									// translators: %d: number of matching lines in the request.
									_n(
										'%d match',
										'%d matches',
										result.match_count || 0,
										'newspack-event-logger-nodes'
									),
									result.match_count || 0
								) }
							</span>
						</button>
					</li>
				) ) }
			</ul>
			{ truncated && (
				<p className="event-logger-search-results-note newspack-nodes-status">
					{ __(
						'Showing first results — narrow your search for more.',
						'newspack-event-logger-nodes'
					) }
				</p>
			) }
		</div>
	);
}

/**
 * What a pattern search matched in recent traffic, and the lines it skipped.
 *
 * @param props Component props.
 * @return The findings.
 */
export function SearchFindings( {
	results,
	truncated,
	unparseableLines,
	onSelect,
}: SearchResultsProps & {
	/** Lines the last search skipped; undefined before one answers. */
	unparseableLines: number | undefined;
} ) {
	return (
		<>
			<SearchResults
				results={ results }
				truncated={ truncated }
				onSelect={ onSelect }
			/>
			<UnparseableLinesNotice count={ unparseableLines } />
		</>
	);
}

/**
 * The header controls.
 *
 * @param props Component props.
 * @return The controls.
 */
export default function PerformanceHeader( {
	ask,
	searchQuery,
	setSearchQuery,
	searchLoading,
	searchError,
	onSearch,
}: HeaderProps ) {
	return (
		<HeaderControls
			ask={ ask }
			searchQuery={ searchQuery }
			setSearchQuery={ setSearchQuery }
			searchLoading={ searchLoading }
			searchError={ searchError }
			onSearch={ onSearch }
		/>
	);
}
