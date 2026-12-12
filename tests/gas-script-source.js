'use strict';

// Extract the outer wrapper of a known GAS JavaScript partial from this repository.
// This is not an HTML parser or a filter for untrusted input.
function gasScriptSource(source) {
    const opening = '<script>';
    const closing = '</script>';
    const text = source.trim();
    if (
        text.length < opening.length + closing.length ||
        text.slice(0, opening.length).toLowerCase() !== opening ||
        text.slice(-closing.length).toLowerCase() !== closing
    )
        throw new Error('Expected a GAS JavaScript partial wrapped in <script> tags');
    return text.slice(opening.length, -closing.length);
}

module.exports = { gasScriptSource };
