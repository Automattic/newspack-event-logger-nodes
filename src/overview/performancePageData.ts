/**
 * The Performance page's contexts and their edit-mode entries: the page's
 * own layout and its URL and request windows'. The page stands on one admin
 * screen of its own, so no edit link names a view, and a window's edit
 * names no subject, so the link it is opened from keeps the subject the
 * window stands on and the editor previews it.
 */

import {
	isBoolean,
	isRecord,
	isString,
	shaped,
} from '@newspack-nodes/runtime/guards';
import { usePage } from '@newspack-nodes/shared/composition/page';
import type { ComposedPages } from '@newspack-nodes/shared/composition/page/editMode';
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

/** What the Performance layout's blocks read of the page they stand on. */
interface PerformancePage {
	openSubject: ( row: object ) => void;
	selectedSubject: Subject | null;
	busySubject: Subject | null;
}

/**
 * What a window layout's blocks read of the page they stand on: how the URL
 * window opens one of its requests, and the order its list holds with the
 * sort a heading asks for; the ref the request window's log publishes its
 * `reveal` on for the flame graph; and whether the URL window asks its
 * charts yet.
 */
export interface WindowPage {
	selectRequest: ( rid: string | null ) => void;
	requestSort: { field: string; dir: string };
	sortRequests: ( field: string ) => void;
	revealRef: { current: Function | null };
	windowAsks: boolean;
}

/**
 * @param subject A page value's field.
 * @return Whether it is a subject or null.
 */
const isSubjectOrNull = ( subject: unknown ): subject is Subject | null =>
	null === subject || isRecord( subject );

/** Whether a page value belongs to the Performance page body. */
const isPerformancePage = shaped< PerformancePage >( {
	openSubject: ( value ): value is PerformancePage[ 'openSubject' ] =>
		'function' === typeof value,
	selectedSubject: isSubjectOrNull,
	busySubject: isSubjectOrNull,
} );

/** Whether a page value belongs to a window. */
const isWindowPage = shaped< WindowPage >( {
	selectRequest: ( value ): value is WindowPage[ 'selectRequest' ] =>
		'function' === typeof value,
	requestSort: shaped( { field: isString, dir: isString } ),
	sortRequests: ( value ): value is WindowPage[ 'sortRequests' ] =>
		'function' === typeof value,
	revealRef: ( value ): value is WindowPage[ 'revealRef' ] =>
		isRecord( value ),
	windowAsks: isBoolean,
} );

/**
 * The page a Performance layout's block stands on.
 *
 * @return The page.
 */
export const usePerformancePage = () => usePage( isPerformancePage );

/**
 * The page a window layout's block stands on.
 *
 * @return The page.
 */
export const useWindowPage = () => usePage( isWindowPage );
