"use strict";
// Places where a secret and its name stand apart, or where only a command or a statement says which it is.
// Every repeat here is bounded, so the time grows in line with the text.
const { holdsSecret, isSensitiveName, looksKey } = require("./secretNames.js");
const { clauseAt, PREDICATE } = require("./secretLabels.js");
const { CUT, sweep, literalAt } = require("./secretValues.js");

// The keys under which a tool input says what a field is, and what goes into it.
const NAME_KEY = /^(?:name|key|field|selector|label|element|variable|id|param|property|placeholder|title|header|question|prompt|column)$/i;
const VALUE_KEY = /^(?:value|val|text|input|content|data|default|new_?value|replacement|answer)$/i;
// after a question only its answer is the value: {"prompt": "explain password hashing", "content": ..}
const pairs = (key, value) => (/^(?:question|prompt)$/i.test(key) ? /^(?:answer|response)$/i : VALUE_KEY).test(value);
// "#login-password", "password field", "DB_PASS"
const namesSecret = (said) => said.length <= 200 && said.split(/[^A-Za-z0-9_\u00c0-\u024f-]+/).some((word) => word !== "" && isSensitiveName(word));
// An object or array with nothing nested in it, and the strings in it, escaped or not.
const OBJECT = /\{[^{}]{0,4000}\}/g;
const FIELD = /"([\p{L}\p{M}_]{1,30})\\{0,7}"[ \t]{0,8}:[ \t\n]{0,40}\\{0,7}"((?:[^"\\\n]|\\[^"\n]){0,2000})\\{0,7}"/dgu;
const LIST = /\[[^[\]]{0,4000}\]/g;
const ITEM = /"((?:[^"\\\n]|\\[^"\n]){0,2000})\\{0,7}"/dg;
const FLAGGED = /(?<![\w-])(?:sshpass|redis-cli|mysql|mariadb|mysqldump|docker|podman|helm|mongo|mongosh|zip|unzip|7z|ldapsearch|sqlcmd|az|cf|keytool|curl|wget|http)(?![\w-])/;
const LIST_FLAG = /^(?:-[paPw]|-storepass|-keypass|--pass|--pw)$/;
const USER_FLAG = /^(?:-u|--user|--proxy-user)$/;
// ["X-Api-Key", "value"]: a header by its look, so that a list of column names is left alone
const isHeader = (name) => /^(?:authorization|cookie|[A-Za-z]{1,30}(?:-[A-Za-z0-9]{1,30}){1,6})$/i.test(name) && isSensitiveName(name);
// {"columns": [..], "rows": [[..]]}
const COLUMNS = /"(?:columns|headers|fields)\\{0,7}"[ \t]{0,8}:[ \t\n]{0,40}\[([^[\]]{0,2000})\][^[\]{}]{0,200}"(?:rows|values|data)\\{0,7}"[ \t]{0,8}:[ \t\n]{0,40}\[/g;
const ROW = /[ \t\n,]{0,40}\[([^[\]]{0,4000})\]/dy;
const CELLS = /\\{0,7}"((?:[^"\\\n]|\\[^"\n]){0,2000})\\{0,7}"|[^,"\s\\]{1,200}/dg;

// {"name": "password", "value": "X"} and ["sshpass", "-p", "X"]
function sweepFields(text) {
    let out = text;
    // several values in one object or list: one match at a time, inside the matches of the outer pattern
    const inside = (outer, pick) => {
        let done = 0;
        let built = "";
        for (const m of out.matchAll(outer)) {
            for (const [a, b] of pick(m)) {
                built += out.slice(done, m.index + a) + "\uE000";
                done = m.index + b;
            }
        }
        out = done === 0 ? out : built + out.slice(done);
    };
    inside(OBJECT, (m) => {
        const fields = [...m[0].matchAll(FIELD)];
        const named = fields.filter((f) => NAME_KEY.test(f[1]) && namesSecret(f[2]));
        return fields.filter((f) => f[2] !== "" && !namesSecret(f[2]) && named.some((name) => pairs(name[1], f[1]))).map((f) => f.indices[2]);
    });
    inside(LIST, (m) => {
        const items = [...m[0].matchAll(ITEM)];
        if (items.length === 2 && isHeader(items[0][1]) && items[1][1] !== "")
            return [items[1].indices[1]];
        // the program may stand beside the list: {"command": "mysql", "args": [...]}
        const program = FLAGGED.test(m[0]) || FLAGGED.test(out.slice(Math.max(0, m.index - 200), m.index));
        if (!program)
            return [];
        return items.flatMap((item, i) => {
            const [a, b] = item.indices[1];
            if (i > 0 && LIST_FLAG.test(items[i - 1][1]) && item[1] !== "")
                return [[a, b]];
            const colon = item[1].indexOf(":");
            if (i > 0 && USER_FLAG.test(items[i - 1][1]) && colon >= 0 && colon < item[1].length - 1)
                return [[a + colon + 1, b]];
            return /^-p./.test(item[1]) ? [[a + 2, b]] : [];
        });
    });
    return sweepRows(out);
}

// The columns of a result that are named as secrets, in every row.
function sweepRows(text) {
    let done = 0;
    let out = "";
    for (const m of text.matchAll(COLUMNS)) {
        const secret = [...m[1].matchAll(CELLS)].map((c) => holdsSecret(c[1] ?? c[0]));
        ROW.lastIndex = m.index + m[0].length;
        for (let row = secret.includes(true) && ROW.exec(text); row; row = ROW.exec(text)) {
            [...row[1].matchAll(CELLS)].forEach((cell, k) => {
                const [a, b] = cell.indices[1] ?? cell.indices[0];
                const start = row.indices[1][0] + a;
                if (secret[k] && b > a && start >= done) {
                    out += text.slice(done, start) + "\uE000";
                    done = row.indices[1][0] + b;
                }
            });
        }
    }
    return done === 0 ? text : out + text.slice(done);
}

// The same two shapes where the tool input is still a structure.
function maskShape(v) {
    if (Array.isArray(v))
        return v.length === 2 && typeof v[0] === "string" && typeof v[1] === "string" && isHeader(v[0]) ? [v[0], "[REDACTED]"] : v;
    const heads = v.columns ?? v.headers ?? v.fields;
    const key = ["rows", "values", "data"].find((k) => Array.isArray(v[k]) && v[k].some(Array.isArray));
    if (!key || !Array.isArray(heads))
        return v;
    const secret = heads.map((h) => typeof h === "string" && holdsSecret(h));
    return { ...v, [key]: v[key].map((row) => Array.isArray(row) ? row.map((c, k) => secret[k] ? "[REDACTED]" : c) : row) };
}

// Markdown and comma tables whose first row names a column of secrets.
const NUMBERED = /^[ \t]{0,8}\d{1,9}(?:\t|\u2192)/;
function sweepTables(text) {
    const rows = text.split("\n");
    let secret = []; // the columns to hide
    let numbered = false; // the listing has line numbers in front of its rows
    let mark = null;
    let width = 0;
    let changed = false;
    // cells stand at the even places of the split, what is between them at the odd ones
    // a tab row is not trimmed: its empty cells count
    const split = (row, by) => (by.source === "(\\t)" ? row.replace(/\r$/, "") : row.trim()).split(by);
    for (let i = 0; i < rows.length; i++) {
        // a line number is no cell; it counts as one only where the head row had none
        const bare = rows[i].replace(NUMBERED, "");
        let number = numbered ? rows[i].slice(0, rows[i].length - bare.length) : "";
        let row = rows[i].slice(number.length);
        if (secret.length > 0) {
            const cells = split(row, mark);
            if (/^[\s|:+-]*$/.test(row) && row.trim() !== "")
                continue;
            if (cells.length === width) {
                const tabbed = mark.source === "(\\t)";
                const lead = tabbed ? "" : row.slice(0, row.length - row.trimStart().length);
                for (const k of secret) {
                    const value = cells[k].trim();
                    // only the value goes: learning finds what was removed by the text around it
                    if (value !== "") {
                        cells[k] = cells[k].replace(value, () => "\uE000");
                        changed = true;
                    }
                }
                rows[i] = number + lead + cells.join("") + row.slice(tabbed ? row.replace(/\r$/, "").length : row.trimEnd().length);
                continue;
            }
        }
        secret = [];
        numbered = bare !== rows[i];
        number = rows[i].slice(0, rows[i].length - bare.length);
        row = bare;
        // a head is a row of short plain words; a comma one needs at least one more row like it
        // tabs win over commas only when a tab column is one to hide: a tab-indented comma table stays a comma table
        const tabs = row.includes("\t") && (!row.includes(",") || row.split("\t").some((h) => !h.includes(",") && holdsSecret(h.trim())));
        const byTab = / {2,}/.test(row.trim()) ? /(\t| {2,})/ : /(\t)/;
        mark = row.includes("|") ? /(\|)/ : tabs ? byTab : row.includes(",") ? /(,)/ : /( {2,})/;
        const heads = row.length <= 500 ? split(row, mark).filter((_, k) => k % 2 === 0) : [];
        width = split(row, mark).length;
        if (heads.length < 2 || !heads.every((h) => /^[ \t*`"]{0,8}(?:\p{L}[\p{L}\p{M}\p{N}_ .,'-]{0,30})?[ \t*`"\r]{0,8}$/u.test(h)))
            continue;
        if (!/[|,\t]/.test(row) && !(heads.every((h) => /^[A-Za-z][\w-]{0,30}(?: [A-Za-z][\w-]{0,30})?$/.test(h.trim()))
            && (heads.every((h) => h === h.toUpperCase()) || heads.every((h) => h === h.toLowerCase()) || /^[ \t]{0,40}-{2,}[ \t-]{0,200}\r?$/.test((rows[i + 1] ?? "").replace(NUMBERED, "")))))
            continue;
        if (row.includes("|") && !/^[ \t]{0,40}\|?[ \t]{0,8}:?-{2,}/.test((rows[i + 1] ?? "").replace(NUMBERED, "")))
            continue;
        secret = heads.flatMap((h, k) => holdsSecret(h.replace(/[*`"]/g, "").trim().replace(/ /g, "_")) ? [2 * k] : []);
    }
    return changed ? rows.join("\n") : text;
}

// <input name="password" value="X">, <add key="DbPassword" value="X"/>
const TAG = /<[A-Za-z][^<>]{0,500}>/g;
const ATTRIBUTE = /(?<![\w.:-])([A-Za-z_][\w.:-]{0,60})[ \t]{0,8}=[ \t]{0,8}(?:"([^"\n]{0,500})"|'([^'\n]{0,500})')/dg;
const NAMES = /^(?:name|key|id|type|field|property|data-name)$/i;
const HOLDS = /^(?:value|content|default|defaultvalue|val)$/i;
// <name>password</name><value>X</value>, <key>Password</key><string>X</string>
const ELEMENTS = /<(name|key)>([^<\n]{1,100})<\/\1>\s{0,80}<(?:value|string)>([^<\n]{1,2000})(?=<)/dg;
// <entry key="db.password">X</entry>, <string name="api_key">X</string>
const KEYED = /<(?:entry|add|item|string|param|property|setting)[ \t]{1,8}(?:key|name)[ \t]{0,4}=[ \t]{0,4}"([^"<>\n]{1,100})"[ \t]{0,8}>(?:<!\[CDATA\[)?([^<>\n]{1,2000}?)(?=(?:\]\]>)?<\/)/dg;
// Content-Disposition: form-data; name="password", a blank line, the value
const PART = /(?<![\w-])name="([^"\n]{1,100})"[^\n]{0,200}\r?\n(?:[A-Za-z-]{1,40}:[^\n]{0,200}\r?\n){0,4}\r?\n([^\r\n]{1,2000})/dg;

// A name and its value on a line with only space between them: server settings, image build files, listings.
const SPACED = /^[ \t]{0,40}(?:(?:ENV|ARG|LABEL|export|set)[ \t]{1,8})?([A-Za-z_\u00c0-\u024f][\w\u00c0-\u024f.-]{0,80})[ \t]{1,40}(?=(?:"[^"\n]{1,500}"|'[^'\n]{1,500}'|[^\s"':=|(){}<>,;]{1,500});?[ \t]{0,40}\r?$)/gm;
// the word after a heading or a label, which is no value
const NOT_SPACED = /^["']?(?:required|reset|field|file|policy|manager|management|storage|protected|authentication|auth|rotation|expired|incorrect|invalid|changed|updated|page|form|input|box|length|strength|hash|hashing|handling|rules?|usage|visibility|toggle|validation|confirmation|generator|recovery|requirements|complexity|settings|fields|the|a|an|to|for|of|in|on|and|or|not|with|was|has|is|are|will|can|should|must|may|check|prompt|here|none|yes|no)["']?[ \t\r]{0,8}(?:\n|$)/i;
// one plain word as the name asks for a value that does not read like one, unless the word is a password's
const PLAIN_PAIR = (line, name, value) => line.trimStart().startsWith(name) && /^[A-Za-z]{1,40}$/.test(name) && !/pass|pw|auth/i.test(name) && /^[A-Za-z][a-z]*\r?$/.test(value);
// psql's expanded rows: "password | value"
// "password<tab>X<tab>..": a row named in its first column
const FIRST_COLUMN = /^([\w.-]{1,60})\t(?!(?:user|username|name|host|type|value|description)(?![\w-]))([^\s]{1,500})(?=\t)/dgim;
const EXPANDED = /^[ \t]{0,40}([\w.-]{1,40})[ \t]{1,40}\|[ \t]{1,8}([^|\s]{1,500})(?=[ \t]{0,40}\r?$)/dgm;
// user:password@tcp(host), scott/tiger@//host, thin:user/password@host
const DRIVERS = [
    /(?<![\w.$-])[A-Za-z_][\w.$-]{0,63}(?::(?!\/\/|\d{1,5}\/)|\/)([^\s"']{1,200}?)@(?=(?:tcp[46]?|udp|unix|ssl|tcps|np|tls)[(:]|[a-z][a-z0-9]{1,15}\(|\(DESCRIPTION|\[|\/\/[\w[(])/dg,
    /:(?:thin|oci8?):[\w$.-]{1,64}\/([^\s@"']{1,200})@/dg,
];
// browser code: fill("#password", "X") and locator("#password").fill("X"), also inside a JSON string
const FILL_PAIR = /(?<![\w])(?:fill|type|setValue|send_keys|sendKeys|fill_input|selector|field)(?:\([ \t]{0,8}|["']?[ \t]{0,4}:[ \t]{0,4})\\{0,3}(["'`])((?:(?!\1)[^\\\n]|\\(?!["'`])[^\n]){1,200})\\{0,3}\1[ \t]{0,8},[ \t]{0,8}(?:["']?(?:value|text)["']?[ \t]{0,4}:[ \t]{0,4})?(?=\\{0,3}["'`])(?!\\{0,3}["'`][\w-]{0,30}\\{0,3}["'`][ \t]{0,4}:)/g;
const FILL_NEXT = /(?:\.(?:fill|type|send_keys|sendKeys|setValue|pressSequentially)\([ \t]{0,8}|\.value[ \t]{0,4}=[ \t]{0,4})(?=\\{0,3}["'`])/g;
// {"What is the DB password?": "X"}: the question is the key
const ASKED = /"([^"\\\n]{1,200}\?)\\{0,7}"[ \t]{0,8}:[ \t]{0,8}\\{0,7}"(?!(?:yes|no|skip)["\\])([^"\s\\]{6,500})(?=\\{0,7}")/dgi;
// <input type=password value=X>
const BARE_INPUT = /<(?=[^<>\n]{0,300}type[ \t]{0,4}=[ \t]{0,4}["']?password)[^<>\n]{0,300}?value[ \t]{0,4}=[ \t]{0,4}([^\s"'<>\/][^\s"'<>]{0,300})/dgi;
// --role-key X: a key flag the fixed list of flags does not name
const KEY_FLAG = /(?<![\w-])--([A-Za-z0-9_-]{0,40}?[-_]key)(?:[ \t]{1,8}|=)(?=["']?([^\s"'-][^\s"']{0,500}))/g;
// "the password is X", "use the database password X", "log in with X as password"
const SECRET_WORD = "(?:password|passphrase|passwd|passcode|pwd|secret|token|api[ -]?key)";
const SAID = [
    new RegExp(`(?<![\\w-])${SECRET_WORD}(?:[ \\t]{1,8}(?:for|of|on|to)(?:[ \\t]{1,8}[^\\s.:]{1,60}){1,4}?)?[ \\t]{1,8}(?:is now|is|was|will be|has been set to|set to)[ \\t]{1,8}(?=["'\`]?([^\\s"'\`]{1,200}))`, "dgi"),
    /(?<![\w-])(?:use|using|with|enter|type)[ \t]{1,8}(?:(?:the|my|this|your|a)[ \t]{1,8})?(?:[a-z]{1,20}[ \t]{1,8}){0,2}(?:password|passphrase|passcode)[ \t]{1,8}(?=["'`]?([^\s"'`]{1,200}))/dgi,
    /(?<![\w-])(?:with|use|using|enter|type|set)[ \t]{1,8}(?=([^\s"'`]{1,200})[ \t]{1,8}as[ \t]{1,8}(?:(?:the|your|my|a)[ \t]{1,8})?(?:[a-z]{1,20}[ \t]{1,8}){0,2}(?:password|passphrase|passcode))/dgi,
];
// an ordinary word has no digit, no sign and no capital inside it; a variable, a path or a placeholder is no value
const LIKE_A_SECRET = /^(?![$<%{/~.]|[^:]{0,200}:\/\/|[A-Za-z_][\w.]{0,80}\(|\({1,4}\{)(?=.{4})(?=.{0,200}(?:\d|[a-z][A-Z]|[!@#$%^&*_+=~|{}[\]]))/;
// "is Swordfish." or "is SWORDFISH," at the end of a clause; an ordinary lower-case word may stay
const CAPITAL = /^(?!(?:None|True|False|Null|Nil|Empty|Required|Optional|Missing|Invalid|Set|Unset)$)(?:[A-Z][a-z]{3,40}|[A-Z]{6,40})$/;
const CLAUSE_ENDS = /^["'`]?(?:[.,;!?](?=[ \t\r\n]|$)|[ \t]{0,8}(?:\r?\n|$))/;
// an encoding, an algorithm or a size says what kind it is
const DESCRIBES = /^(?:base(?:16|32|64)|utf-?8|sha-?\d{1,3}|(?:hs|rs|es|ps)\d{3}|md5|oauth2?|ed25519|aes-?\d{3}|rsa-?\d{3,4})(?:-[a-z]{1,20})?$/i;
const A_SIZE = /^[ \t]{1,4}(?:bits?|bytes?|characters|chars|digits|seconds|minutes|hours|days)(?![A-Za-z])/;
// what may follow a value whose end is plain; after anything else the sentence goes with it
const VALUE_ENDS = /^["'`]?(?:[.,;:!?)]|[ \t]{1,8}\(|[ \t]{0,8}(?:\r?\n|$)|[ \t]{1,8}(?:and|to|for|so|on|in|when|then|if|but|or|as|at|from|with)(?![A-Za-z]))/;
const SENTENCE_END = /[.!?](?=[ \t\r\n]|$)|\n|$/g;
function saidValue(m, text) {
    const value = m[1].replace(/[.,;:)]{1,4}$/, "");
    // "the token is GitHub's" names an owner
    const after = text.slice(m.indices[1][0] + value.length, m.indices[1][0] + value.length + 16);
    if (DESCRIBES.test(value) || A_SIZE.test(after) || isSensitiveName(value))
        return null;
    if (/^'s(?![A-Za-z0-9])/.test(text.slice(m.indices[1][1], m.indices[1][1] + 3)))
        return null;
    if (!(LIKE_A_SECRET.test(value) || (CAPITAL.test(value) && CLAUSE_ENDS.test(after))))
        // only "is" states the value; "use the password field" does not
        return !/(?:is now|is|was|will be|set to)[ \t]{1,8}["'`]?$/i.test(m[0]) || PREDICATE.test(text.slice(m.indices[1][0], m.indices[1][0] + 40)) ? null : clauseAt(text, m.indices[1][0]);
    const [start] = m.indices[1];
    const end = start + value.length;
    if (VALUE_ENDS.test(text.slice(end, end + 16)))
        return [start, end];
    const rest = text.slice(end, end + 200);
    SENTENCE_END.lastIndex = 0;
    return [start, end + (SENTENCE_END.exec(rest)?.index ?? rest.length)];
}
const CHANGED = /(?<![\w-])(?:(?:chang|updat|rotat|reset|switch|renam)(?:e|ed|es|ing)?[ \t]{1,8}(?:(?:the|your|my|its)[ \t]{1,8})?([A-Za-z_][\w-]{0,60})|([A-Za-z_][\w-]{0,60})(?:[ \t]{1,8}(?:(?:was|is|has been)[ \t]{1,8})?(?:changed|updated|rotated|reset|switched))?)[ \t]{1,8}from[ \t]{1,8}([^\s]{1,200})[ \t]{1,8}to[ \t]{1,8}([^\s]{1,200})/dgi;

// In front of a value: the name, then what leads to the value. Each value is read as an assigned one is.
const BEFORE = [
    // val password: String = "X", let password: &'static str = "X", password: Option[String] = Some("X")
    /(?<![\w-])([A-Za-z_]\w{0,80})[?!]?[ \t]{0,4}:[ \t]{0,4}(?:&(?:'[a-z_]{1,10}[ \t])?)?(?:[A-Za-z_]\w{0,30}(?:\.|::)){0,3}[A-Za-z_]\w{0,30}(?:<[\w<>, &']{0,40}>|\[[\w\[\], ]{0,40}\])?\??[ \t]{0,4}=[ \t]{0,4}(?:(?:Some|String::from|Optional\.of|SecretStr|Secret|String)\([ \t]{0,4})?(?=["'])/g,
    // variable "db_password" { default = "X" }
    /(?<![\w-])(?:variable|param|parameter)[ \t]{1,8}["']?([\w.-]{1,80})["']?[^{}]{0,40}\{[^{}]{0,300}?(?<![\w-])default[ \t]{0,8}[=:][ \t]{0,8}/g,
    // ${DB_PASSWORD:-X}
    /\$\{([A-Za-z_]\w{0,80}):?[-=]/g,
    // DECLARE @password varchar(50) = 'X'
    /(?<![\w-])@?([A-Za-z_]\w{0,80})[ \t]{1,8}(?:n?varchar|n?char|text|string)(?:\(\d{1,5}\))?[ \t]{0,8}(?::=|=|default)[ \t]{0,8}/gi,
    // getenv("DB_PASSWORD", "X"), add_argument("--password", default="X")
    // process.env.DB_PASS || "X", ENV.fetch("DB_PASS") { "X" }
    /(?<![\w-])([A-Za-z_]\w{0,80})["'\])]{0,3}[ \t]{0,8}(?:\|\||\?\?|\?:|[ \t]or[ \t]|\{)[ \t]{0,8}(?=["'])/g,
    /\([ \t]{0,8}["']-{0,2}([\w.-]{1,80})["'][ \t]{0,8},(?:[^()\n]{0,200}?(?<![\w-])default[ \t]{0,4}=)?[ \t]{0,8}(?=["'])/g,
    // "set NAME VALUE" of shells and tools: the value ends the command
    /(?<![\w.-])(?:set|setx|config)[ \t]{1,8}(?:-{1,2}[\w-]{1,30}[ \t]{1,8}){0,4}["']?([\w.:\/@-]{1,120})["']?[ \t]{1,8}(?!(?:to|for|in|on|the|a|an|is|via|and|or|of|with)(?![\w-])|-)(?=(?:"[^"\n]{1,500}"|'[^'\n]{1,500}'|[^\s"';&|]{1,500})[ \t]{0,40}(?:$|\n|[;&|"'`]|-))/g,
];
// The value follows these words; no name to judge.
const AFTER = [
    // CREATE USER u IDENTIFIED BY 'X'; ALTER ROLE r PASSWORD 'X'; SET PASSWORD FOR u = PASSWORD('X')
    /(?<![\w-])(?:identified[ \t]{1,8}(?:with[ \t]{1,8}\w{1,40}[ \t]{1,8})?(?:by|as)[ \t]{1,8}(?:password[ \t]{1,8})?|password(?:[ \t]{1,8}for[ \t]{1,8}[^\s=]{1,100})?(?:[ \t]{1,8}(?:(?:=|to)[ \t]{0,8})?|=[ \t]{0,8})(?:password[ \t]{0,4}\([ \t]{0,4})?)(?=['"])/gi,
    // PowerShell's -Password X, and SQL's IDENTIFIED BY X without quotes
    /(?<![\w-])-(?:password|passphrase|secret|clientsecret|apikey|token|adminpassword|newpassword)[ \t]{1,8}(?![-$(])/gi,
    /(?<![\w-])identified[ \t]{1,8}by[ \t]{1,8}(?=[^\s'"$:?<{]{3})/gi,
    // gh secret set NAME --body X
    /(?<![\w-])secret[ \t]{1,8}set[ \t]{1,8}\S{1,100}[ \t]{1,8}(?:-b|--body)[ \t=]{1,8}/g,
    // a flag, a backslash, the value on the next line
    /(?<![\w-])(?:--[\w-]{0,40}?(?:password|passwd|passphrase|secret|token)|-pw|-storepass)[ \t=]{1,8}\\\r?\n[ \t]{0,40}/g,
    /(?<![\w-])(?:sshpass|redis-cli|login|mysql)(?![\w-])[^\n]{0,200}?[ \t]-[pa][ \t]{1,8}\\\r?\n[ \t]{0,40}/g,
    // "Mot de passe : X" and the like, names of several words
    /(?<![\w\u00c0-\u024f])(?:mot de passe|cl[e\u00e9] secr[e\u00e8]te|parola d['\u2019]ordine|palavra[- ](?:passe|chave))[ \t]{0,8}[:=][ \t]{0,8}/gi,
    // ConvertTo-SecureString "X"
    /(?<![\w-])ConvertTo-SecureString(?:[ \t]{1,8}-(?:String|AsPlainText|Force)){0,3}[ \t]{1,8}(?=["'])/gi,
    // sudo -S <<< "X"
    /(?<![\w-])(?:sudo(?:[ \t]{1,8}-\w{1,10}){0,4}[ \t]{1,8}-S|--password-stdin|chpasswd|kinit|--stdin|--with-token)(?![\w-])[^\n<]{0,200}<<<[ \t]{0,8}/g,
    // a password typed at a prompt: "password for bob: X" alone on its line
    /(?<![\w-])(?:password|passphrase|passcode)[ \t]{1,8}(?:for|of)[ \t]{1,8}[^\n:]{1,100}:[ \t]{1,8}(?=[^\s]{1,500}[ \t]{0,40}(?:\r?\n|$))/gi,
    // expect "assword:" then send "X"; child.expect(..) then child.sendline("X")
    /assword[^\n]{0,80}(?:\n|;|\{)[ \t]{0,40}(?:[\w.]{0,40}\.)?send(?:line)?(?:[ \t]{0,8}\(|[ \t]{1,8}(?:--[ \t]{1,8})?)[ \t]{0,8}(?=["'])/gi,
    // network device settings
    /(?=enable|username)(?<=(?:^|\n)[ \t]{0,40})(?:enable|username[ \t]{1,8}\S{1,64})[ \t]{1,8}(?:secret|password)[ \t]{1,8}(?:\d[ \t]{1,8})?/g,
    // flags that mean a password whatever the program
    /(?<![\w-])(?:--?(?:storepass|keypass|srcstorepass|deststorepass|srckeypass|destkeypass|pw|pwd|pass|passcode|requirepass|masterauth)(?:[ \t]{1,8}|=)(?!-)|-pass(?:in|out)?[ \t]{1,8}pass:|\/(?:p|pass|password):(?![A-Z][A-Za-z]{2,60}=))/gi,
];
// [program, what stands right before its password on the same line]
const PROGRAMS = [
    [/redis-cli/, /[ \t](?:-a|--pass)[ \t=]{1,8}/],
    [/zip|unzip|sqlcmd|mosquitto_(?:pub|sub)/, /[ \t]-P[ \t]{0,8}/],
    [/7z|7za|mongo|mongosh|mongodump|mongorestore|az|cf/, /[ \t]-p[ \t=]{0,8}(?!-)/],
    [/ldapsearch|ldapadd|ldapmodify|ldapdelete|ldappasswd/, /[ \t]-w[ \t]{0,8}/],
    [/smbclient|rpcclient|smbmount/, /[ \t]-U[ \t]{0,8}[^\s%]{1,100}%/],
    [/curl/, /[ \t](?:-b|--cookie)[ \t=]{0,8}(?=["']?[^\s"'=]{1,100}=)/],
    [/openssl/, /[ \t]-k[ \t]{1,8}/],
    [/htpasswd/, /[ \t]-[A-Za-z]{0,6}(?:nb|bn)[A-Za-z]{0,6}(?:[ \t]{1,8}-C[ \t]{1,8}\d{1,3})?[ \t]{1,8}[^\s-]\S{0,200}[ \t]{1,8}/],
    [/htpasswd/, /[ \t]-(?![A-Za-z]{0,6}n)[A-Za-z]{0,6}b[A-Za-z]{0,6}(?:[ \t]{1,8}-C[ \t]{1,8}\d{1,3})?[ \t]{1,8}\S{1,300}[ \t]{1,8}[^\s-]\S{0,200}[ \t]{1,8}/],
    [/net[ \t]{1,8}use/, /[ \t]\/user:\S{1,100}[ \t]{1,8}/],
].map(([program, flag]) => [new RegExp(`(?<![\\w-])(?:${program.source})(?![\\w-])`, "g"), flag]);
// Password files with fields by position, when the text names the file.
// A line that is one by its shape alone: a host (not a source file), a port of four or five digits.
const PGPASS_LINE = /^(?:[ \t]{0,8}\d{1,9}(?:\t|\u2192))?(?:localhost|\*|(?![\w.-]{0,200}\.(?:log|ts|tsx|js|jsx|py|go|rs|c|cpp|java|rb|md|txt|json|yml|yaml|sh|css|html):)[\w-]{1,63}(?:\.[\w-]{1,63}){1,6}):(?:\*|[1-9]\d{3,4}):(?:\*|[A-Za-z_][\w-]{0,63}):(?:\*|[A-Za-z_][\w.-]{0,63}):([^\s:"']{1,200})(?=[ \t]{0,8}\r?$)/dgm;
const FILES = [
    [/pgpass/, /^(?:[^\n"':]{0,80}["'])?[^:\n"'#]{1,200}:(?:\d{1,5}|\*):[^:\n]{1,100}:[^:\n]{1,100}:([^\n"']{1,200})/dgm],
    [/htpasswd|shadow/, /^(?:[ \t]{0,8}\d{1,9}(?:\t|\u2192))?[\w.-]{1,64}:(\$[^\s:]{6,200})/dgm],
];

function sweepForms(text) {
    // value of the tag or part starting at `at`, matched with indices
    const within = (at, span) => [at + span[0], at + span[1]];
    // a sweep only takes text away, so a sign that is missing now stays missing
    const [hasTag, hasTab, hasBar, hasQuestion] = ["<", "\t", "|", "?"].map((sign) => text.includes(sign));
    let out = !hasTag ? text : sweep(text, TAG, (m) => {
        const attributes = [...m[0].matchAll(ATTRIBUTE)];
        const named = attributes.some((a) => NAMES.test(a[1]) && isSensitiveName(a[2] ?? a[3]));
        const held = named && attributes.find((a) => HOLDS.test(a[1]) && (a[2] ?? a[3]) !== "");
        return held ? within(m.index, held.indices[2] ?? held.indices[3]) : null;
    });
    out = sweepTables(sweepFields(out));
    // "password changed from X to Y"
    // the two patterns with no fixed word to start from run only where their word or sign stands
    out = !/[ \t]from[ \t]/i.test(out) ? out : sweep(out, CHANGED, (m) => {
        const bare = m[2] !== undefined && !/(?:changed|updated|rotated|reset|switched)[ \t]{1,8}from/i.test(m[0]);
        const words = bare && [m[3], m[4]].every((side) => /^[a-z]{1,30}[.,]?$/i.test(side));
        return isSensitiveName(m[1] ?? m[2]) && !words ? [m.indices[3][0], m.indices[4][1]] : null;
    });
    if (hasTag) {
        out = sweep(out, ELEMENTS, (m) => isSensitiveName(m[2]) ? m.indices[3] : null);
        out = sweep(out, KEYED, (m) => isSensitiveName(m[1]) ? m.indices[2] : null);
    }
    out = sweep(out, PART, (m) => isSensitiveName(m[1]) ? m.indices[2] : null);
    out = sweep(out, SPACED, (m, t) => {
        const at = m.index + m[0].length;
        if (!isSensitiveName(m[1]) || NOT_SPACED.test(t.slice(at, at + 60)))
            return null;
        const span = literalAt(t, at);
        // a quoted value is meant as one, whatever it reads like
        return span && (span[0] > at || !PLAIN_PAIR(m[0], m[1], t.slice(...span))) ? span : null;
    });
    out = !hasTab ? out : sweep(out, FIRST_COLUMN, (m) => isSensitiveName(m[1]) && !isSensitiveName(m[2]) ? m.indices[2] : null);
    out = !hasBar ? out : sweep(out, EXPANDED, (m) => isSensitiveName(m[1]) && !isSensitiveName(m[2])
        && !/^(?:user|username|name|type|value|description|text|varchar|string)$/i.test(m[2]) ? m.indices[2] : null);
    for (const pattern of out.includes("@") ? DRIVERS : [])
        out = sweep(out, pattern, (m) => m.indices[1]);
    out = sweep(out, FILL_PAIR, (m, t) => namesSecret(m[2]) ? literalAt(t, m.index + m[0].length) : null);
    out = sweep(out, FILL_NEXT, (m, t) => {
        // what picks the field stands before the call, on the same line
        const picked = t.slice(Math.max(0, m.index - 200), m.index).trimEnd().split("\n").at(-1);
        return namesSecret(picked.replace(/(?<=[a-z])(?:Input|Field|Box|_input|_field)(?![A-Za-z])/g, "")) ? literalAt(t, m.index + m[0].length) : null;
    });
    for (const pattern of BEFORE) {
        out = sweep(out, pattern, (m, t) => isSensitiveName(m[1].slice(m[1].lastIndexOf("/") + 1))
            ? literalAt(t, m.index + m[0].length) : null);
    }
    for (const pattern of AFTER)
        out = sweep(out, pattern, (m, t) => literalAt(t, m.index + m[0].length));
    for (const [program, flag] of PROGRAMS) {
        let from = 0; // never look at the same stretch twice
        out = sweep(out, program, (m, t) => {
            const start = Math.max(m.index + m[0].length, from);
            const window = t.slice(start, start + 500).split(CUT, 1)[0];
            const found = flag.exec(window);
            from = start + (found ? found.index : window.length);
            return found ? literalAt(t, start + found.index + found[0].length) : null;
        });
    }
    out = sweep(out, KEY_FLAG, (m, t) => isSensitiveName(m[1]) || looksKey(m[1], m[2]) ? literalAt(t, m.index + m[0].length) : null);
    for (const pattern of SAID)
        out = sweep(out, pattern, saidValue);
    out = !hasQuestion ? out : sweep(out, ASKED, (m) => namesSecret(m[1]) ? m.indices[2] : null);
    out = !hasTag ? out : sweep(out, BARE_INPUT, (m) => m.indices[1]);
    out = sweep(out, PGPASS_LINE, (m) => m.indices[1]);
    for (const [file, pattern] of FILES) {
        if (file.test(out))
            out = sweep(out, pattern, (m) => m.indices[1]);
    }
    return out;
}

module.exports = { sweepForms, maskShape, namesSecret, NAME_KEY, VALUE_KEY };
