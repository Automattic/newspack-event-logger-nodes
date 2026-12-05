/**
 * The URL table block: the pages the filters left, busiest first, under the
 * heading "Pages by Request Count". It reads the `eln/urls` key the headline
 * stats read, so one fetch serves both, and writes the table's own controls,
 * `sort`, `order`, `q`, `workers` and `paged`, each a new set from its first
 * page but the pager itself; its Time field writes `buckets`. Which pages
 * it expands it keeps as `?expand=`.
 *
 * A row opens its window through the page it stands on, which owns the URL
 * and request window, so a link opens that window on a layout without this
 * block, and the block shows which row the window is open on.
 */

import { useCallback, useMemo } from '@wordpress/element';
import { __ } from '@wordpress/i18n';
import { isStringList } from '@newspack-nodes/runtime';
import { usePageState } from '@newspack-nodes/shared/composition/page/pageState';
import { useQueryParamList } from '@newspack-nodes/shared/hooks/useQueryParamState';
import UrlTable from '../UrlTable';
import { NO_PAGE_KEYS, PAGE_KEY } from '../constants';
import { serverName } from '../../log-table/urlIdentity';
import { useChartSlots, useFilter, useUrlsParams } from './pageQuestions';
import { useModel } from '../hooks/useModel';
import { isText, usePageSlot } from '../hooks/usePageSlot';
import { usePerformancePage } from '../performancePageData';
import { URLS_MODEL } from '../sources';
import type { PageRow, UrlRow } from '../sources';

/**
 * The linked `?expand=` values that name a page, each once, its server
 * spelled as the list names it.
 *
 * @param raw Every value the param holds.
 * @return The page keys kept, or `NO_PAGE_KEYS` for none.
 */
const restoreExpanded = ( raw: string[] ): string[] => {
	const kept = [
		...new Set(
			raw
				.filter( ( key ) => PAGE_KEY.test( key ) )
				.map( ( key ) => {
					const at = key.indexOf( ':' ) + 1;
					return key.slice( 0, at ) + serverName( key.slice( at ) );
				} )
		),
	];
	return kept.length ? kept : NO_PAGE_KEYS;
};

/** No rows, one array, so an unanswered table never re-lays out. */
const NO_ROWS: PageRow[] = [];

/**
 * The page rows a page listing holds: the table asks without `--page`, so
 * `url_reply()` answers it page rows alone.
 *
 * @param rows The listing's rows.
 * @return They, as page rows.
 */
const pageRows = ( rows: Array< PageRow | UrlRow > ): PageRow[] => {
	if ( ! rows.every( ( row ): row is PageRow => 'page_hash' in row ) ) {
		throw new Error( 'url-table: a page listing holds a URL row' );
	}
	return rows;
};

/**
 * The `?expand=` slot's value, the list `restoreExpanded` made and the
 * toggle keeps; it doubles as the param's encoder, which writes it as it is.
 *
 * @param value The slot's value.
 * @return The page keys.
 */
const expandList = ( value: unknown ): string[] => {
	if ( ! isStringList( value ) ) {
		throw new Error( 'url-table: ?expand= holds no list of page keys' );
	}
	return value;
};

/**
 * The table's question and the setter its controls write it through: each
 * control a new set from its first page, the pager alone keeping its page.
 *
 * @return The `eln/urls` params and the setter.
 * @testonly Exported for its test; the block below is the only production caller.
 */
export function useUrlTableQuestion(): [
	ReturnType< typeof useUrlsParams >,
	( patch: Record< string, unknown > ) => void,
] {
	const question = useUrlsParams();
	const [ , setSort ] = usePageState( 'sort', { writes: true } );
	const [ , setOrder ] = usePageState( 'order', { writes: true } );
	const [ , setQ ] = usePageState( 'q', { writes: true } );
	const [ , setWorkers ] = usePageState( 'workers', { writes: true } );
	const [ , setPaged ] = usePageState( 'paged', { writes: true } );
	const onQuestion = useCallback(
		( patch: Record< string, unknown > ) => {
			const setters: Record< string, ( next: unknown ) => void > = {
				sort: setSort,
				order: setOrder,
				q: setQ,
				workers: setWorkers,
				paged: setPaged,
			};
			for ( const [ key, value ] of Object.entries( patch ) ) {
				setters[ key ]( value );
			}
			if ( ! Object.hasOwn( patch, 'paged' ) ) {
				setPaged( 1 );
			}
		},
		[ setSort, setOrder, setQ, setWorkers, setPaged ]
	);
	return [ question, onQuestion ];
}

/**
 * @return The table.
 */
function View() {
	const page = usePerformancePage();
	const [ question, onQuestion ] = useUrlTableQuestion();
	const [ metric ] = usePageSlot( 'metric', isText );
	const [ , setBuckets ] = useFilter( 'buckets', isText );
	const slots = useChartSlots();
	const { model, loading, error } = useModel(
		'eln/urls',
		question,
		URLS_MODEL
	);
	const [ expandValue, setExpanded ] = useQueryParamList(
		'expand',
		restoreExpanded,
		expandList
	);
	const rows = useMemo(
		() => ( model?.data ? pageRows( model.data.data ) : NO_ROWS ),
		[ model ]
	);
	const expanded = expandList( expandValue );
	const toggleExpanded = useCallback(
		( key: string ) =>
			setExpanded( ( held: unknown ) => {
				const keys = expandList( held );
				return keys.includes( key )
					? keys.filter( ( other ) => other !== key )
					: [ ...keys, key ];
			} ),
		[ setExpanded ]
	);
	return (
		<div className="event-logger-performance-urls">
			<div className="newspack-nodes-card event-logger-card">
				<div className="event-logger-card__header">
					<h2 className="newspack-nodes-section-heading">
						{ __(
							'Pages by Request Count',
							'newspack-event-logger-nodes'
						) }
					</h2>
				</div>
				<div className="event-logger-card__body">
					<UrlTable
						urls={ rows }
						selectedSubject={ page.selectedSubject ?? null }
						onSelect={ page.openSubject }
						expanded={ expanded }
						onToggleExpand={ toggleExpanded }
						busy={ page.busySubject ?? null }
						question={ question }
						onQuestion={ onQuestion }
						slots={ slots }
						onBucketChange={ setBuckets }
						totalRows={ model?.data ? model.data.rows : null }
						metric={ metric }
						error={ error }
						loading={ loading }
					/>
				</div>
			</div>
		</div>
	);
}

export default { View };
