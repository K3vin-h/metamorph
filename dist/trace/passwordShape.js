"use strict";
// Does a token look like a password by itself? Nothing around it is read.
// A symbol that code and prose don't put there is enough; without one the letters have to read as noise.
// Every pattern is bounded or cannot overlap, and no more than MAX_TOKEN characters are judged at once.

const MARKER = "[REDACTED]";
const MIN_PASSWORD = 8;
const MAX_TOKEN = 128;

// ---------------------------------------------------------------- how letters read

// English and code-name letter pairs, with those common in other Latin-script languages.
const PAIRS = new Set(("th he in er an re nd at on nt ha es st en ed to it ou ea hi is or ti as te et ng of al de se le sa si ar ve ra ld ur "
    + "ro li ri io ic ne me ll ch om ma ce co di be ho el la ta us wa wi ec ca pe ns ee no tr ac il lo ot so ly em po rs ct ts mo sh ut un pr "
    + "ni id ai su ss ow ge ad ke ul op fo im am ir ie ck rt bl da do ag ap wo lu fi ev ay ab oo mi bo ex cl ty ff ry ig rk nc ol ov ia pa mp "
    + "ef sp go gr cr dr br fr pl ey ue qu ru ks rd rm rn pt ki ga gi gh if iv od og ok os pi pu sc sk sl sw tt tu ub ud ug um up vi we wh "
    + "ys ak av aw ds dl nk nn nf fa ja va ku ko ka mu nu yo ya ze za tz ei au eu oi ua uo ci cu fe fu je jo ju gu ba bu ck ht sy by my "
    + "ff pp mm rr dd gg bb zu ik uk ob ib eg ig ip ep ix ax ox ux ky yn ym wn ws rl rv lt lf lp mb gn ng lv sq xt xp nv zo").split(" "));
// Short names that stand beside digits in code.
const SHORT = new Set(("a b c d e f i j k m n p s v x y z id is it in on of to at by my db fs os io ip js ts py go md ui ux vm ci cd pr qa rc lf cr "
    + "aes cbc gcm rsa cp rs hs argv argc utf sha md5 rgb hsl src dst tmp ptr str int fmt len max min msg cfg ctx env obj arg img btn nav ref gpt llm npm git ssh ssl tls tcp "
    + "udp dns url uri api sql css dom xml pdf png jpg svg mp ms ns kb mb gb tb px pt em vh vw hz xl lg sm xs").split(" "));

const VOWEL = /[aeiouy]/;
const RUNS = /\p{Lu}?[\p{Ll}\p{M}]+|\p{Lu}+(?![\p{Ll}])|[\p{Lo}\p{Lm}\p{Lt}\p{M}]+|\p{N}+/gu;

function reads(run) {
    // no case, or not Latin: it can't be judged, so it counts as a word
    const bare = run.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
    if (/[^a-z]/.test(bare) || SHORT.has(bare))
        return true;
    if (bare.length < 3 || !VOWEL.test(bare))
        return false;
    let good = 0;
    for (let i = 1; i < bare.length; i++)
        good += PAIRS.has(bare.slice(i - 1, i + 1)) ? 1 : 0;
    return good >= (bare.length - 1) * 0.6;
}

// A stretch of letters and digits: how much of it is noise.
function weigh(word) {
    let letters = 0;
    let noise = 0;
    let junk = 0;
    let digits = 0;
    let runs = 0;
    for (const [run] of word.matchAll(RUNS)) {
        if (/^\p{N}/u.test(run)) {
            digits += 1;
            continue;
        }
        runs += 1;
        letters += run.length;
        if (!reads(run)) {
            junk += 1;
            noise += run.length;
        }
    }
    return { letters, noise, junk, digits, runs };
}

// Digits set among letters that code does write.
const DIGIT_WORDS = new Set("e2e i18n l10n a11y k8s n8n b2b c2c p2p o2o s3fs h2c".split(" "));
// Letters and digits taking turns: no name is built like that.
function scrambled(word) {
    const pieces = word.match(RUNS)?.length ?? 0;
    return pieces >= 3 && /\p{N}/u.test(word) && word.length <= pieces * 2 && !DIGIT_WORDS.has(word.toLowerCase());
}

// Could be a name in code, or words.
function isName(word) {
    // a number with its unit, an ordinal
    if (/^\d+(?:[.,]\d+)?[\p{L}]{0,3}$/u.test(word))
        return true;
    if (scrambled(word))
        return false;
    const { junk, digits, runs } = weigh(word);
    return digits <= 2 && (junk === 0 || (junk === 1 && (runs <= 2 || digits <= 1)) || junk * 4 <= runs);
}

