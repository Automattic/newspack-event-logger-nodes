/**
 * The editor for a rule field holding an array of strings, drawn as one token
 * field: the tags and the box they are typed into share the substrate's
 * `newspack-nodes-token-field` frame, and pressing anywhere in it puts the box
 * in focus. Type a value and press Enter, or blur the box, to add it as a tag;
 * click a tag's remove button, or press Backspace on an empty box, to take one
 * away; Clear all, at the row's end, takes every tag away. Escape drops what
 * was typed. Blank and duplicate values add nothing, and the whole array is
 * reported through `onChange` after every change.
 */

import { useState, useEffect, useCallback, useRef } from '@wordpress/element';
import { __ } from '@wordpress/i18n';
import TokenInput from '../../components/TokenInput';
import type { CommitInputProps } from '@newspack-nodes/shared/components/CommitInput';
import type { MouseEvent } from 'react';
import '../styles/tag-input.scss';

/**
 * Tag Input Field component, one token per value. Any other prop, such as the
 * `id` a label names or `aria-describedby`, goes to the box.
 *
 * @param props Component props.
 * @return Rendered component.
 */
export default function TagInputField( {
	initialValues = [],
	onChange,
	...boxProps
}: {
	/**
	 * Seeds the tag list at mount; later renders ignore it, so a caller
	 * showing a different list must remount the field.
	 */
	initialValues?: string[];
	/**
	 * Fired with the values array after every change; an unstable identity
	 * re-fires it on every parent render.
	 */
	onChange?: ( values: string[] ) => void;
} & Partial< Omit< CommitInputProps, 'onKeyDown' | 'onChange' > > ) {
	const [ values, setValues ] = useState( initialValues );

	// Skip the mount run so the initial render isn't reported as an edit.
	const didMountRef = useRef( false );

	useEffect( () => {
		if ( ! didMountRef.current ) {
			didMountRef.current = true;
			return;
		}
		if ( onChange ) {
			onChange( values );
		}
	}, [ values, onChange ] );

	/**
	 * Remove a value by index.
	 *
	 * @param index Value index to remove.
	 */
	const removeValue = useCallback( ( index: number ) => {
		setValues( ( prev ) => prev.filter( ( _, i ) => i !== index ) );
	}, [] );

	/**
	 * Add a typed value as a tag; a duplicate adds nothing.
	 *
	 * @param draft The trimmed typed value.
	 */
	const addValue = useCallback( ( draft: string ) => {
		setValues( ( prev ) =>
			prev.includes( draft ) ? prev : [ ...prev, draft ]
		);
	}, [] );

	const clearAll = useCallback( () => setValues( [] ), [] );

	/**
	 * Press on the frame's own space, not a tag or a button: the box takes
	 * focus, held so the press does not take it straight back.
	 *
	 * @param event The press.
	 */
	const focusBox = ( event: MouseEvent< HTMLDivElement > ) => {
		if ( event.target === event.currentTarget ) {
			event.preventDefault();
			event.currentTarget.querySelector( 'input' )?.focus();
		}
	};

	return (
		// eslint-disable-next-line jsx-a11y/no-static-element-interactions -- the box inside is the control; the frame only widens where a press lands.
		<div
			className="event-logger-tag-input newspack-nodes-token-field"
			onMouseDown={ focusBox }
		>
			<TokenInput
				tokens={ values }
				onRemove={ removeValue }
				value=""
				onCommit={ addValue }
				placeholder={ __(
					'Add a hook or event',
					'newspack-event-logger-nodes'
				) }
				{ ...boxProps }
				className="newspack-nodes-token-field__entry"
				onClear={ clearAll }
			/>
		</div>
	);
}
