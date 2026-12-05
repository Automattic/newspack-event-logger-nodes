/**
 * The aggregate time chart and the selectors that drive it.
 *
 * `BreakdownBar` holds the selects and the chips, `BreakdownChart` the chart
 * and what its answer is. The Performance page lays the two out as blocks of
 * their own, which page state joins; the URL window draws them as one panel,
 * `BreakdownControls`, whose bar sets the values its chart reads.
 */

import { useMemo } from '@wordpress/element';
import { __, sprintf } from '@wordpress/i18n';
import { SelectControl } from '@wordpress/components';

import { CHART_METRIC_OPTIONS } from '../constants';
import AggregateTimeChart from '../AggregateTimeChart';
import type { breakdownState } from '../AggregateTimeChart';
import type { BucketClick, BucketRange } from '../chartSlots';
import {
	chartDims,
	chipParts,
	filterValue,
	leavesSeriesOut,
	valueName,
} from '../chartSlots';
import TokenInput from '../../components/TokenInput';
import '../../settings/styles/tag-input.scss';

/** A select's or a chip box's choice. */
interface Option {
	label: string;
	value: string;
	suggested?: boolean;
}

/** What `BreakdownBar` takes. */
interface BreakdownBarProps {
	/** 'volume' | 'avg' | 'cumulative' | 'memory'. */
	metric: string;
	/** Metric setter. */
	setMetric: ( value: string ) => void;
	/** Selected first dimension, a value from `breakdownOptions`. */
	breakdown: string;
	/** First dimension setter. */
	setBreakdown: ( value: string ) => void;
	/** Selected second dimension; '' for none. */
	thenBy: string;
	/** Second dimension setter. */
	setThenBy: ( value: string ) => void;
	/**
	 * `{ label, value }` dimension choices: what still splits inside the
	 * caller's scope.
	 */
	breakdownOptions: Option[];
	/** The filter chips, each `field=value`. */
	chips: string[];
	/** Receives the chips an edit leaves. */
	setChips: ( chips: string[] ) => void;
	/** `{ label, value }` fields a chip may name. */
	chipOptions: Option[];
	/**
	 * `{ label, value }` server choices; null renders no Server select, and
	 * `[]` is truthy, so it renders an empty one.
	 */
	serverOptions?: Option[] | null;
	/** Selected server name, or '' for all servers. */
	serverFilter?: string;
	/** Server filter setter, required alongside `serverOptions`. */
	setServerFilter?: ( value: string ) => void;
	/**
	 * True while the chart's read is out, which a Loading pill beside the
	 * selects says.
	 */
	loading?: boolean;
}

/** What `BreakdownChart` takes. */
interface BreakdownChartProps {
	/** The caller's `breakdownState()` read: `{ state, series, groups }`. */
	breakdownRead: ReturnType< typeof breakdownState >;
	/** The bucket keys the answer read, which the chart's axis is. */
	slots: string[] | null;
	/** Untranslated placement name for the chart; see AggregateTimeChart. */
	storageKey: string;
	/** The chart's metric. */
	metric: string;
	/** Its dimensions. */
	dims: string[];
	/** `{ label, value }` dimension choices, which name the dimensions. */
	breakdownOptions: Option[];
	/** Already-translated refusal printed under the chart. */
	error?: string | null;
	/** Already-translated caveat printed under the chart. */
	note?: string | null;
	/** Selected server name, or '' for all servers. */
	serverFilter?: string;
	/**
	 * Receives the bucket key a click on the chart lands on, and
	 * `{ additive }`.
	 */
	onSlotClick?: BucketClick;
	/**
	 * Receives the bucket keys a drag on the chart spans, and `{ additive }`.
	 */
	onSlotRange?: BucketRange;
	/** The selected bucket keys the chart shades. */
	selectedBuckets: string[];
}

/**
 * Why a chip is refused, or null for one it takes: a chip is `field=value`
 * or `field!=value`, the field one `options` offers in any case and the
 * value not empty. The page judges a linked `?chip=` by it too, so the
 * editor and the address bar take one set.
 *
 * @param draft   The trimmed draft.
 * @param options The chip fields.
 * @return The refusal.
 */
export const chipRefusal = (
	draft: string,
	options: Option[]
): string | null => {
	const { field, value } = chipParts( draft );
	if ( '' === field || '' === value ) {
		return __(
			'Type a filter as field=value, or field!=value to leave it out.',
			'newspack-event-logger-nodes'
		);
	}
	const known = field.toLowerCase();
	return options.some( ( option ) => option.value === known )
		? null
		: sprintf(
				// translators: %s: the field name typed.
				__(
					'No field %s to filter on.',
					'newspack-event-logger-nodes'
				),
				field
		  );
};

