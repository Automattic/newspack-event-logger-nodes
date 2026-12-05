/**
 * The questions the Performance page's blocks and frame ask in common, each
 * read from page state so that blocks asking one question share one fetch:
 * the site's servers, the URL table's page, and the aggregate chart's
 * dimensions as the page can draw them; and the filter setter that starts
 * the URL table's new set on its first page.
 */

import { useCallback, useMemo } from '@wordpress/element';
import { usePageState } from '@newspack-nodes/shared/composition/page/pageState';
import { useSource } from '@newspack-nodes/shared/sources';
import { activeChart, answerSlots, thenUnder } from '../chartSlots';
import type { UrlsParams } from '../questions';
import type {
	ChartModel,
	OverviewAnswer,
	OverviewModel,
	PageSlot,
} from '../sources';

/**
 * A filter's value and its setter, which starts the URL table's new set on
 * its first page in the same write.
 *
 * @param key `server`, `chips` or `buckets`.
 * @return The value and its setter.
 */
export function useFilter< T >( key: string ): [ T, ( next: T ) => void ] {
	const [ value, set ] = usePageState( key, {
		writes: true,
	} ) as PageSlot< T >;
	const [ , setPaged ] = usePageState( 'paged', { writes: true } );
	const narrow = useCallback(
		( next: T ) => {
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
	const [ server ] = usePageState( 'server' );
	const { model, loading, error } = useSource( 'eln/overview', { server } );
	const overview = ( model as OverviewModel | null )?.data ?? null;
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
	const [ server ] = usePageState( 'server' ) as PageSlot< string >;
	const [ chips ] = usePageState( 'chips' ) as PageSlot< string[] >;
	const [ buckets ] = usePageState( 'buckets' ) as PageSlot< string >;
	const [ sort ] = usePageState( 'sort' ) as PageSlot< string >;
	const [ order ] = usePageState( 'order' ) as PageSlot< string >;
	const [ q ] = usePageState( 'q' ) as PageSlot< string >;
	const [ workers ] = usePageState( 'workers' ) as PageSlot< boolean >;
	const [ paged ] = usePageState( 'paged' ) as PageSlot< number >;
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
	const [ server ] = usePageState( 'server' ) as PageSlot< string >;
	const [ chips ] = usePageState( 'chips' );
	const [ breakdown ] = usePageState( 'breakdown' ) as PageSlot< string >;
	const [ then ] = usePageState( 'then' ) as PageSlot< string >;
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
		( useSource( 'eln/chart', params ).model as ChartModel | null )?.data ??
		null;
	return useMemo( () => answerSlots( answer ), [ answer ] );
}
