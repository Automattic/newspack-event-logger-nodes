/**
 * The Performance page's contexts and their edit-mode entries: the page's
 * own layout and its URL and request windows'. The page stands on one admin
 * screen of its own, so no edit link names a view, and a window's edit
 * names no subject, so the link it is opened from keeps the subject the
 * window stands on and the editor previews it.
 */

import { isRecord } from '@newspack-nodes/runtime';
import { usePage } from '@newspack-nodes/shared/composition/page';
import type { ComposedPages } from '@newspack-nodes/shared/composition/page/editMode';
import type { ComposedPageValue } from '@newspack-nodes/shared/composition/page/pageContext';
import type { Subject } from './detailSubject';

/** The context the page lays out. */
export const PERFORMANCE_CONTEXT = 'newspack-event-logger-nodes/performance';

/** The page's slug, which `?edit=` names to edit its layout. */
export const PERFORMANCE_PAGE = 'performance';

/** The context the URL window lays out. */
export const URL_WINDOW_CONTEXT = 'newspack-event-logger-nodes/url-detail';

/** The URL window's name, which `?edit=` names to edit its layout. */
export const URL_WINDOW = 'url-detail';

/** The context the request window lays out. */
export const REQUEST_WINDOW_CONTEXT =
	'newspack-event-logger-nodes/request-detail';

/** The request window's name, which `?edit=` names to edit its layout. */
export const REQUEST_WINDOW = 'request-detail';

/** Each composed layout => the edit-mode entry the substrate's edit links read. */
export const PERFORMANCE_PAGES: ComposedPages = {
	[ PERFORMANCE_PAGE ]: { view: null, subject: null },
	[ URL_WINDOW ]: { view: null, subject: null },
	[ REQUEST_WINDOW ]: { view: null, subject: null },
};

/**
 * The page the Performance layout's blocks stand on: the composition layer's
 * page value, and the window a URL table opens rows in, which this page owns.
 */
type PerformancePageValue = ComposedPageValue & {
	openSubject: ( row: object ) => void;
	selectedSubject: Subject | null;
	busySubject: Subject | null;
};

/**
 * The page a window layout's blocks stand on: the composition layer's page
 * value; how the URL window opens one of its requests, and the order its
 * list holds with the sort a heading asks for; the ref the request window's
 * log publishes its `reveal` on for the flame graph; and whether the URL
 * window asks its charts yet.
 */
export type WindowPageValue = ComposedPageValue & {
	selectRequest: ( rid: string | null ) => void;
	requestSort: { field: string; dir: string };
	sortRequests: ( field: string ) => void;
	revealRef: { current: Function | null };
	windowAsks: boolean;
};

/**
 * Whether a page value belongs to the Performance page body: it holds the
 * body's opener, and each subject it names is a subject or null.
 *
 * @param page The page value.
 * @return Whether it is.
 */
const isPerformancePage = (
	page: ComposedPageValue
): page is PerformancePageValue =>
	'openSubject' in page &&
	'function' === typeof page.openSubject &&
	'selectedSubject' in page &&
	isSubjectOrNull( page.selectedSubject ) &&
	'busySubject' in page &&
	isSubjectOrNull( page.busySubject );

/**
 * Whether a page value belongs to a window: it holds the window's opener
 * and sort, its list's order, its reveal ref, and whether it asks its charts.
 *
 * @param page The page value.
 * @return Whether it is.
 */
const isWindowPage = ( page: ComposedPageValue ): page is WindowPageValue =>
	'selectRequest' in page &&
	'function' === typeof page.selectRequest &&
	'sortRequests' in page &&
	'function' === typeof page.sortRequests &&
	'requestSort' in page &&
	isRecord( page.requestSort ) &&
	'revealRef' in page &&
	isRecord( page.revealRef ) &&
	'windowAsks' in page &&
	'boolean' === typeof page.windowAsks;

/**
 * @param subject A page value's field.
 * @return Whether it is a subject or null.
 */
const isSubjectOrNull = ( subject: unknown ): boolean =>
	null === subject || isRecord( subject );

/**
 * The page a Performance layout's block stands on.
 *
 * @return The page.
 */
export function usePerformancePage(): PerformancePageValue {
	const page = usePage();
	if ( ! isPerformancePage( page ) ) {
		throw new Error( 'performancePageData: no Performance page stands' );
	}
	return page;
}

/**
 * The page a window layout's block stands on.
 *
 * @return The page.
 */
export function useWindowPage(): WindowPageValue {
	const page = usePage();
	if ( ! isWindowPage( page ) ) {
		throw new Error( 'performancePageData: no window page stands' );
	}
	return page;
}