/**
 * A chip as the answer spells it, its field lowercase and its value as the
 * answer names it, so a typed or linked `Status_Class!=5xx` leaves out what
 * a `5xx` series names. The editor commits through it and the page restores
 * a linked `?chip=` through it, so the two spell one chip one way.
 *
 * @param draft A chip `chipRefusal()` takes.
 * @return The chip, its value as `query` matches it.
 */
const chipOf = ( draft: string ): string => {
	const { field, negated, value } = chipParts( draft );
	const known = field.toLowerCase();
	return `${ known }${ negated ? '!' : '' }=${ filterValue( known, value ) }`;
};

/**
 * Chips as one list: each spelled as `chipOf()` spells it, and each once,
 * as the page restores linked chips.
 *
 * @param drafts Chips `chipRefusal()` takes, each `field=value`.
 * @return The chips, in first-seen order.
 */
export const chipsOf = ( drafts: string[] ): string[] => [
	...new Set( drafts.map( chipOf ) ),
];

/**
 * The filter chips: each a `field=value` the chart's question matches, or a
 * `field!=value` it leaves out, and the URL table's or the URL modal's list
 * with it, shown as `Field = value` or `Field ≠ value` — a status class as
 * `5xx` — and the box a typed one is added through.
 *
 * @param props Component props.
 * @return The chips and their box.
 */
function FilterChips( {
	chips,
	onChange,
	options,
}: {
	/** The chips, each `field=value` as `query` takes a filter. */
	chips: string[];
	/** Receives the chips an addition or a removal leaves. */
	onChange: ( chips: string[] ) => void;
	/**
	 * The fields a chip may name; the box suggests those not
	 * `suggested: false`.
	 */
	options: Option[];
} ) {
	const label = ( chip: string ) => {
		const { field, negated, value } = chipParts( chip );
		const named = options.find( ( option ) => option.value === field );
		return `${ named?.label ?? field } ${
			negated ? '≠' : '='
		} ${ valueName( field, value ) }`;
	};
	return (
		<div className="event-logger-tag-container horizontal event-logger-chip-filter">
			<TokenInput
				tokens={ chips.map( label ) }
				onRemove={ ( index ) =>
					onChange( chips.filter( ( _, at ) => at !== index ) )
				}
				value=""
				validate={ ( draft ) => chipRefusal( draft, options ) }
				refuseWhileTyping={ false }
				onCommit={ ( draft ) => {
					const chip = chipOf( draft );
					if ( ! chips.includes( chip ) ) {
						onChange( [ ...chips, chip ] );
					}
				} }
				commitOnBlur={ false }
				suggestions={ options
					.filter( ( option ) => false !== option.suggested )
					.map( ( option ) => ( {
						value: `${ option.value }=`,
						label: option.label,
					} ) ) }
				aria-label={ __( 'Filter', 'newspack-event-logger-nodes' ) }
				placeholder={ __(
					'Filter, e.g. status_class=5xx',
					'newspack-event-logger-nodes'
				) }
			/>
		</div>
	);
}

/**
 * Draws a Server select where the caller offers one, then Metric, Breakdown
 * and Then by, with the filter chips filling the rest of their row: the bar
 * whose values the aggregate chart beneath it reads.
 *
 * @param props Component props.
 * @return Rendered bar.
 */
export function BreakdownBar( {
	metric,
	setMetric,
	breakdown,
	setBreakdown,
	thenBy,
	setThenBy,
	breakdownOptions,
	chips,
	setChips,
	chipOptions,
	serverOptions = null,
	serverFilter = '',
	setServerFilter,
	loading = false,
}: BreakdownBarProps ) {
	return (
		<div
			className="event-logger-chart-controls"
			style={ {
				display: 'flex',
				gap: '16px',
				margin: '12px 0',
				alignItems: 'flex-end',
				flexWrap: 'wrap',
			} }
		>
			{ serverOptions && (
				<SelectControl
					__next40pxDefaultSize
					label={ __( 'Server', 'newspack-event-logger-nodes' ) }
					value={ serverFilter }
					options={ serverOptions }
					onChange={ setServerFilter }
					style={ { minWidth: '180px' } }
				/>
			) }
			<SelectControl
				__next40pxDefaultSize
				label={ __( 'Metric', 'newspack-event-logger-nodes' ) }
				value={ metric }
				options={ CHART_METRIC_OPTIONS }
				onChange={ setMetric }
				style={ { minWidth: '180px' } }
			/>
			<SelectControl
				__next40pxDefaultSize
				label={ __( 'Breakdown', 'newspack-event-logger-nodes' ) }
				value={ breakdown }
				options={ breakdownOptions }
				onChange={ setBreakdown }
				style={ { minWidth: '140px' } }
			/>
			<SelectControl
				__next40pxDefaultSize
				label={ __( 'Then by', 'newspack-event-logger-nodes' ) }
				value={ thenBy }
				options={ [
					{
						label: __( 'None', 'newspack-event-logger-nodes' ),
						value: '',
					},
					...breakdownOptions.filter(
						( option ) => option.value !== breakdown
					),
				] }
				onChange={ setThenBy }
				style={ { minWidth: '140px' } }
			/>
			{ loading && <LoadingPill /> }
			<FilterChips
				chips={ chips }
				onChange={ setChips }
				options={ chipOptions }
			/>
		</div>
	);
}

