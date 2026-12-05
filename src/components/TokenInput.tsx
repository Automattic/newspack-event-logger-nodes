/**
 * Removable tokens ahead of the shared `CommitInput` that adds them, in a row
 * of their own when given a row class and in the caller's row otherwise. The
 * Time field and the rule editor's tag input are both one.
 */

import { useId } from '@wordpress/element';
import { __, sprintf } from '@wordpress/i18n';
import CommitInput from '@newspack-nodes/shared/components/CommitInput';
import TagToken from './TagToken';
import type { CommitInputProps } from '@newspack-nodes/shared/components/CommitInput';

/** What the input takes beyond the `CommitInput` props it hands the box. */
interface TokenInputOptions {
	/** Each token's label, in order. */
	tokens: string[];
	/** Takes the token at an index away. */
	onRemove: ( index: number ) => void;
	/** The token row's class; without one the tokens join the caller's row. */
	rowClassName?: string;
	/**
	 * Takes every token away; a Clear all button shows beside the box while
	 * any is held, the two wrapping as one.
	 */
	onClear?: () => void;
}

/** The options, plus every `CommitInput` prop but `onKeyDown`, which is its own. */
type TokenInputProps = TokenInputOptions &
	Omit< CommitInputProps, 'onKeyDown' >;

/**
 * The input. Backspace in an empty box removes the last token, holding the
 * key, and only while a token exists; an empty field lets it through. A ×
 * or Clear all takes its own button away, so focus moves to the box first.
 *
 * @param props The options and the box's props.
 * @return The tokens and the box.
 */
export default function TokenInput( {
	tokens,
	onRemove,
	rowClassName,
	onClear,
	...commitInputProps
}: TokenInputProps ) {
	const mintedId = useId();
	const boxId = commitInputProps.id ?? mintedId;
	const toBox = ( take: () => void ) => () => {
		document.getElementById( boxId )?.focus();
		take();
	};
	const drawn = tokens.map( ( label, index ) => (
		<TagToken
			key={ index }
			label={ label }
			onRemove={ toBox( () => onRemove( index ) ) }
			removeLabel={ sprintf(
				// translators: %s: the token's label.
				__( 'Remove %s', 'newspack-event-logger-nodes' ),
				label
			) }
		/>
	) );
	const box = (
		<CommitInput
			{ ...commitInputProps }
			id={ boxId }
			onKeyDown={ ( event ) => {
				if (
					'Backspace' === event.key &&
					! event.currentTarget.value &&
					tokens.length
				) {
					event.preventDefault();
					onRemove( tokens.length - 1 );
				}
			} }
		/>
	);
	return (
		<>
			{ rowClassName
				? tokens.length > 0 && (
						<div className={ rowClassName }>{ drawn }</div>
				  )
				: drawn }
			{ onClear ? (
				<span className="event-logger-tag-entry">
					{ box }
					{ tokens.length > 0 && (
						<button
							type="button"
							className="button-link event-logger-tag-clear"
							onClick={ toBox( onClear ) }
						>
							{ __( 'Clear all', 'newspack-event-logger-nodes' ) }
						</button>
					) }
				</span>
			) : (
				box
			) }
		</>
	);
}
