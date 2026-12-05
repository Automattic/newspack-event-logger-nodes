/**
 * A removable token: a label and a close-icon button. `TokenInput` draws one
 * per token in its row.
 */

import { Button } from '@wordpress/components';
import { closeSmall } from '@wordpress/icons';
import './TagToken.scss';

/**
 * The token carries `newspack-nodes-badge` beside its own class: the shared
 * badge paints it — background, radius and the inset ring — while
 * `TagToken.scss` contributes only geometry.
 *
 * @param props Component props.
 * @return The token.
 */
export default function TagToken( {
	label,
	onRemove,
	removeLabel,
}: {
	/** The token's text. */
	label: string;
	/** Takes the token away. */
	onRemove: () => void;
	/** The remove button's title and accessible name. */
	removeLabel: string;
} ) {
	return (
		<span className="event-logger-tag-token newspack-nodes-badge">
			<span className="event-logger-tag-text">{ label }</span>
			<Button
				icon={ closeSmall }
				iconSize={ 16 }
				onClick={ onRemove }
				title={ removeLabel }
				className="event-logger-tag-remove"
			/>
		</span>
	);
}
