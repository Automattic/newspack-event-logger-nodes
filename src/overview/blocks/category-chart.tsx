/**
 * The category chart block: time, events and time per event by category,
 * under the page's server filter. A click or a drag on any of its charts
 * writes `buckets`, as the aggregate chart's does. An answer holding no
 * category says so.
 */

import { useMemo } from '@wordpress/element';
import { __ } from '@wordpress/i18n';
import Skeleton from '@newspack-nodes/shared/components/Skeleton';
import CategoryTimeChart from '../CategoryTimeChart';
import {
	answerSlots,
	decodeRows,
	hasRows,
	useBucketSelection,
} from '../chartSlots';
import { CATEGORY_MEASURES } from '../constants';
import { useModel } from '../hooks/useModel';
import { isText, usePageSlot } from '../hooks/usePageSlot';
import { useFilter } from './pageQuestions';
import { CHART_MODEL } from '../sources';

/**
 * @return The charts.
 */
function View() {
	const [ server ] = usePageSlot( 'server', isText );
	const [ buckets, setBuckets ] = useFilter( 'buckets', isText );
	const { model, error } = useModel(
		'eln/categories',
		{ server },
		CHART_MODEL
	);
	const answer = model?.data ?? null;
	const slots = useMemo( () => answerSlots( answer ), [ answer ] );
	const [ selected, pick, pickRange ] = useBucketSelection(
		buckets,
		setBuckets,
		slots
	);
	const empty = useMemo(
		() =>
			! answer ||
			! hasRows(
				decodeRows( answer, [ 'category' ], CATEGORY_MEASURES )
			),
		[ answer ]
	);
	if ( error ) {
		return <p className="newspack-nodes-status is-error">{ error }</p>;
	}
	if ( ! model ) {
		return <Skeleton shape="line" count={ 1 } />;
	}
	if ( empty ) {
		return (
			<p className="newspack-nodes-status">
				{ __(
					'No category data in this window.',
					'newspack-event-logger-nodes'
				) }
			</p>
		);
	}
	return (
		<div>
			<CategoryTimeChart
				storageKey="event-logger-overview-chart-category"
				data={ answer }
				slots={ slots }
				onSlotClick={ pick }
				onSlotRange={ pickRange }
				selectedBuckets={ selected }
			/>
		</div>
	);
}

export default { View };
