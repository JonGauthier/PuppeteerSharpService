(() => {
	// We store our final ATF CSS in this variable.
	let atfCss = '';

	const regex = {
		pseudo_class: /:visited|:+before|:+after/g,
		media_sz: /\b(?:min|max)-width\s*:\s*\d+px/
	};

	// --- Utility: Check if a stylesheet should be skipped ---
	function shouldSkipSheet(sheet) {
		// Skip embedded stylesheets.
		if (sheet.href) {
			// Check for external domains.
			try {
				const url = new URL(sheet.href);
				if (url.host !== location.host) return true;
			} catch (e) {
				// If parsing fails, skip the sheet.
				return true;
			}
		} else return true;
		return false;
	}


	/**
	 * Splits a selector string on commas that are NOT inside parentheses.
	 * E.g. "h1, h2, :is(h3, h4, .foo) > em" becomes:
	 * ["h1", "h2", ":is(h3, h4, .foo) > em"]
	 */
	function splitOnTopLevelCommas(selector) {
		const parts = [];
		let current = '';
		let depth = 0;

		for (let i = 0; i < selector.length; i++) {
			const c = selector[i];
			if (c === '(') {
				depth++;
				current += c;
			} else if (c === ')') {
				depth--;
				current += c;
			} else if (c === ',' && depth === 0) {
				parts.push(current.trim());
				current = '';
			} else {
				current += c;
			}
		}
		if (current.trim()) {
			parts.push(current.trim());
		}
		return parts;
	}

	// Gather all elements above the fold.
	const getAboveFoldElements = () => {
		window.scrollTo(0, 0); // Ensure we start at the top.
		const limit = window.innerHeight * 1.25;
		const els = [];
		Array.from(document.querySelectorAll('*')).forEach(el => {
			const props = el.getBoundingClientRect();
			if ((props.top < limit && props.width !== 0) || el.closest('[class*="hd-"]')) els.push(el);
		});
		return els;
	};

	// Flatten a single CSSRule (or nested CSSRule) into top-level rules.
	// Returns an array of { selector, cssText } objects that are valid flattened rules.
	const flattenRule = (rule, aboveFoldEls, parentSelector = '', mediaRootsMap, parentMatched) => {
		const results = [];

		// If this is a media rule, we handle it separately.
		if (rule.type === CSSRule.MEDIA_RULE) {

			// We'll flatten each subrule, but keep them under this media's umbrella
			const mediaSubrules = [];
			const conditionText = rule.conditionText; // e.g. (max-width: 600px)

			if (!regex.media_sz.test(conditionText) || /prefers-reduced-motion/.test(conditionText)) return [];

			for (const subRule of rule.cssRules) {
				// If we find :root inside a media, handle specially
				if (subRule.selectorText === ':root') {
					// Extract the portion inside { ... }
					const raw = subRule.cssText.split('{').pop().split('}')[0].trim();
					if (raw) {
						// Store this :root under conditionText, so we can output later
						if (!mediaRootsMap?.has(conditionText)) {
							mediaRootsMap.set(conditionText, []);
						}
						mediaRootsMap.get(conditionText).push(raw);
					}
					continue; // skip normal flattening for :root
				}

				// Otherwise flatten as normal
				mediaSubrules.push(...flattenRule(subRule, aboveFoldEls, '', mediaRootsMap));
			}

			// Filter out any subrules that didn't match
			const validSubrules = mediaSubrules.filter(r => r.matched);
			if (validSubrules.length > 0) {
				results.push({
					isMedia: true,
					media: conditionText,
					rules: validSubrules
				});
			}
			return results;

		}
		// If there's no selectorText or it's a keyframe, ignore it.
		if (!rule.selectorText || rule.type === CSSRule.KEYFRAMES_RULE) {
			return results;
		}

		// Root declarations go elsewhere, so skip them here
		if (rule.selectorText === ':root') {
			// We'll handle them in gatherRoots() below
			return results;
		}

		// Skip :hover, :focus for ATF
		if (rule.selectorText.includes(':hover') || rule.selectorText.includes(':focus')) {
			return results;
		}

		// Handle nested rules by flattening them
		let baseSelector = parentSelector ? combineSelectorsMultiple(parentSelector, rule.selectorText) : rule.selectorText;

		// Now decide if the *current* rule matches any above-fold element.
		// We test each comma-separated piece. If any piece matches, we consider it used.
		const simplifiedSelector = baseSelector.replace(regex.pseudo_class, '');
		const doesMatch = checkIfSelectorMatches(aboveFoldEls, simplifiedSelector);

		// If there's further nesting, flatten it.
		let flattenedChildren = [];
		if (rule.cssRules && rule.cssRules.length > 0) {
			Array.from(rule.cssRules).forEach(nested => {
				// If it's a nested @container or @media, don't make the recursive call.
				if ((nested.containerQuery || nested.type === CSSRule.MEDIA_RULE) && doesMatch) return;
				flattenedChildren.push(...flattenRule(nested, aboveFoldEls, baseSelector, mediaRootsMap, doesMatch));
			});
		}

		if (doesMatch) {
			const cssText = extractRuleCSS(rule);
			results.push({
				isMedia: false,
				matched: true,
				selector: baseSelector,
				cssText
			});
		}

		// Include any flattened child rules that matched
		// Child rules themselves might have matched but parent didn't,
		// or vice versa. We'll combine them all in the final pass.
		flattenedChildren.forEach(child => {
			if (child.matched) {
				results.push(child);
			}
		});

		return results;
	};

	// Flatten sub rules.
	function flattenSubSelector(parentSelector, subRule) {
		// If we don't have a selector, return. 
		if (!subRule.selectorText) return '';
		// If we don't have a parent, just take the current rule. 
		if (!parentSelector) return subRule.selectorText;
		// If we have a parent and selector, let's combine them.
		return combineSelectorsMultiple(parentSelector, subRule.selectorText);
	}

	// Combine a parentSelector and childSelector.
	function combineSelectorsMultiple(parentSelector, childSelector) {
		const parentParts = splitOnTopLevelCommas(parentSelector);
		const childParts = splitOnTopLevelCommas(childSelector);

		const out = [];
		for (let pPart of parentParts) {
			pPart = pPart.trim();
			for (let cPart of childParts) {
				cPart = cPart.trim();
				if (cPart.startsWith('&')) {
					// e.g. "&.alt-bg" => ".lt-bg.alt-bg"
					// or => ".dk-bg :is(...) .alt-bg"
					out.push(pPart + cPart.slice(1));
				} else {
					// e.g. ".ulk-bg" => ".lt-bg .ulk-bg"
					out.push(pPart + ' ' + cPart);
				}
			}
		}

		// Join them all with commas.
		return out.map(s => s.trim()).join(', ');
	}

	// Check if any part of a comma-separated selector matches above-fold elements
	const checkIfSelectorMatches = (els, sel) => {
		// Split out rules with more than one selector.
		const selParts = splitOnTopLevelCommas(sel);
		// If any element matches any part, we consider it used.
		for (let part of selParts) {
			for (let el of els) {
				if (el.matches(part)) {
					return true;
				}
			}
		}
		return false;
	};

	// Extract the textual CSS from a rule, ignoring nested blocks (since we flatten).
	const extractRuleCSS = rule => {
		const raw = rule.cssText;

		let clean = raw.split('{')[1].split(";").slice(0, -1).join(';');
		if (clean.length > 0) clean += ';';

		// Look for nested media and container queries. Include them.
		const nestedMedCon = Array.from(rule.cssRules).filter(css => css.type === CSSRule.MEDIA_RULE || css.containerQuery);
		nestedMedCon.forEach(nest => clean += ' ' + nest.cssText);

		// Tidy up formatting.
		clean = clean.replace(/;/g, ';\n\t');
		return clean.trim();
	};

	// Gather all :root variables from each style sheet. 
	const gatherRoots = () => {
		let rootDeclarations = [];
		Array.from(document.styleSheets).forEach(sheet => {

			// Skip that are already embedded or are externally sourced. 
			if (shouldSkipSheet(sheet)) return;

			let rules;
			try {
				rules = sheet.rules;
			} catch (ex) {
				return; // cross-origin or invalid
			}
			if (!rules) return;

			Array.from(rules).forEach(r => {
				if (r.selectorText === ':root') {
					// Grab the portion inside { }.
					const raw = r.cssText.split('{').pop().split('}')[0];
					rootDeclarations.push(raw.trim());
				}
			});
		});
		if (rootDeclarations.length) {
			return `:root {\n  ${rootDeclarations.join('\n  ')}\n}\n\n`;
		}
		return '';
	};

	function parseMediaCondition(cond) {
		// Trim parentheses.
		const cleaned = cond.trim().replace(/^(\(|\))|(\(|\))$/g, '').trim();

		// Attempt to match either "min-width: ###px" or "max-width: ###px".
		const match = cleaned.match(/\b(min-width|max-width)\s*:\s*(\d+)px/);
		if (!match) {
			// No recognized min/max in px, treat it as "other".
			return {
				type: 'other',
				px: 0
			};
		}

		const type = match[1] === 'min-width' ? 'min' : 'max';
		const px = parseInt(match[2], 10);
		return {
			type,
			px
		};
	}

	// Sort the medias by type and size.
	function compareMediaConditions(a, b) {
		const parsedA = parseMediaCondition(a);
		const parsedB = parseMediaCondition(b);

		// Priority order: min -> max -> other
		const order = {
			min: 1,
			max: 2,
			other: 3
		};
		const orderA = order[parsedA.type];
		const orderB = order[parsedB.type];

		if (orderA !== orderB) {
			// If different types (e.g., min vs max, or min vs other), that decides
			return orderA - orderB;
		}

		// If the same type:
		if (parsedA.type === 'min') {
			// Ascending by px
			return parsedA.px - parsedB.px;
		} else if (parsedA.type === 'max') {
			// Descending by px
			return parsedB.px - parsedA.px;
		} else {
			return 0;
		}
	}

	// Do it!!!
	const autoAtfFlattened = () => {
		const aboveFoldEls = getAboveFoldElements();
		let allFlattenedRules = [];
		let collectedMedia = [];
		// Map media => array of :root declarations
		let mediaRootsMap = new Map();

		// Gather :root variables
		atfCss = gatherRoots();

		// Loop through all style sheets
		Array.from(document.styleSheets).forEach(sheet => {

			// Skip sheets we don't want, are already embedded, or are externally sourced. 
			if (shouldSkipSheet(sheet)) return;

			let rules;
			try {
				rules = sheet.rules;
			} catch (ex) {
				// e.g. cross-origin
				rules = null;
			}
			if (!rules) return;

			// For each top-level rule, flatten
			Array.from(rules).forEach(rule => {
				const flattened = flattenRule(rule, aboveFoldEls, '', mediaRootsMap);
				allFlattenedRules.push(...flattened);
			});
		});

		// Separate media vs non-media.
		const normalRules = allFlattenedRules.filter(r => !r.isMedia && r.matched);
		const mediaRules = allFlattenedRules.filter(r => r.isMedia);

		// Build up the normal rules first.
		let normalBlock = '';
		// We'll use a simple set to avoid duplicates.
		const normalSet = new Set();
		normalRules.forEach(r => {
			const sel = (r.selector || '').trim();
			const css = (r.cssText || '').trim();

			// Skip any rules that have no selector or no declarations
			if (!sel || !css) return;

			const ruleStr = `${sel} {\n\t${css}\n}\n`;
			if (!normalSet.has(ruleStr)) {
				normalSet.add(ruleStr);
			}
		});
		normalBlock = [...normalSet].join('\n');

		atfCss += normalBlock;

		// Build media blocks (non-:root)
		const mediaMap = new Map();
		for (const m of mediaRules) {
			const condition = m.media;
			if (!mediaMap.has(condition)) {
				mediaMap.set(condition, []);
			}
			mediaMap.get(condition).push(...m.rules);
		}

		// Sort the array by the key (bp) using the compare function
		const mediaArray = Array.from(mediaMap.entries());
		mediaArray.sort((a, b) => compareMediaConditions(a[0], b[0]));

		for (const [bp, mRules] of mediaArray) {
			let block = `\n@media ${bp} {\n`;
			const ruleSet = new Set();
			mRules.forEach(r => {
				const ruleStr = `  ${r.selector} {\n\t${r.cssText}\n  }\n`;
				ruleSet.add(ruleStr);
			});

			block += [...ruleSet].join('');

			// also see if we have :root for this media
			if (mediaRootsMap.has(bp)) {
				// combine all :root decls for this media
				const rootDecls = mediaRootsMap.get(bp);
				if (rootDecls.length > 0) {
					block += `  :root {\n    ${rootDecls.join('\n    ')}\n  }\n`;
				}
			}
			block += '}\n';
			atfCss += block;
		}

		console.log(atfCss);
		return atfCss;
	}
	// Expose a function to call
	window.autoAtfFlattened = autoAtfFlattened;

})();