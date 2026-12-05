/**
 * The sortable column header the overview tables share.
 *
 * The caret is its own element with no space before it, so it can never wrap
 * onto a line of its own beneath the label; its gap is the caret's margin.
 */

import { useState, useCallback } from '@wordpress/element';

/** The caret each sort direction draws. */
const CARETS: Partial< Record< string, string > > = { asc: '▲', desc: '▼' };

/**
 * One column header that sorts, carrying the caret for the current sort.
 *
 * The parent owns the sort: this reports the click and draws the direction
 * it is handed.
 *
 * @param props Component props.
 * @return Header element.
 */
export default function SortHeaderButton( {
	field,
	label,
	dir = null,
	variant = '',
	onSort,
}: {
	/** Sort field this header stands for. */
	field: string;
	/** Already-translated column label. */
	label: string;
	/** 'asc' or 'desc' on the sorted column; null on every other. */
	dir?: string | null;
	/** Alignment modifier: 'numeric', 'center' or ''. */
	variant?: string;
	/** Receives `field` on click. */
	onSort: ( field: string ) => void;
} ) {
	const caret = dir ? CARETS[ dir ] : undefined;
	return (
		<button
			type="button"
			data-field={ field }
			className={ `newspack-nodes-sortable-header-button event-logger-table__header-btn newspack-nodes-table__cell${
				variant ? ` event-logger-table__header-btn--${ variant }` : ''
			}` }
			onClick={ () => onSort( field ) }
		>
			{ label }
			{ caret && (
				<span className="event-logger-table__sort-caret">
					{ caret }
				</span>
			) }
		</button>
	);
}

/**
 * A table's own column sort, as the overview's URL tables sort: a second
 * click on the sorted column flips it, and a new column sorts descending.
 *
 * `sorted` reads each row's value through `valueOf`, comparing strings by
 * locale and anything else as a number; equal rows keep their order.
 *
 * @param field The column the rows first sort by.
 * @return The sort.
 */
export function useColumnSort( field: string ): {
	sorted: < Row >(
		rows: Row[],
		valueOf: ( row: Row, field: string ) => string | number
	) => Row[];
	dirOf: ( field: string ) => string | null;
	onSort: ( field: string ) => void;
} {
	const [ sort, setSort ] = useState( { field, dir: 'desc' } );
	const onSort = useCallback(
		( next: string ) =>
			setSort( ( current ) =>
				current.field === next
					? {
							field: next,
							dir: 'desc' === current.dir ? 'asc' : 'desc',
					  }
					: { field: next, dir: 'desc' }
			),
		[]
	);
	const dirOf = ( name: string ) => ( sort.field === name ? sort.dir : null );
	const sorted = < Row, >(
		rows: Row[],
		valueOf: ( row: Row, field: string ) => string | number
	): Row[] => {
		const sign = 'asc' === sort.dir ? 1 : -1;
		return [ ...rows ].sort( ( a, b ) => {
			const x = valueOf( a, sort.field );
			const y = valueOf( b, sort.field );
			return (
				sign *
				( 'string' === typeof x
					? x.localeCompare( String( y ) )
					: x - Number( y ) )
			);
		} );
	};
	return { sorted, dirOf, onSort };
}
