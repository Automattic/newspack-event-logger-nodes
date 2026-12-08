/**
 * Shared rules constants — the single BLANK_RULE definition consumed by both the
 * settings editor (RulesAdmin) and the perf-dashboard "Log this URL" affordance.
 */

import { BLANK_RULE, isRulesDump } from '../constants';

describe( 'rules constants', () => {
	test( 'BLANK_RULE is a blank log rule with an empty id and inline hooks tier', () => {
		expect( BLANK_RULE ).toEqual( {
			id: '',
			pattern: '',
			action: 'log',
			auto_disable_threshold: 0,
			auto_protect_time_threshold: 0,
			significant_events: [],
			custom_events: [],
			hooks: [],
			hooks_in: 'inline',
			// Query spans are expensive; a blank rule asks for none.
			log_queries: false,
			log_http: false,
			log_plugin_loads: false,
			trace_hooks: false,
			trace_callers: 0,
			log_memory: false,
			flush_every_line: false,
			log_context: false,
			log_cache: false,
			log_resources: false,
			log_php_errors: false,
			// A blank rule logs every request it governs.
			sample_rate: 1,
			group_paths: false,
		} );
	} );

	describe( 'isRulesDump', () => {
		const rule = { ...BLANK_RULE, id: 'kea-8031', pattern: '/kea-8031' };

		test( 'reads a dump whose rules carry every field', () => {
			expect( isRulesDump( { rules: [ rule ] } ) ).toBe( true );
		} );

		test.each( [ 'sample_rate', 'log_php_errors', 'trace_callers' ] )(
			'refuses a rule missing %s',
			( field ) => {
				const partial = { ...rule };
				delete partial[ field ];
				expect( isRulesDump( { rules: [ partial ] } ) ).toBe( false );
			}
		);

		test( 'refuses a rule whose action is neither log nor skip', () => {
			expect(
				isRulesDump( { rules: [ { ...rule, action: 'tui-8031' } ] } )
			).toBe( false );
		} );
	} );
} );