/**
 * The Loading pill that says a chart's read is out.
 *
 * @return The pill.
 */
export function LoadingPill() {
	return (
		<span
			className="newspack-nodes-status"
			style={ { fontSize: '12px', paddingBottom: '8px' } }
		>
			{ __( 'Loading…', 'newspack-event-logger-nodes' ) }
		</span>
	);
}

/**
 * What the aggregate chart's answer is: the refusal, the empty-dimension
 * line, a caveat, and the chart.
 *
 * The caller's one `breakdownState()` read yields both the state and the
 * series the chart draws, so the blank frame and the line beneath it cannot
 * disagree. Where the answer ranked more series than the chart holds, the
 * chart says how many it draws of how many.
 *
 * @param props Component props.
 * @return Rendered chart.
 */
export function BreakdownChart( {
	breakdownRead,
	slots,
	storageKey,
	metric,
	dims,
	breakdownOptions,
	error = null,
	note = null,
	serverFilter = '',
	onSlotClick,
	onSlotRange,
	selectedBuckets,
}: BreakdownChartProps ) {
	// A refusal is terminal: it is why the dimension never arrived.
	const state = error ? 'error' : breakdownRead.state;
	const dimension = dims
		.map(
			( dim ) =>
				breakdownOptions.find( ( option ) => option.value === dim )
					?.label ?? dim
		)
		.join( ' × ' );
	return (
		<>
			{ error && (
				<p className="newspack-nodes-status is-error">{ error }</p>
			) }
			{ 'empty' === state && (
				<p className="newspack-nodes-status">
					{ sprintf(
						// translators: %s: the breakdown dimensions' labels, e.g. User Agent.
						__(
							'No %s data in this window.',
							'newspack-event-logger-nodes'
						),
						dimension
					) }
				</p>
			) }
			{ note && <p className="newspack-nodes-status">{ note }</p> }
			<AggregateTimeChart
				series={ breakdownRead.series }
				slots={ slots }
				storageKey={ storageKey }
				metric={ metric }
				dims={ dims }
				partial={ leavesSeriesOut(
					breakdownRead.series,
					breakdownRead.groups
				) }
				serverFilter={ serverFilter }
				onSlotClick={ onSlotClick }
				onSlotRange={ onSlotRange }
				selectedBuckets={ selectedBuckets }
			/>
		</>
	);
}

/**
 * The bar and the chart it drives, as one panel: the URL window draws it.
 *
 * Mounted unconditionally, because the selects are the only way out of a
 * dimension with no rows, a read still in flight or a refused reply. The
 * panel says which of those three it has: a Loading pill beside the
 * selects, the refusal and the empty-dimension line under the chart.
 *
 * @param props `BreakdownBar`'s props and `BreakdownChart`'s; `loading` is true while a read is out. It is not `pending`: a periodic refresh keeps the previous series drawn and still says the read is out.
 * @return Rendered panel.
 */
export default function BreakdownControls(
	props: BreakdownBarProps & Omit< BreakdownChartProps, 'dims' >
) {
	const { breakdown, thenBy, breakdownRead, error = null, loading } = props;
	const dims = useMemo(
		() => chartDims( { breakdown, thenBy } ),
		[ breakdown, thenBy ]
	);
	const pending = ! error && 'pending' === breakdownRead.state;
	return (
		<div className="event-logger-aggregate-chart">
			<BreakdownBar { ...props } loading={ loading || pending } />
			<BreakdownChart { ...props } dims={ dims } />
		</div>
	);
}
