/**
 * The questions the Performance page's blocks and frame ask in common, each
 * read from page state so that blocks asking one question share one fetch:
 * the site's servers, the URL table's page, and the aggregate chart's
 * dimensions as the page can draw them; and the filter setter that starts
 * the URL table's new set on its first page.
 */

import { useCallback, useMemo } from '@wordpress/element';
import { usePageState } from '@newspack-nodes/shared/composition/page/pageState';
import { isStringList } from '@newspack-nodes/runtime';
import { activeChart, answerSlots, thenUnder } from '../chartSlots';
import { useModel } from '../hooks/useModel';
import { isCount, isFlag, isText, usePageSlot } from '../hooks/usePageSlot';
import type { UrlsParams } from '../questions';
import { CHART_MODEL, OVERVIEW_MODEL } from '../sources';
import type { OverviewAnswer, PageSlot } from '../sources';

/**
 * A filter's value and its setter, which starts the URL table's new set on
 * its first page in the same write.
 *
 * @param key  `server`, `chips` or `buckets`.
 * @param fits Its kind's guard.
 * @return The value and its setter.
 */
export function useFilter< T extends string | string[] >(
	key: string,
	fits: ( value: unknown ) => value is T
): PageSlot< T > {
	const [ value, set ] = usePageSlot( key, fits, { writes: true } );
	const [ , setPaged ] = usePageState( 'paged', { writes: true } );
	const narrow = useCallback(
		( next: T | ( ( held: T ) => T ) ) => {
			set( next );
			setPaged( 1 );
		},
		[ set, setPaged ]
	);
	return [ value, narrow ];
}

/**
 * The servers the overview names, by name, and the overview's answer; null
 * servers until it answers, which is neither one server nor several.
 *
 * @return The site.
 */
export function useSite(): {
	servers: string[] | null;
	overview: OverviewAnswer | null;
	loading: boolean;
	error: string | null;
} {
	const [ server ] = usePageSlot( 'server', isText );
	const { model, loading, error } = useModel(
		'eln/overview',
		{ server },
		OVERVIEW_MODEL
	);
	const overview = model?.data ?? null;
	const answered = overview?.servers;
	const servers = useMemo(
		() => ( answered ? [ ...answered ].sort() : null ),
		[ answered ]
	);
	return { servers, overview, loading, error };
}

/**
 * The URL table's question, as page state holds it, the one `eln/urls` key
 * the table and the headline stats read.
 *
 * @return Its params.
 */
export function useUrlsParams(): UrlsParams {
	const [ server ] = usePageSlot( 'server', isText );
	const [ chips ] = usePageSlot( 'chips', isStringList );
	const [ buckets ] = usePageSlot( 'buckets', isText );
	const [ sort ] = usePageSlot( 'sort', isText );
	const [ order ] = usePageSlot( 'order', isText );
	const [ q ] = usePageSlot( 'q', isText );
	const [ workers ] = usePageSlot( 'workers', isFlag );
	const [ paged ] = usePageSlot( 'paged', isCount );
	return useMemo(
		() => ( { server, chips, buckets, sort, order, q, workers, paged } ),
		[ server, chips, buckets, sort, order, q, workers, paged ]
	);
}

/**
 * The aggregate chart's question: the dimensions page state chose, falling
 * back where the page cannot draw `server` and dropping a Then by that
 * repeats the Breakdown, the server filter and the chips.
 *
 * @return The `eln/chart` params, and whether `server` is a dimension it can
 *         draw.
 */
export function useChartQuestion() {
	const [ server ] = usePageSlot( 'server', isText );
	const [ chips ] = usePageSlot( 'chips', isStringList );
	const [ breakdown ] = usePageSlot( 'breakdown', isText );
	const [ then ] = usePageSlot( 'then', isText );
	const { servers } = useSite();
	const active = activeChart( {
		breakdown,
		thenBy: then,
		serverFilter: server,
		serverNames: servers,
	} );
	// The server fallback can make the Then by repeat the Breakdown.
	const thenBy = thenUnder( active.breakdown, active.thenBy );
	const params = useMemo(
		() => ( {
			server,
			chips,
			breakdown: active.breakdown,
			then: thenBy,
		} ),
		[ server, chips, active.breakdown, thenBy ]
	);
	return { params, canBreakDownByServer: active.canBreakDownByServer };
}

/**
 * The bucket keys the aggregate chart's answer read, newest first, which a
 * bucket selection is held to; null before it answers.
 *
 * @return The keys.
 */
export function useChartSlots(): string[] | null {
	const { params } = useChartQuestion();
	const answer =
		useModel( 'eln/chart', params, CHART_MODEL ).model?.data ?? null;
	return useMemo( () => answerSlots( answer ), [ answer ] );
}
