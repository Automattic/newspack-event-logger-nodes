/**
 * `dump_request`'s answer, which the Performance page's request window and
 * the station's Request tab both read: its type, and the guard each applies
 * at the substrate boundary, where the answer arrives untyped.
 */

import {
	arrayOf,
	isBoolean,
	isNumber,
	isRecord,
	isString,
	nullable,
	optional,
	shaped,
} from '@newspack-nodes/runtime/guards';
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

/** A list of objects, each a row its producer's tests hold. */
const isRecords = arrayOf( isRecord );

/** The record's text, flags and counts: the five always sent, the rest optional. */
const isScalars = shaped<
	Pick<
		RequestDetail,
		| 'url_hash'
		| 'flame_cut'
		| 'caveat'
		| 'folded'
		| 'duration_ms'
		| 'status_code'
		| 'error_status'
		| 'fatal_error'
		| 'fatal_file'
		| 'fatal_line'
		| 'fatal_plugin'
	>
>( {
	url_hash: isString,
	flame_cut: isBoolean,
	caveat: isString,
	folded: optional( isBoolean ),
	duration_ms: optional( isNumber ),
	status_code: optional( isNumber ),
	error_status: optional( isString ),
	fatal_error: optional( isString ),
	fatal_file: optional( isString ),
	fatal_line: optional( isNumber ),
	fatal_plugin: optional( isString ),
} );

/**
 * Whether an answer is `dump_request`'s: the fields
 * `Performance_CI_Node::load_request()` and `Findings` always write, of
 * their kinds, and each field of the record a view reads absent or of its
 * kind.
 *
 * @param answer The answer.
 * @return Whether it is.
 */
export const isRequestDetail = ( answer: unknown ): answer is RequestDetail =>
	isRecord( answer ) &&
	isRecords( answer.findings ) &&
	isRecords( answer.owners ) &&
	optional( isRecords )( answer.entries ) &&
	optional( isRecord )( answer.flame ) &&
	optional( nullable( isRecord ) )( answer.flame_data ) &&
	optional( isRecord )( answer.profiles ) &&
	isScalars( answer );
