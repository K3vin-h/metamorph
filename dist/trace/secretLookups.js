"use strict";
// A call that looks something up is given the name of what it reads, not a value: the selector of a field, a
// key of the settings, a translation key, a path. Only these are left readable, and only what reads as such:
// every other call keeps hiding its strings.
const { passwordShaped, hidePasswords } = require("./passwordShape.js");

// a selector or an element's id, whatever it says
const SELECTS = /^(?:querySelector(?:All)?|getElementById|getElementsBy(?:ClassName|TagName|Name)|createElement|closest|\$\$?|jQuery|find_elements?(?:_by_\w{1,20})?|[Ff]indElements?(?:By\w{1,20})?|findViewById|FindName|FindControl|get_element_by_id|(?:get|query|find)(?:All)?By(?:TestId|Role|Text|LabelText|PlaceholderText|Label|Placeholder)|get_by_\w{1,20}|locator|select_one|wait_for_selector|waitForSelector|require|import_module)$/;
// the first string is the key; what stands behind it may be the value used when there is none
const READS_KEY = /^(?:get|Get|getattr|getProperty|get_property|getParameter|get_parameter|getHeader|get_header|getString|getItem|getAttribute|get_attribute|GetSection|GetValue|GetConnectionString|getConfig|get_config|config|env|input|header)$/;
const TRANSLATES = /^(?:t|tr|_|__|gettext|trans|translate|formatMessage)$/;
const PROMPTS = /^(?:input|raw_input|getpass|prompt|question|[Rr]ead[Ll]ine)$/;
// what a prompt says to a person: it ends in a colon or a question mark, or asks
const SAID = /[:?] ?$|^(?:Enter|Type|Please|Confirm|Choose|Re-?enter) /;
const JOINS = /^(?:join|Combine|resolve)$/;
const OPENS = /^(?:open|fopen|readFile|readFileSync|createReadStream|ReadAllText|ReadAllLines|file_get_contents|Path)$/;

// words with a small number at most, joined as keys are: "x-request-id", "app.name", "Jwt:Issuer"
const KEY_NAME = /^(?=.{1,60}$)_{0,2}[A-Za-z]{1,30}\d{0,3}(?:(?:[._:/-]|__)[A-Za-z]{1,30}\d{0,3}){0,8}_{0,2}$/;
// a path said as one, or a file by its ending
const FILE = /^(?:~|\.{1,2})?\/[\w./-]{0,200}$|^[\w.~/-]{0,200}\.(?:json|ya?ml|txt|env|pem|key|conf|cfg|ini|toml|xml|csv|properties|html?)$/i;

const names = (literal) => KEY_NAME.test(literal) && !passwordShaped(literal);
// what the screen says in a sentence, or the dotted key it is looked up by
const SENTENCE = /^[A-Z][^ ]{0,40} /;
// nothing stands before the string in its brackets, or only what says how to find it
const FIRST = /^\s{0,200}(?:(?:By|AppiumBy|MobileBy)\.\w{1,20}(?:\(|,)\s{0,200})?$/;

// Does it hold nothing shaped like a password? If it does, no call makes it a name.
const isPlain = (literal) => hidePasswords(literal) === literal && !passwordShaped(literal);

// Is the string at `at` (its quote) typed nowhere: a selector, or what a prompt says to the person?
const isNotTyped = (text, at, literal) => {
    const callee = /(\$\$?|[A-Za-z_]\w{0,40})\($/.exec(text.slice(Math.max(0, at - 44), at))?.[1] ?? "";
    return (SELECTS.test(callee) || SAID.test(literal) && PROMPTS.test(callee)) && isPlain(literal);
};

// Is the literal in the brackets of a call of `callee` only a name? `before` is what stands between the
// bracket and it: but for a path, only the first argument is taken for one.
function isLookupArgument(callee, before, literal) {
    if (!isPlain(literal))
        return false;
    if (JOINS.test(callee))
        return !before.includes("(") && FILE.test(literal);
    if (!FIRST.test(before))
        return false;
    if (SELECTS.test(callee))
        return true;
    if (PROMPTS.test(callee))
        return SAID.test(literal);
    if (TRANSLATES.test(callee))
        return SENTENCE.test(literal) || /[.:]/.test(literal) && names(literal);
    if (OPENS.test(callee))
        return FILE.test(literal);
    return READS_KEY.test(callee) && names(literal);
}

const LITERAL = /(["'`])((?:(?!\1)[^\\\n]|\\.){0,300})\1/dg;

// What stands in the brackets opened just before `open`: up to the one that closes, quotes stepped over.
// Where it ends; closed is false when no bracket closes it within 600 characters.
function argumentsAt(text, open) {
    const inside = text.slice(open, open + 600);
    let depth = 1;
    let quote = "";
    let end = 0;
    for (; end < inside.length && depth > 0; end++) {
        const c = inside[end];
        if (quote)
            quote = c === quote || c === "\n" ? "" : quote;
        else if (c === '"' || c === "'" || c === "`")
            quote = c;
        else if (c === "(")
            depth += 1;
        else if (c === ")")
            depth -= 1;
    }
    return { inside, end: open + end, closed: depth === 0 };
}
const literalsOf = ({ inside, end }, open) => [...inside.slice(0, end - open).matchAll(LITERAL)];

// a cast, then "await" or "new", then the things the call is made on
const CALL_AT = /(?:\([A-Z]\w{0,40}\)[ \t]{0,2})?(?:(?:await|new)[ \t]{1,4})?(?:\$?[A-Za-z_]\w{0,40}(?:\?\.|\.|->|::)){0,6}(\$\$?|[A-Za-z_]\w{0,40})(?:<[\w.[\] |]{1,60}>)?\(/y;
// what may follow the call: fields and calls without arguments, an empty fallback, a type, the end
const AFTER = /[ \t]{0,4}!?(?:(?:\?\.|\.|->)\w{1,40}(?:\(\))?){0,6}!?(?:[ \t]{0,4}(?:\?\?|\|\|)[ \t]{0,4}(?:""|''|null))?(?:[ \t]{1,4}as[ \t]{1,4}[\w.<>[\] |]{1,60}?)?[ \t]{0,4}(?=$|[;,)\]}\r\n"'`]|\\[rn]|\/\/|#)/y;

// Does the value at `start` only look something up, every string in it a name?
function onlyLooksUp(text, start) {
    CALL_AT.lastIndex = start;
    const call = CALL_AT.exec(text);
    if (!call)
        return false;
    const open = CALL_AT.lastIndex;
    const found = argumentsAt(text, open);
    AFTER.lastIndex = found.end;
    if (!found.closed || !AFTER.test(text))
        return false;
    const literals = literalsOf(found, open);
    return literals.length > 0 && literals.every((s) => isLookupArgument(call[1], found.inside.slice(0, s.index), s[2]));
}

module.exports = { argumentsAt, literalsOf, isLookupArgument, onlyLooksUp, isNotTyped };
