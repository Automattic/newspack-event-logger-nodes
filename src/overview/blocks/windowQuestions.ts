/**
 * The questions the URL and request windows ask, each read from the page
 * state its source declares, so the window's blocks and the page around
 * them share one fetch per source: the URL's `dump_url`, its two charts and
 * the buckets its request chart read, and the request's `dump_request` with
 * the entry rows its trace and its log read.
 */

import { useMemo } from '@wordpress/element';
import { __ } from '@wordpress/i18n';
import { usePageStateValue } from '@newspack-nodes/shared/composition/page/pageState';
import { sourceDeclaration, useSource } from '@newspack-nodes/shared/sources';
import { paramKeys } from '@newspack-nodes/shared/sources/registry';
import type { SourceParams } from '@newspack-nodes/shared/sources/registry';
import { answerSlots } from '../chartSlots';
import { subjectOfLink } from '../detailSubject';
import type { SubjectKey } from '../detailSubject';
import { isChartModel, isUrlDetailModel, usePageState } from '../sources';
import type { QueryAnswer, UrlDetail, UrlDetailModel } from '../sources';
import { isValidHash } from '../questions';
import {
	computeIndentedEntries,
	spliceFoldedSpans,
} from '../utils/logEntryUtils';
import type { IndentedEntries } from '../utils/logEntryUtils';
import { isRequestDetail } from '../requestDetail';
import type { RequestDetail } from '../requestDetail';

/** What names a window's subject: its URL's hash or its page's. */
export interface WindowParams {
	url: string;
	page_hash: string;
}

/** A window not yet open or not yet settled names nothing, so asks nothing. */
const SHUT = { url: '', page_hash: '', request: '' };

/**
 * Each chart answer's buckets, derived once however many blocks and mounts
 * read them.
 */
const SLOTS = new WeakMap< object, string[] | null >();

/**
 * The buckets a chart answer read, newest first; null for none.
 *
 * @param answer The answer.
 * @return The keys.
 */
function slotsOf( answer: QueryAnswer | null ): string[] | null {
	if ( ! answer ) {
		return answerSlots( answer );
	}
	const held = SLOTS.get( answer );
	if ( undefined !== held ) {
		return held;
	}
	const slots = answerSlots( answer );
	SLOTS.set( answer, slots );
	return slots;
}

/**
 * A window source's params: each page-state key its declaration names, so
 * what a window reads it with is what a shared block on the layout reads,
 * its subject named only while the window asks.
 *
 * @param source A window source.
 * @param asking Whether the window asks.
 * @return Key => value.
 */
function useWindowParams( source: string, asking: boolean ): SourceParams {
	const params: SourceParams = {};
	for ( const key of paramKeys( sourceDeclaration( source ) ) ) {
		// eslint-disable-next-line react-hooks/rules-of-hooks -- keys fixed per source
		params[ key ] = usePageStateValue( key );
	}
	return asking ? params : { ...params, ...SHUT };
}

/**
 * The subject a window source's params name, and whether a command may
 * carry its hash; null for none.
 *
 * @param params The params naming it.
 * @return The subject.
 */
export function windowSubject(
	params: WindowParams
): ( SubjectKey & { valid: boolean } ) | null {
	const subject = subjectOfLink( params.url, params.page_hash );
	return subject && { ...subject, valid: isValidHash( subject.hash ) };
}

/**
 * The subject page state names.
 *
 * @return It, as `windowSubject()` reads it.
 */
function useSubject() {
	const [ url ] = usePageState( 'url' );
	const [ page ] = usePageState( 'page_hash' );
	return useMemo(
		() => windowSubject( { url, page_hash: page } ),
		[ url, page ]
	);
}

/**
 * The URL window's `dump_url`, as one slice: its answer, which stays on
 * screen while a narrowed one is asked but never under another subject's,
 * and a hash no command may carry as the window's refusal.
 *
 * @param asking Whether to ask at all; false reads nothing.
 * @return The slice.
 */
