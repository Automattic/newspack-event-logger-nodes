/**
 * What the detail window is about: one URL, or a whole page.
 *
 * The URL window and the page window are one window asked two ways. Its
 * subject is `{ field, hash, url }`: the `requests` field it keys on, `url`
 * or `page`, that field's hash, and the name it is titled by. Every surface
 * that spells the window derives from the field: `dump_url` takes the hash
 * as `--<field>=`, a chart filters `<field>=<hash>`, the `?` picker names it
 * `<field>:<hash>`, and the address bar carries it under `SUBJECT_PARAMS`.
 */

import { formatCommandArgs } from '@newspack-nodes/runtime';
import { getQueryParam } from '@newspack-nodes/shared/utils/queryParams';
import type { PageRow, UrlRow } from './questions';

/** The window a subject names: its field and that field's hash. */
export interface SubjectKey {
	/** Its field. */
	field: string;
	/** That field's hash. */
	hash: string;
}

/** A subject, titled by its URL once the page knows one. */
export interface Subject extends SubjectKey {
	url?: string;
}

/**
 * What `subjectOfRow()` reads of a page row or a shape's URL row, which a
 * `UrlRow` satisfies without the page's two fields.
 */
type SubjectRow =
	| Pick< UrlRow, 'hash' | 'url' >
	| Pick< PageRow, 'hash' | 'url' | 'shapes' | 'page_hash' >;

/**
 * Each subject field, to the address-bar param that links its window. A page
 * links as `?page_hash=`, because `?page=` names the admin screen.
 */
export const SUBJECT_PARAMS = { url: 'url', page: 'page_hash' };

/**
 * The subject a URL-table row opens: a page of several shapes opens its
 * page, by its page hash; a one-shape page and a shape row open their URL.
 *
 * @param row A page row, or a shape's URL row.
 * @return The subject.
 */
export const subjectOfRow = ( row: SubjectRow ): Subject => {
	if ( 'shapes' in row && 1 < row.shapes ) {
		return { field: 'page', hash: row.page_hash, url: row.url };
	}
	if ( null === row.hash ) {
		throw new Error( 'detailSubject: a one-shape row names no URL hash' );
	}
	return { field: 'url', hash: row.hash, url: row.url };
};

/**
 * Whether two subjects name one window: the same field and the same hash. A
 * page and a URL can hash alike, so the hash alone never decides.
 *
 * @param a A subject, or null.
 * @param b Another.
 * @return Whether both are present and name one window.
 */
export const sameSubject = (
	a: SubjectKey | null,
	b: SubjectKey | null
): boolean => !! a && !! b && a.field === b.field && a.hash === b.hash;

/**
 * The subject of the loaded row that opens the window `subject` names.
 *
 * @param rows    One page of the URL table's rows.
 * @param subject The subject sought, `{ field, hash }`.
 * @return That row's subject, titled; null when the rows hold no such subject.
 */
export const findSubject = (
	rows: SubjectRow[],
	subject: SubjectKey | null
): Subject | null =>
	( subject &&
		rows
			.map( subjectOfRow )
			.find( ( found ) => sameSubject( found, subject ) ) ) ||
	null;

/**
 * The address-bar params that link `subject`: its own param holds its hash,
 * and every other subject param is dropped.
 *
 * @param subject The subject, or null for none.
 * @return Param name to its hash, or null.
 */
export const subjectLink = (
	subject: SubjectKey | null
): Record< string, string | null > =>
	Object.fromEntries(
		Object.entries( SUBJECT_PARAMS ).map( ( [ field, param ] ) => [
			param,
			field === subject?.field ? subject.hash : null,
		] )
	);

/**
 * The subject a window's page state names: its URL, else its page.
 *
 * @param url  The `url` key.
 * @param page The `page_hash` key.
 * @return The subject, or null for none.
 */
export const subjectOfLink = (
	url: string,
	page: string
): SubjectKey | null => {
	if ( url ) {
		return { field: 'url', hash: url };
	}
	return page ? { field: 'page', hash: page } : null;
};

/**
 * The subject the address bar links, the first of `SUBJECT_PARAMS` it holds.
 *
 * @return The subject, or null for none.
 */
export const linkedSubject = (): SubjectKey | null => {
	for ( const [ field, param ] of Object.entries( SUBJECT_PARAMS ) ) {
		const hash = getQueryParam( param );
		if ( hash ) {
			return { field, hash };
		}
	}
	return null;
};

/**
 * The `dump_url` tokens that ask for `subject`: its hash under its own field,
 * `--url=` or `--page=`, then `options`. The first token is what a reply
 * names as its subject.
 *
 * @param subject The subject.
 * @param options Named args to add.
 * @return The command tokens.
 */
export const subjectArgs = (
	{ field, hash }: SubjectKey,
	options: Record< string, unknown > = {}
): string[] => formatCommandArgs( [], { [ field ]: hash, ...options } );

/**
 * The `?` picker's descriptor for `subject`: `url:<hash>` or `page:<hash>`.
 *
 * @param subject The subject.
 * @return The descriptor.
 */
export const subjectDescriptor = ( { field, hash }: SubjectKey ): string =>
	`${ field }:${ hash }`;
