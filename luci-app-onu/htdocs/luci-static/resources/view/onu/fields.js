// SPDX-License-Identifier: Apache-2.0

'use strict';
'require baseclass';

return baseclass.extend({
	/* form.Value does not forward maxlength to ui.Textfield. Keep its normal
	 * renderer and validation, including password reveal and saved values. */
	limit: function(option, maximum) {
		var renderWidget = option.renderWidget;
		option.maxlength = maximum;
		option.renderWidget = function() {
			return Promise.resolve(renderWidget.apply(this, arguments)).then(function(node) {
				var input = node.querySelector('input:not([type="hidden"])');
				if (input)
					input.setAttribute('maxlength', maximum);
				return node;
			});
		};
		return option;
	}
});