// ---------------------------------------------------------------- forms that pass

const PUBLIC = /^(?:[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}|a(?:[a-z_]{1,30}-)?[0-9a-f]{16}|(?:toolu|msg|req)_[A-Za-z0-9]{8,64}|[0-9a-f]{7,12}|[0-9a-f]{40}|sha(?:1|256|384|512)[:-][A-Za-z0-9+/=]{20,})$/i;
// A pod or replica set as Kubernetes names it: its random parts use no vowels and no 0, 1, 3.
const POD = /^(?:[a-z][a-z.]{0,30}\/)?[a-z][a-z0-9-]{0,62}-[bcdfghjklmnpqrstvwxz2456789]{8,10}(?:-[bcdfghjklmnpqrstvwxz2456789]{5})?$/;
// A product with the year or port that goes with it, or a type with its width: what a question may end on.
const PRODUCT = /^(?:(?:windows|server|ubuntu|debian|office|python|java|node|postgres|postgresql|redis|mysql|mongo|mongodb|nginx|localhost|port|http|https|es|vs|sql)(?:(?:19|20)\d\d|443|3000|3306|5000|5173|5432|6379|8000|8080|8443|9000|9200|27017)|(?:sha|uint|int|float|utf|base|rfc|iso|http|aes|rsa|win|amd|arm)\d{2,5})$/i;
const FORMS = [
    POD,
    /^[a-z][a-z0-9+.-]{1,20}:\/\//i, // URL
    /^[\w.+-]{1,64}@[\w-]{1,63}(?:\.[\w-]{1,63}){0,7}\.[A-Za-z]{2,24}(?::[\w./~-]*)?$/, // e-mail, user@host.tld:path
    /^(?:@[\w.-]{1,64}\/)?[a-z][\w.-]{0,64}@(?:[\^~>=<v]{0,3}(?:\d{1,3}(?!\d)|\d{4,9}(?=\.))(?:\.[\dx*]{1,9}){0,5}(?:[-+][\w.+-]{1,40})?|latest|next)$/, // package@version
    /^[\^~>=<v]{0,3}\d+(?:\.[\dx*]+){1,6}(?:[-+][\w.+-]{1,40})?$/, // version
    /^[\d.,:/TZ+-]+(?:[a-zA-Z]{1,3})?$/, // number, date, time, size, IP
    /^#(?:[0-9a-fA-F]{3,4}){1,2}$/, // colour
    /^U\+[0-9A-F]{4,6}$/,
    /^0x[0-9a-fA-F]+[,;)\]]*$/,
    /^#!\//, // shebang
    /^[\w./:-]{0,200}@sha256:[0-9a-f]{64}$/, // an image by its digest
    /^[(!]{0,3}\/(?:\^|\(\?)/, // a regular expression written out
];
const EXTENSION = /\.(?:[cm]?[jt]sx?|json[cl]?|md|txt|py|rb|go|rs|java|kt|swift|[ch](?:pp|h)?|cc|sh|zsh|bash|ya?ml|toml|ini|cfg|conf|lock|log|csv|tsv|html?|s?css|xml|svg|png|jpe?g|gif|webp|pdf|zip|gz|tgz|tar|patch|diff|sql|db|env|example|bak|tmp|out|err|rc|vue|svelte|php|cs|exe|dll|so|wasm|map|snap|pid|sock|service|timer|plist|ipynb|parquet|pt|onnx|mp[34]|wav|ttf|woff2?)$/i;

// What a regular expression or a printf format is written with: escapes, groups, classes, repeats, "%s".
const QUANTIFIER = String.raw`(?:[*+?]|\{\d{0,4},?\d{0,4}\})`;
const ATOMS = new RegExp([
    String.raw`\\(?:x[0-9a-fA-F]{2}|u[0-9a-fA-F]{4}|u\{[0-9a-fA-F]{1,6}\}|[dwsbDWSBnrt.()\[\]{}|/^$*+?\\"'-])`,
    String.raw`\(\?(?:<?[=!]|:|<\w{1,20}>)`,
    String.raw`\[(?:\^|(?=[^\]]{0,40}(?:\w-\w|\\)))(?:\\.|[^\]\\]){0,40}\]${QUANTIFIER}?`,
    String.raw`\[[^\]]{0,40}\]${QUANTIFIER}`,
    String.raw`\{\d{1,4},?\d{0,4}\}`,
    String.raw`[_^]\{[\w+\-=]{1,12}\}`, // math: "x_{i+1}"
    String.raw`\.[*+]\??`,
    String.raw`%[-+ 0#]{0,3}\d{0,3}(?:\.\d{1,3})?(?:hh?|ll?|z)?[a-zA-Z](?![a-zA-Z]{2})`,
].join("|"), "g");

// Two parts that only a regular expression has, and it is one. A single one, or "%x", clears a token only when
// nothing but names is left without it.
function isExpression(token) {
    let regex = 0;
    const rest = token.replace(ATOMS, (atom) => {
        regex += atom[0] === "%" ? 0 : 1;
        return " ";
    });
    if (regex > 1)
        return true;
    if (rest === token || /[!@#%&=~]/.test(rest))
        return false;
    return (rest.match(/[\p{L}\p{M}\p{N}]+/gu) ?? []).every((w) => isName(w) && !shuffled(w));
}

// A path holds names, separators and a few marks. Anything else in it, and it is judged like any token.
function isPath(token) {
    if (!token.includes("/") && !token.includes("\\"))
        return false;
    if (/[^\p{L}\p{M}\p{N}._\-+@~*:/\\()[\]{},]/u.test(token.replace(/\$\{?[A-Za-z_]\w{0,40}\}?/g, "")))
        return false;
    if (/^[A-Za-z]:\\|^@[\w.-]+\//.test(token))
        return true;
    const parts = token.split(/[/\\]/);
    return EXTENSION.test(token) || parts.length > 3 || (parts.length > 2 && /^(?:~|\.{1,2})?[/\\]/.test(token))
        || parts.every((p) => p === "" || p.split(/[^\p{L}\p{N}]+/u).every((w) => w === "" || isName(w)));
}

// ---------------------------------------------------------------- the judgement

// What stands between two names in code, once brackets, quotes, dots and commas are set aside: one operator and
// maybe one sign. No pile of symbols.
const STRUCTURE = /[()[\]{}<>"'`.,;]/g;
const OPERATORS = /^(?:===|!==|[=!<>+\-*/%&|^]=|<<|>>|&&|\|\||\?\?|\?|\?:|[=\-]>|::|\+\+|--|\*\*|__|[:/\\_\-+*%&|=]|\$)?(?:[!\-&~*]|--|\$\$?|#)?$/;
const isOperator = (sep) => {
    if (sep === ".#")
        return true;
    const bare = sep.replace(STRUCTURE, "");
    // "x!.y", "a?.b", "#{x}"
    if (bare === "!" || bare === "?" || bare === "#")
        return /[.)\]][!?]|[!?][.)\]]|#\{/.test(sep) || (bare === "?" && /\?\./.test(sep));
    return OPERATORS.test(bare) || (bare === "" && sep !== "");
};
const AFFIX_HEAD = /^[$#!&*@~^+\-.?:|<>%\\/=([{}\])"'`_,;]+/;
const AFFIX_TAIL = /[*+\-?!:%#&|<>.;,\\/=)\]}"'`_^$~@([{]+$/;

const WORDS_AND_NUMBER = /^(?:(?:\p{Lo}{2,}|[\p{L}\p{M}]{3,})[_.\-]?){1,4}\d{2,6}$/u;
const MARKED_WORDS = /^(?:\p{Lo}{2,}|[\p{L}\p{M}]{3,})[!#$%&*+^~@](?:\p{Lo}{2,}|[\p{L}\p{M}]{3,})\d{2,6}$/u;
// "word%1234": a mark code doesn't often write there, in front of a longer number.
const MARKED_NUMBER = /^(?:\p{Lo}{2,}|[\p{L}\p{M}]{3,})(?:[!#$%&*^~?]\d{3,6}|@\d{4,6})$/u;
// "tiger-lamp-42": words that people join, with a number. A release or model name has single digits.
const JOINED_WORDS = /^(?:(?:\p{Lo}{2,}|[\p{L}\p{M}]{4,})[_.\-]){2,4}\d{2,6}$/u;
// the steps of a CSS colour or weight, as in "text-gray-500"
const CSS_STEP = /^[a-z-]+-(?:50|[1-9]00|950)$/;
const isJoined = (token) => JOINED_WORDS.test(token) && !CSS_STEP.test(token) && token.split(/[_.\-]/).slice(0, -1).every((w) => reads(w) || /[^\x00-\x7f]/.test(w));
// A capitalised word, or one without case, with a number behind it.
const isDressedWord = (word) => /^(?:\p{Lu}[\p{Ll}\p{M}]{2,}|\p{Lo}{2,})[_.\-]?\d{2,4}$/u.test(word);

// Case and digits that change every letter or two.
function shuffled(word) {
    const { runs, letters, digits } = weigh(word);
    const pieces = word.match(RUNS)?.length ?? 0;
    return word.length >= MIN_PASSWORD && ((digits > 0 && runs >= 4 && letters < runs * 2.3) || (pieces >= 5 && word.length < pieces * 2));
}

function judgeSymbols(token) {
    const head = token.match(AFFIX_HEAD)?.[0] ?? "";
    const rest = token.slice(head.length);
    const tail = rest.match(AFFIX_TAIL)?.[0] ?? "";
    const core = rest.slice(0, rest.length - tail.length);
    const words = core.match(/[\p{L}\p{M}\p{N}]+/gu) ?? [];
    if (words.length === 0)
        return false;
    // "!!", "#$": nothing in code or prose ends or starts a word with these
    const odd = /![@#$%^&*]|[@#$%^&*]!|\$\$(?![${])|[#%^~]{2}|@[!#$%^&*]|[!?]{2,}[@#$%^&*]/;
    if (odd.test(tail) || (odd.test(head) && !head.startsWith("#!")))
        return true;
    let chops = 0;
    for (const word of new Set(words)) {
        const w = weigh(word);
        chops += (word.length > 1 ? w.junk : 0) + Math.max(0, w.digits - 1);
    }
    if (chops >= 2 || !words.every(isName) || words.some(shuffled))
        return true;
    // no word anywhere: letters, digits and symbols on their own. "**kwargs2" is code.
    if (/\d/.test(core) && !(/^(?:\*{1,2}|&)$/.test(head) && tail === "") && /[^\p{L}\p{M}\p{N}._\-/:()[\]]/u.test(token) && !words.some((w) => (w.match(/\p{L}+/gu) ?? []).some((l) => l.length >= 3 && reads(l))))
        return true;
    if (MARKED_NUMBER.test(core))
        return true;
    // both cases, digits, two different marks and no longer word
    if (/\p{Lu}/u.test(core) && /\p{Ll}/u.test(core) && /\d/.test(core) && new Set(token.match(/[!@#$%^&*?+~|]/g)).size > 1
        && !words.some((w) => (w.match(/\p{Lu}?\p{Ll}+/gu) ?? []).some((l) => l.length >= 6 && reads(l))))
        return true;
    // words and a number with a symbol between them
    if (MARKED_WORDS.test(core) && /\p{Lu}|\p{Lo}|[^\x00-\x7f]/u.test(core))
        return true;
    // a word, a number and a mark: what people type to satisfy a password rule
    if ((/[!#$&*^~@]/.test(tail) && !head.includes("*") && WORDS_AND_NUMBER.test(core))
        || (/[+%]/.test(tail) && WORDS_AND_NUMBER.test(core) && /\d{3}/.test(core) && /[\p{Lu}_.\-]/u.test(core)))
        return true;
    // the separators between the names
    const parts = core.split(/[\p{L}\p{M}\p{N}]+/u).slice(1, -1);
    for (let i = 0; i < parts.length; i++) {
        const sep = parts[i];
        const left = words[i];
        const right = words[i + 1];
        if (/[^._\-/:]/.test(sep) && /^\p{Lu}[\p{Ll}]{2,}$/u.test(left) && /^\d{2,}$/.test(right))
            return true;
        if (sep === "@" && !/\p{Lu}/u.test(left + right))
            continue;
        // an anchor or an issue number behind a path or a short tag
        if (sep === "#" && (/[./-]/.test(core.slice(0, core.indexOf("#"))) || /^[A-Z]{1,4}$/.test(left)))
            continue;
        if (sep === "~" && /^[A-Z]+$/.test(left))
            continue;
        if (sep === "?" && /^[\w-]+=/.test(core.slice(core.indexOf("?") + 1)))
            continue;
        if (!isOperator(sep))
            return true;
    }
    return false;
}

// Letters and digits, with nothing between them but what names use.
function judgeNames(token) {
    const words = token.match(/[\p{L}\p{M}\p{N}]+/gu) ?? [];
    let letters = 0;
    let noise = 0;
    let junk = 0;
    let extra = 0;
    let digits = 0;
    for (const word of words) {
        const w = weigh(word);
        letters += w.letters;
        noise += w.noise;
        junk += w.junk;
        digits += w.digits;
        extra += Math.max(0, w.digits - 1);
    }
    if (digits === 0 || letters < 2 || /^[A-Za-z]{0,3}\d+[A-Za-z]{0,3}$/.test(token))
        return false;
    for (const word of words) {
        if (shuffled(word))
            return true;
        const w = weigh(word);
        // 8 and more in one piece, both cases and a digit, and half of the letters no word
        if (/\p{Lu}/u.test(word) && /\p{Ll}/u.test(word) && w.digits >= 1 && w.junk >= 2 && w.noise * 2 >= w.letters)
            return true;
        if (w.digits >= 1 && word.length >= 10 && w.junk >= 1 && w.noise * 5 >= w.letters * 3)
            return true;
        if (word.length >= 12 && w.digits >= 1 && ((w.digits >= 2 && w.junk >= 1) || w.noise >= w.letters * 0.7))
            return true;
    }
    if (isJoined(token) || /^\p{Lu}[\p{Ll}\p{M}]{3,}_\d{3,4}$/u.test(token))
        return true;
    // leetspeak: "F4lc0n_9"
    if (words.some((w) => /\p{Lu}/u.test(w) && /\p{Ll}/u.test(w) && scrambled(w) && w.match(RUNS).length >= 4))
        return true;
    const share = noise / letters;
    const chops = junk + extra;
    const longest = Math.max(...words.map((w) => w.length));
    // a name in parts reads in each part; noise has to sit in one part or in most of them
    const threeKinds = /\p{Lu}/u.test(token) && /\p{Ll}/u.test(token);
    if (longest < 6 && ((share < (threeKinds ? 0.7 : 0.8)) || !words.some((w) => /\p{L}\p{N}|\p{N}\p{L}/u.test(w))))
        return false;
    return (chops >= 2 && share >= 0.7 && threeKinds) || (chops >= 4 && share >= 0.35) || (chops >= 3 && share >= 0.5) || (chops >= 2 && share >= 0.7 && token.length >= 10);
}

// Codes in blocks of one size: recovery codes, licence keys.
function isBlocks(token) {
    const blocks = token.split("-");
    if (blocks.length < 2 || blocks[0].length < 4 || blocks[0].length > 6
        || !blocks.every((b) => b.length === blocks[0].length && /^[A-Za-z0-9]+$/.test(b)))
        return false;
    const mixed = blocks.filter((b) => /\d/.test(b) && /[A-Za-z]/.test(b));
    if (blocks.length === 2) {
        const noise = mixed.length === 1 && blocks[0].length >= 5 && blocks.some((b) => /^[A-Za-z]+$/.test(b) && !reads(b));
        return noise || mixed.filter((b) => !isName(b)).length >= (blocks[0].length >= 5 ? 1 : 2);
    }
    const odd = blocks.filter((b) => (/\d/.test(b) && /[A-Za-z]/.test(b)) || /^\d+$/.test(b) || !reads(b)).length;
    return odd * 3 >= blocks.length * 2 && /\d|^[A-Z-]+$/.test(token) && /[A-Za-z]/.test(token);
}

// Hex recovery codes, "48213-cd915": asked before the forms, where "915cc" would pass as a number with a unit.
const isHexCode = (token) => /^(?:[0-9a-f]{5,6}(?:-[0-9a-f]{5,6}){1,7}|[0-9A-F]{5,6}(?:-[0-9A-F]{5,6}){1,7})$/.test(token)
    && /\d/.test(token) && /[A-Fa-f]/.test(token);

// token: one stretch without white space. tail: the punctuation behind it.
function judge(token, tail) {
    const length = token.length + tail.length;
    if (length < MIN_PASSWORD || token.length > MAX_TOKEN || !/\p{L}/u.test(token) || token.includes(MARKER))
        return false;
    if (isHexCode(token))
        return true;
    if (PUBLIC.test(token) || FORMS.some((form) => form.test(token)) || isPath(token) || isExpression(token))
        return false;
    if (isBlocks(token))
        return true;
    // a file name
    if (EXTENSION.test(token) && /^[\p{L}\p{M}\p{N}_.@~+()[\]-]+$/u.test(token))
        return false;
    // "?" or "*" behind a word with a short number stays ("postgres16?"); from three digits on it goes
    if ((/^[?*]/.test(tail) && WORDS_AND_NUMBER.test(token) && /\d{3}/.test(token) && !PRODUCT.test(token))
        || (tail.startsWith("!") && (isDressedWord(token) || WORDS_AND_NUMBER.test(token) && /\d{3}|[_.\-]/.test(token))))
        return true;
    if (/[^\p{L}\p{M}\p{N}._\-/:]/u.test(token))
        return judgeSymbols(token);
    return judgeNames(token);
}

// ---------------------------------------------------------------- markup

// Markup that is glued to words. It is blanked before the judging, so that what stands inside is judged by
// itself; the places stay the same. Only forms that no password takes by chance.
const blank = (part) => " ".repeat(part.length);
// colour codes, as written out or with the escape character already gone
const COLOUR = /(?:\x1b|\\x1b|\\033|\\u001b|\\e)?\[\d{1,3}(?:;\d{1,3}){0,5}m/g;
// "[text](target)" and "![alt](target)"
const LINK = /(!?\[)([^\[\]\n]{0,300})(\]\()([^()\s]{0,1000})(\))/g;
const FOOTNOTE = /\[\^[\w-]{1,40}\]:?/g;
// "**bold**", "__bold__", "~~struck~~"; a further "*" behind stays with the word
const EMPHASIS = /(\*\*|__|~~)(?=[^\s*_~])([^\n]{0,300}?[^\s])\1(?!\*)/g;
const ENTITY = /&(?:lt|gt|quot|amp|apos|nbsp|mdash|ndash|hellip|laquo|raquo|ldquo|rdquo|lsquo|rsquo|copy|rarr|larr|#\d{1,6}|#x[0-9a-fA-F]{1,5});/g;
// "\textbf{", "\ref{", "\includegraphics[width=2cm]{"
const COMMAND = /\\[A-Za-z]{2,24}\*?(?:\[[^\]\n]{0,80}\])?\{|\\verb\*?\|/g;
const TAG = /<(\/?)([A-Za-z][\w.:-]{0,40})(?=[\s>/])/g;
const HTML = new Set(("a abbr address article aside audio b blockquote body br button canvas caption cite code col dd del details dfn "
    + "dialog div dl dt em fieldset figure footer form h1 h2 h3 h4 h5 h6 head header hr html i iframe img input ins kbd label legend li "
    + "link main mark meta nav ol optgroup option output p path picture pre q s samp script section select small source span strong style "
    + "sub summary sup svg table tbody td template textarea tfoot th thead time title tr u ul var video").split(" "));
// A tag is one when its name is HTML's, when it is closed somewhere, or when it has attributes.
function blankTags(text) {
    const closed = new Set();
    for (const m of text.matchAll(TAG)) {
        if (m[1])
            closed.add(m[2]);
    }
    return text.replace(TAG, (tag, slash, name, at) => {
        const after = text.slice(at + tag.length, at + tag.length + 60);
        return slash || HTML.has(name) || closed.has(name) || /^(?:\s{1,9}[\w:-]{1,30}=|\s{1,9}\{\.\.\.)/.test(after)
            ? blank(tag) : tag;
    });
}

function unmarked(text) {
    let view = text.replace(COLOUR, blank).replace(COMMAND, blank).replace(FOOTNOTE, blank)
        .replace(LINK, (all, open, label, middle, target, close) => blank(open) + label + blank(middle) + target + blank(close))
        .replace(EMPHASIS, (all, mark, inside) => blank(mark) + inside + blank(mark))
        .replace(ENTITY, blank);
    return blankTags(view);
}

// ---------------------------------------------------------------- finding tokens

const OPEN = new Set("([{<\"'`*_“‘«„‚");
const CLOSE = new Set(")]}>\"'`*_”’»“‘");
const PUNCTUATION = new Set(".,;:!?…");
// Punctuation of languages written without spaces parts their sentences, and quotes of any kind part values.
const CHUNK = /[^\s\u3000-\u303f\uff00-\uff0f\uff1a-\uff20\u060c\u061b\u061f\u0964]+/g;
const NAMED = /^(?:-{0,2}|\$)([\p{L}][\p{L}\p{N}_.-]{0,60}?)(?::=|[=:])/u;
const CALL = /^[A-Za-z_$][\w$.]{0,60}\(/;

// Scripts written without spaces: a password can stand against the sentence, so what is ASCII in it is judged too.
const UNSPACED = /[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}\p{sc=Thai}\p{sc=Hangul}]/u;
const ASCII_RUN = /[\x21-\x7e]{8,}/g;

function lookAt(text, from, to, found) {
    look(text, from, to, found, 0);
    const chunk = text.slice(from, to);
    if (UNSPACED.test(chunk)) {
        for (const m of chunk.matchAll(ASCII_RUN))
            look(text, from + m.index, from + m.index + m[0].length, found, 0);
    }
}

// What shells, configurations, tables and other scripts put before or behind a value.
const SIGN = /[^\p{L}\p{M}\p{N}]/u;

// The same without the signs at both ends. A "!", "?" or "*" behind it still counts.
function bare(text, a, end, core, b, found) {
    let from = a;
    while (from < end && SIGN.test(text[from]))
        from += 1;
    let to = end;
    while (to > from && SIGN.test(text[to - 1]))
        to -= 1;
    const token = text.slice(from, to);
    const whole = text.slice(a, end);
    // a path or an expression is one because of its signs
    if ((from === a && to === end) || end - a > MAX_TOKEN || PUBLIC.test(whole) || FORMS.some((form) => form.test(whole))
        || isPath(whole) || isExpression(whole))
        return;
    // the marks behind it, with the "*" that was peeled off as Markdown unless it stands in front too
    let tail = text.slice(to, Math.min(b, to + 8));
    if (text[from - 1] === "*")
        tail = tail.replace(/^\*+/, "");
    if (judge(token, tail))
        found.push([from, Math.max(to, core)]);
}

// The part of a chunk to hide, as [from, to], added to `found`.
function look(text, from, to, found, depth) {
    let a = from;
    let b = to;
    // wrappers and punctuation around it; punctuation is hidden with what it follows
    while (a < b && OPEN.has(text[a]))
        a += 1;
    let end = b;
    while (end > a && (CLOSE.has(text[end - 1]) || PUNCTUATION.has(text[end - 1])))
        end -= 1;
    let core = end;
    while (core < b && PUNCTUATION.has(text[core]))
        core += 1;
    if (end - a > MAX_TOKEN || b - a > 2 * MAX_TOKEN) {
        // too long to judge whole: its parts
        if (depth < 1) {
            for (const m of text.slice(a, end).matchAll(/[^,;"'`=|()[\]{}<>]+/g))
                look(text, a + m.index, a + m.index + m[0].length, found, depth + 1);
        }
        return;
    }
    const token = text.slice(a, end);
    if (depth < 4) {
        const quoted = token.split(/["`“”]|(?<![\p{L}])'|'(?![\p{L}])/u);
        const call = CALL.exec(token);
        const named = NAMED.exec(token);
        let parts;
        if (quoted.length > 1)
            parts = quoted;
        else if (call && (call[0].includes(".") || isName(call[0].slice(0, -1).replace(/[^A-Za-z0-9]/g, ""))))
            parts = token.slice(call[0].length).split(/(,)/);
        else if (named && named[1].split(/[_.-]/).every((w) => w === "" || SHORT.has(w.toLowerCase()) || (w.length > 2 && isName(w) && weigh(w).junk === 0)) && !token.startsWith("//", named[0].length))
            parts = [token.slice(named[0].length)];
        else if (/^[\p{L}\p{N}_.$@#!%^&*?+~-]+(?:[,;|][\p{L}\p{N}_.$@#!%^&*?+~-]+){2,}$/u.test(token))
            parts = token.split(/[,;|]/);
        if (parts) {
            let at = a;
            for (const part of parts) {
                const i = text.indexOf(part, at);
                if (part !== "" && i >= 0) {
                    // the last part keeps the punctuation behind it
                    look(text, i, i + part.length === end ? core : i + part.length, found, depth + 1);
                    at = i + part.length;
                }
            }
            return;
        }
    }
    const tail = text.slice(end, core);
    // more "*" behind than in front: one of them belongs to the password; "**bold**" has as many on both sides
    let front = 0;
    while (front < 4 && text[a - 1 - front] === "*")
        front += 1;
    let behind = 0;
    while (behind < 4 && text[end + behind] === "*")
        behind += 1;
    const before = found.length;
    if (behind > front && (/\p{Lu}/u.test(token) ? judge(text.slice(a, end + 1), "") || judge(token, "*") : judge(token, "*")))
        found.push([a, end + 1]);
    else if (judge(token, tail))
        found.push([a, core]);
    // a password that ends or starts with a bracket, a star or a quote
    else if ((b > core || a > from) && /[\p{L}\p{N}]/u.test(token) && !FORMS.some((form) => form.test(token))
        && (/[^\p{L}\p{N}._\-/:@=()[\]{}<>"'`*,;!?]/u.test(token) || (text[from] === "*" && text[b - 1] !== "*")) && judge(text.slice(from, b), ""))
        found.push([from, b]);
    if (found.length === before)
        bare(text, a, end, core, b, found);
}

// ---------------------------------------------------------------- codes side by side

// Blocks of one size in a line, with a letter and a digit in most of them.
const SPACED = /(?<![\p{L}\p{N}_-])[A-Za-z0-9]{4,6}(?:[ \t]{1,4}[A-Za-z0-9]{4,6}){2,15}(?![\p{L}\p{N}_-])/gu;
// A line that holds one code and nothing else, with a list mark or a number in front.
const LINE = /^([ \t]{0,12}(?:(?:[-*+•]|\d{1,3}[.)])[ \t]{1,4})?)([A-Za-z0-9]{6,12})[ \t\r]{0,4}$/;
const isCode = (word) => /\d/.test(word) && /[A-Za-z]/.test(word) && !/^\d+[A-Za-z]{1,3}$/.test(word);
// Codes in blocks of digits or hex, three or more of one form beside each other; and blocks of digits in a line.
const BLOCK_CODE = /(?<![\p{L}\p{N}_.-])[0-9A-Fa-f]{4,6}(?:-[0-9A-Fa-f]{4,6}){1,7}(?![\p{L}\p{N}_-]|\.\p{N})/gu;
const BETWEEN = /^[ \t\r]{0,8}[,;|]?[ \t\r]{0,8}(?:\n[ \t]{0,12})?(?:(?:[-*+•]|\d{1,3}[.)])[ \t]{1,4})?$/;
const DIGIT_BLOCKS = /(?<![\p{L}\p{N}_.,-])(\d{4,6})(?:[ \t]{1,4}\d{4,6}){2,15}(?![\p{L}\p{N}_-]|[.,]\p{N})/gu;

function blockRuns(text, found) {
    let run = [];
    let last = 0;
    let shape = "";
    const close = () => {
        for (const code of run.length >= 3 ? run : [])
            found[found.length] = code;
        run = [];
    };
    for (const m of text.matchAll(BLOCK_CODE)) {
        const form = m[0].replace(/[0-9A-Fa-f]/g, "x");
        if (form !== shape || m.index - last > 32 || !BETWEEN.test(text.slice(last, m.index)))
            close();
        shape = form;
        last = m.index + m[0].length;
        if (/\d/.test(m[0]))
            run.push([m.index, last]);
    }
    close();
    for (const m of text.matchAll(DIGIT_BLOCKS)) {
        if (m[0].split(/[ \t]+/).every((b) => b.length === m[1].length))
            found.push([m.index, m.index + m[0].length]);
    }
}

function groups(text, found) {
    for (const m of text.matchAll(SPACED)) {
        const blocks = m[0].split(/[ \t]+/);
        const codes = blocks.filter((b) => isCode(b) && !isName(b)).length;
        if (blocks.every((b) => b.length === blocks[0].length) && codes >= 2 && codes * 2 >= blocks.length)
            found.push([m.index, m.index + m[0].length]);
    }
    let at = 0;
    let column = [];
    for (const line of [...text.split("\n"), ""]) {
        const m = LINE.exec(line);
        if (m && (isCode(m[2]) || /^\d+$/.test(m[2])) && (column.length === 0 || column[0][1] - column[0][0] === m[2].length))
            column.push([at + m[1].length, at + m[1].length + m[2].length]);
        else {
            // one by one: spreading a long column into the call would overflow the stack
            for (const code of column.length >= 3 ? column : [])
                found[found.length] = code;
            column = [];
        }
        at += line.length + 1;
    }
}

function passwordShaped(token) {
    if (typeof token !== "string" || /\s/.test(token))
        return false;
    const found = [];
    lookAt(token, 0, token.length, found);
    return found.length > 0;
}

function hidePasswords(text) {
    const found = [];
    const view = unmarked(text);
    // a line break written as "\n" parts two words like a real one; the places stay the same
    for (const m of view.replace(/\\[nrt]/g, "  ").matchAll(CHUNK)) {
        if (m[0].length >= MIN_PASSWORD)
            lookAt(view, m.index, m.index + m[0].length, found);
    }
    groups(view, found);
    blockRuns(view, found);
    let out = "";
    let done = 0;
    for (const [a, b] of found.sort((x, y) => x[0] - y[0])) {
        if (a >= done)
            out += text.slice(done, a) + MARKER;
        done = Math.max(done, b);
    }
    return out + text.slice(done);
}

module.exports = { passwordShaped, hidePasswords, POD };