export function useUrlDetail( asking: boolean = true ): {
	model: UrlDetailModel | null;
	data: UrlDetail | null;
	loading: boolean;
	error: string | null;
} {
	const read = useSource(
		'eln/url-detail',
		useWindowParams( 'eln/url-detail', asking ),
		isUrlDetailModel
	);
	const { model } = read;
	const subject = useSubject();
	const badHash = asking && false === subject?.valid;
	return useMemo(
		() => ( {
			model: badHash ? null : model,
			data: badHash ? null : model?.data ?? null,
			loading: read.loading,
			error: badHash
				? __( 'Invalid URL hash format', 'newspack-event-logger-nodes' )
				: read.error,
		} ),
		[ badHash, model, read.loading, read.error ]
	);
}

/**
 * The URL window's request chart, read once: its subject, its question —
 * the dimensions and the chips page state holds — its answer, and the
 * buckets that answer read.
 *
 * @param asking Whether the window asks its charts yet.
 * @return The chart.
 */
export function useUrlChart( asking: boolean ) {
	const { model, loading, error } = useSource(
		'eln/url-chart',
		useWindowParams( 'eln/url-chart', asking ),
		isChartModel
	);
	const answer = model?.data ?? null;
	const [ breakdown ] = usePageState( 'url_breakdown' );
	const [ thenBy ] = usePageState( 'url_then' );
	const [ chips ] = usePageState( 'url_chips' );
	const chart = useMemo(
		() => ( { breakdown, thenBy, chips } ),
		[ breakdown, thenBy, chips ]
	);
	return {
		subject: useSubject(),
		chart,
		answer,
		slots: slotsOf( answer ),
		loading,
		error,
	};
}

/**
 * The URL window's category charts' answer, the buckets it read, and its
 * status.
 *
 * @param asking Whether the window asks its charts yet.
 * @return The answer.
 */
export function useUrlCategories( asking: boolean ) {
	const { model, loading, error } = useSource(
		'eln/url-categories',
		useWindowParams( 'eln/url-categories', asking ),
		isChartModel
	);
	const answer = model?.data ?? null;
	return { answer, slots: slotsOf( answer ), loading, error };
}

/**
 * The request window's `dump_request`. The `request` key reads only the id
 * alphabet, so every id it holds is one a command may carry.
 *
 * @param asking Whether to ask at all; false reads nothing.
 * @return The slice.
 */
export function useRequestDetail( asking: boolean = true ): {
	data: RequestDetail | null;
	error: string | null;
} {
	const { model, error } = useSource(
		'eln/request-detail',
		useWindowParams( 'eln/request-detail', asking ),
		isRequestDetail
	);
	return useMemo( () => ( { data: model, error } ), [ model, error ] );
}

/** Each answer's entry rows, built once however many blocks read them. */
const ENTRIES = new WeakMap< object, IndentedEntries >();

/** No request, no rows. */
const NO_ENTRIES: IndentedEntries = { entries: [], realCount: 0 };

/**
 * The entry rows the request's trace and log render, and how many are real.
 *
 * Every stored entry is numbered `i` first, which the table finds rows by,
 * and a folded request's merged tree splices in where its entries were, so
 * the indent walk reads one list either way. `realCount` excludes the
 * placeholder rows `computeIndentedEntries` inserts to span time gaps,
 * which is what the log's heading counts.
 *
 * @param detail The `dump_request` answer.
 * @return The rows.
 */
export function requestEntries(
	detail: RequestDetail | null
): IndentedEntries {
	if ( ! detail ) {
		return NO_ENTRIES;
	}
	const held = ENTRIES.get( detail );
	if ( held ) {
		return held;
	}
	const rows = computeIndentedEntries(
		spliceFoldedSpans( detail.entries, detail.flame )
	);
	ENTRIES.set( detail, rows );
	return rows;
}
