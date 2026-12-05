/**
 * `dump_request`'s answer, which the Performance page's request window and
 * the station's Request tab both read: its type, and the guard each applies
 * at the substrate boundary, where the answer arrives untyped.
 */

import { __ } from '@wordpress/i18n';
import { isRecord, optionalIs } from '@newspack-nodes/runtime';
import type { ModelShape } from './hooks/useModel';
import type { LogEntry } from './utils/logEntryUtils';
import type { FindingRecord } from './components/FindingList';
import type { FlameNode } from './FlameGraph';
import type { RequestOwnerRow } from './OwnerTable';
import type { Profiles } from './RequestProfile';

/**
 * The stored request record, its flame and fold, and what `Findings` adds.
 * `dump_request` always sends the first five fields; the record's own are
 * optional, since each view reads its own and shows nothing where it is
 * absent.
 */
export interface RequestDetail {
	url_hash: string;
	flame_cut: boolean;
	findings: FindingRecord[];
	caveat: string;
	owners: RequestOwnerRow[];
	entries?: LogEntry[];
	flame?: FlameNode;
	flame_data?: FlameNode | null;
	folded?: boolean;
	profiles?: Profiles;
	duration_ms?: number;
	status_code?: number;
	error_status?: string;
	fatal_error?: string;
	fatal_file?: string;
	fatal_line?: number;
	fatal_plugin?: string;
	[ field: string ]: unknown;
}

/**
 * @param list A field.
 * @return Whether it is a list of objects.
 */
const isRecords = ( list: unknown ): boolean =>
	Array.isArray( list ) && list.every( isRecord );

/**
 * Whether an answer is `dump_request`'s: the fields
 * `Performance_CI_Node::load_request()` and `Findings` always write, of
 * their kinds, and each field of the record a view reads absent or of its
 * kind.
 *
 * @param answer The answer.
 * @return Whether it is.
 */
const isRequestDetail = ( answer: unknown ): answer is RequestDetail =>
	isRecord( answer ) &&
	'string' === typeof answer.url_hash &&
	'boolean' === typeof answer.flame_cut &&
	'string' === typeof answer.caveat &&
	isRecords( answer.findings ) &&
	isRecords( answer.owners ) &&
	optionalIs( answer.folded, 'boolean' ) &&
	optionalIs( answer.duration_ms, 'number' ) &&
	optionalIs( answer.status_code, 'number' ) &&
	optionalIs( answer.error_status, 'string' ) &&
	optionalIs( answer.fatal_error, 'string' ) &&
	optionalIs( answer.fatal_file, 'string' ) &&
	optionalIs( answer.fatal_line, 'number' ) &&
	optionalIs( answer.fatal_plugin, 'string' ) &&
	( undefined === answer.entries || isRecords( answer.entries ) ) &&
	( undefined === answer.flame || isRecord( answer.flame ) ) &&
	( undefined === answer.flame_data ||
		null === answer.flame_data ||
		isRecord( answer.flame_data ) ) &&
	( undefined === answer.profiles || isRecord( answer.profiles ) );

/** `eln/request-detail`'s model, its `dump_request` answer. */
export const REQUEST_DETAIL_MODEL: ModelShape< RequestDetail > = {
	fits: isRequestDetail,
	refusal: () =>
		__(
			'dump_request answered a record this dashboard does not read.',
			'newspack-event-logger-nodes'
		),
};
