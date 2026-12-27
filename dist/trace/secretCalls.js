"use strict";
// Secrets known by where they stand: in a call or command that logs in, behind a program's short flag, or in a
// test step that fills a password field. No list of functions: the name says what the call is for.
const { mayHold, namesForeign } = require("./secretWords.js");
const { isNotTyped } = require("./secretLookups.js");
const { MARK, sweep } = require("./secretValues.js");

// every span of `spans` (in order, apart) replaced by the mark
function hide(text, spans) {
    let out = "";
    let done = 0;
    for (const [a, b] of spans.sort((x, y) => x[0] - y[0])) {
        if (a < done || b <= a || !text.slice(a, b).trim() || text.slice(a, b).includes(MARK))
            continue;
        out += text.slice(done, a) + MARK;
        done = b;
    }
    return done === 0 ? text : out + text.slice(done);
}

// quoted strings, plain or escaped; `d` gives the content's place
const STRING = /(\\{0,7})(["'`])((?:(?!\2)[^\\\n]|\\(?!\2)[^\n]){0,300}?)\1\2/dg;
const strings = (piece, at) => [...piece.matchAll(STRING)].map((m) => ({ text: m[3], at: at + m.index, span: [at + m.indices[3][0], at + m.indices[3][1]] }));

// --- calls ---
const LOGS_IN = /connect|log_?in|log_?on|sign_?in|auth|user|account|credential|client|session|bind|mysql|maria|postgres|pgx?_|mongo|redis|smtp|imap|pop3|ftp|ssh|ldap|amqp|kafka|mqtt|nats|rabbit|jdbc|driver|pdo|odbc|oracle|clickhouse|cassandra|elastic|dbi|sql/i;
// a name that itself says "log in" is trusted with a plain first word as the user
const SIGNS_IN = /log_?in|log_?on|sign_?in|auth|credential|connect|bind/i;
const CALL = /(?<![\w$])([A-Za-z_$][\w$]{0,40}(?:(?:\.|::|->|:)[A-Za-z_$][\w$]{0,40}){0,5})[ \t]{0,2}(?=\()/g;
const HOST = /^(?:(?:[a-z][\w+.-]{0,30}:)?\/\/|[a-z]{2,12}:[^\s]{0,100}(?:host|dbname)=|(?:jdbc|dbi):)|^(?:localhost|[\w-]{1,63}(?:\.[\w-]{1,63}){1,6})(?::\d{1,5})?$|^(?:root|admin|administrator|sa|postgres|guest|system)$|^[\w.+-]{1,64}@[\w.-]{1,120}$|^(?:cn|uid)=/i;
const WHO = /(?<![A-Za-z])(?:\w{0,20}(?:user|host|email|addr)\w{0,20}|url|server|dsn)(?![A-Za-z])/i;
const OPTION = /^(?:true|false|utf-?8|tcp|udp|get|post|put|delete|head|r|w|rb|wb|json|text|require|disable|prefer|ssl|tls|none|null|http|https|mysql|postgres|sqlite|active|admin|utf8mb4|latin1|(?:application|text|image|multipart)\/[\w.+-]{1,60})$/i;

// index after the bracket closing the one at i, within 600 characters; quotes are stepped over
function close(text, i) {
    let depth = 0;
    let quote = "";
    for (let j = i; j < Math.min(text.length, i + 600); j++) {
        const c = text[j];
        if (c === "\\")
            j += 1;
        else if (quote)
            quote = c === quote || c === "\n" ? "" : quote;
        else if (c === '"' || c === "'" || c === "`")
            quote = c;
        else if (c === "(")
            depth += 1;
        else if (c === ")" && (depth -= 1) === 0)
            return j;
    }
    return Math.min(text.length, i + 600);
}

function findCalls(text) {
    const spans = [];
    let past = 0;
    CALL.lastIndex = 0;
    for (let m = CALL.exec(text); m; m = CALL.exec(text)) {
        if (!LOGS_IN.test(m[1]) || m.index < past)
            continue;
        const open = m.index + m[0].length;
        const end = close(text, open);
        const inside = text.slice(open + 1, end);
        const found = strings(inside, open + 1);
        // the anchor: a host or user, as a string or as a variable's name before the first string
        let first = found.findIndex((s) => HOST.test(s.text));
        let from = first + 1;
        const signs = SIGNS_IN.test(m[1]);
        // login("bob", "10.0.0.7"): the user comes first, what follows him is no host
        if (signs && first > 0 && /^[\w.\\-]{1,40}$/.test(found[0].text))
            [first, from] = [-1, 1];
        // Open("mysql", "bob", "X"): a driver's name, then a user
        if (first < 0 && found.length >= 3 && /^(?:mysql|postgres|postgresql|sqlserver|mssql|oracle)$/.test(found[0].text))
            [first, from] = [0, 2];
        if (first < 0 && found.length > 0 && WHO.test(inside.slice(0, found[0].at - open - 1)))
            from = 0;
        else if (first < 0 && SIGNS_IN.test(m[1]) && found.length >= 2 && /^[\w.\\-]{1,40}$/.test(found[0].text))
            from = 1;
        else if (first < 0 && /(?:^|[._>:])auth$/i.test(m[1]) && found.length === 1)
            from = 0;
        else if (first < 0)
            continue;
        if (/pdo|mysqli/i.test(m[1]) && found.length - from >= 2 && /^[A-Za-z][\w.-]{0,30}$/.test(found[from].text))
            from += 1;
        found.slice(from).forEach((s, i) => {
            const word = /^[^\s]{3,64}$/.test(s.text) || signs && /^(?=.{3,64}$)\p{L}{2,20}(?:[ -]\p{L}{2,20}){1,7}$/u.test(s.text);
            // the first after the anchor may still be a host or a database; what follows a user is not
            const place = HOST.test(s.text) && !(signs && (i > 0 || from > first + 1 || first < 0));
            if (word && !OPTION.test(s.text) && !place)
                spans.splice(spans.length, 0, s.span);
        });
        past = end;
    }
    return hide(text, spans);
}

// --- commands ---
// a word that is no flag, path, file, host or variable
const WORD = "([^\\s\"'`;|&<>$(){}-][^\\s\"'`;|&<>]{2,100})";
const Q = "(?:\\\\{0,7}[\"'])?";
// for these "--user" is a switch or a name, and what follows is a command, a package or a database
const NOT_LOGINS = "systemctl|journalctl|loginctl|systemd-run|pip3?|flatpak|mysql|mariadb|psql|mysqldump|pg_dump|runuser|docker[ \\t]{1,4}(?:run|exec)";
const SWITCHED = /^(?:sudo|systemctl|journalctl|loginctl|pip3?|flatpak)$/;
const COMMANDS = [
    // add_user NAME X, "user add name NAME X", "users create NAME X"
    new RegExp(`(?<![\\w-])(?:add[_-]?user|create[_-]?user|user[ -](?:add|create)(?:[ \\t]{1,4}name)?|passwd[ -]set|set[_-]password|change[_-]password)[ \\t]{1,4}${Q}(?!-|name(?![\\w-]))[\\w.@-]{1,60}${Q}[ \\t]{1,4}${Q}${WORD}`, "dgi"),
    // -u NAME X, --user NAME X
    new RegExp(`(?<![\\w-])(?<!(?<![\\w-])sudo[ \\t]{1,4})(?<!(?<![\\w-])(?:${NOT_LOGINS})(?![\\w-])[^\\n;&|]{0,60})(?:-[uU]|--user|--username)[ \\t]{1,4}${Q}[\\w.@-]{1,60}${Q}[ \\t]{1,4}${Q}(?![\\w.-]{0,80}(?:/|\\.[A-Za-z]{2,5}(?![\\w.])))(?![\\w.-]{1,80}:[\\w.-])(?=[^\\s"']{0,100}(?:\\d|[!@#$%^*+=])|[A-Za-z]{8,})${WORD}`, "dg"),
    // ftp's "user NAME X", lftp's "-u NAME,X"
    new RegExp(`(?=user[ \\t]|-u[ \\t])(?<![\\w-])(?:(?<=(?:^|[\\n;&|>"'\\\\])[ \\t]{0,8})user[ \\t]{1,4}(?=[\\w.@-]{1,60}[ \\t]{1,4}[^\\s]{0,60}(?:\\d|[!@#$%^*]|[a-z]{9}))[\\w.@-]{1,60}[ \\t]{1,4}|-u[ \\t]{1,4}[\\w.@-]{1,60},)${WORD}`, "dg"),
    // reset-admin-password X
    new RegExp(`(?<![\\w-])(?:re)?set-(?:[a-z]{1,12}-){0,2}password[ \\t]{1,4}(?!-)${Q}${WORD}`, "dg"),
    // redis: ACL SETUSER name on >X
    /(?<![\w-])SETUSER[ \t]{1,4}[^\n]{0,200}?[ \t]["']?>([^\s"']{1,200})/dgi,
    // user/X@database
    /(?<![\w-])(?:sqlplus|sqlcl|rman|expdp?|impdp?|sqlldr|connect|conn|tnsping|dgmgrl)(?:[ \t]{1,4}[\w=.-]{1,40}){0,4}?[ \t]{1,4}["']?[A-Za-z_][\w$#.]{0,40}\/([^\s@/"']{1,200})(?=@|["']?(?:[ \t]|$))/dgim,
    // net user NAME X, mosquitto_passwd -b FILE NAME X, rabbitmqctl change_password NAME X
    new RegExp(`(?<![\\w-])(?:net[ \\t]{1,4}user[ \\t]{1,4}[\\w.$-]{1,60}|mosquitto_passwd(?:[ \\t]{1,4}-[a-zA-Z]{1,3}){0,3}[ \\t]{1,4}\\S{1,100}[ \\t]{1,4}[\\w.@-]{1,60})[ \\t]{1,4}${Q}(?![/*])${WORD}`, "dg"),
    // smbclient //host/share X
    /(?<![\w-])smbclient[ \t]{1,4}\/\/\S{1,100}[ \t]{1,4}(?!-)([^\s"']{3,100})/dg,
];
// an array of arguments that names a user: the loose words after it
function findArguments(m) {
    const found = strings(m[0], m.index);
    const user = found.findIndex((s) => /^(?:-u|--user|--username)$/.test(s.text));
    return user < 0 || found.some((s) => SWITCHED.test(s.text)) ? [] : found.slice(user + 2).filter((s, i, rest) => !s.text.startsWith("-") && !(i > 0 && rest[i - 1].text.startsWith("-"))
        && /^[^\s/]{3,100}$/.test(s.text) && !HOST.test(s.text)).map((s) => s.span);
}

// --- programs ---
const PROGRAM = /(?<![\w.\/-])(?:ssh-keygen|openssl|zip|unzip|zipcloak|7z|7za|rar|unrar|qpdf|pdftk|gpg|age|useradd|usermod|keytool|cryptsetup|veracrypt|htpasswd|ldapsearch|ldappasswd|ldapadd|ldapmodify|mosquitto_(?:pub|sub)|smbpasswd|influx|sqlcmd|bcp|mysqladmin|wifi-qr|nmcli)(?![\w.-])/g;
// the flags that take a password or a passphrase, then their value: -N X, -pX, --encrypt X X, user_pw X
const FLAGGED = /(?<![\w-])(?:-(?:N|P|W|w|k|K|p)(?:[ \t]{0,4}|=)|-hp|--(?:encrypt|passphrase|password|pass|new-passphrase|key-passphrase)(?:[ \t]{1,4}|=)|(?:user_pw|owner_pw|password)[ \t]{1,4}|<<<[ \t]{0,4})(?![ \t]*-)/g;
const ARGUMENT = /[ \t]{0,4}(?:(\\{0,7})(["'])((?:(?!\2)[^\n]){0,300}?)\1\2|([^\s"';|&<>]{1,200}))/dy;
const COMMAND_END = /(?<!\\)\n|[;|&](?![^\s])|&&|\|\|/;

function findPrograms(text) {
    const spans = [];
    let past = 0;
    for (const program of text.matchAll(PROGRAM)) {
        if (program.index < past)
            continue;
        const rest = text.slice(program.index, program.index + 600);
        const command = rest.slice(0, COMMAND_END.exec(rest)?.index ?? rest.length);
        past = program.index + command.length;
        for (const flag of command.matchAll(FLAGGED)) {
            ARGUMENT.lastIndex = flag.index + flag[0].length;
            // --encrypt takes the user's and the owner's password
            for (let n = 0; n < (flag[0].startsWith("--encrypt") ? 2 : 1); n++) {
                const value = ARGUMENT.exec(command);
                if (!value)
                    break;
                const word = value[3] ?? value[4];
                // files, sizes and short switches are no secrets
                if (word.length < 3 || /^(?:\d{1,5}|pass:.*|file:.*|env:.*|stdin)$|^[.~]?\/|\.[A-Za-z0-9]{1,5}$|^\$/.test(word))
                    continue;
                spans.splice(spans.length, 0, (value.indices[3] ?? value.indices[4]).map((i) => i + program.index));
            }
        }
    }
    return hide(text, spans);
}

// --- test steps ---
const FILLS = /(?<![A-Za-z])(?:fill|fill_?in|fill_?field|fillasync|type|type_?text|typetext|send_?keys|set_?value|set_?text|enter|enter_?text|input|input_?text|input_?password|perform_?text_?input|replace_?text|write)(?:s|ing)?(?![a-z])(?![ \t]{0,2}[=:])|performTextInput|\.sendKeys|typeText|fillField|Input (?:Text|Password)|Fill (?:Text|Secret)/i;
const SECRET_FIELD = /password|passwd|passphrase|(?<![A-Za-z])(?:pwd|pw|pin)(?![a-z])/i;
// a string that points at the field and is not what goes into it
const SELECTOR = /^(?:[#.\[\/]|(?:id|css|xpath|name|testid|data-test\w*)[=:])|^(?:password|passwd|pwd|pin|pass phrase|passphrase|current password|new password|confirm password)$/i;
const LINE = /[^\n]{1,600}/g;
const CALLED = /[\w$\]]\(/;
// the verb, then at most four words, other quoted strings left out, up to this one
const NEAR = new RegExp(`(?:${FILLS.source})(?:[ \\t:]{1,4}(?:"[^"\\n]{0,80}"|'[^'\\n]{0,80}'|[^\\s"'\`]{1,30})){0,4}[ \\t:=]{1,4}["'\`\\\\]{0,8}$`, "i");
// "stays in `side-panel`": where something is, but "fill in 'x'" types it
const PLACE = /(?<!(?:fill|type|key|enter)(?:s|ed|ing)?[ \t])(?<![a-z])(?:in|inside|into|on|from)[ \t]{1,4}(?:the[ \t]{1,4})?$/i;

function findSteps(text) {
    const spans = [];
    const abroad = mayHold(text);
    if (!(SECRET_FIELD.test(text) || abroad) || !FILLS.test(text))
        return text;
    // prose puts several statements on a line; a call keeps its ";"
    const clauses = [...text.matchAll(LINE)].flatMap((m) => CALLED.test(m[0]) ? [m]
        : [...m[0].matchAll(/(?:(?!;[ \t])[^\n])+/g)].map((part) => Object.assign(part, { index: m.index + part.index })));
    for (const m of clauses) {
        const line = m[0];
        if (!FILLS.test(line) || !(SECRET_FIELD.test(line) || abroad && namesForeign(line)))
            continue;
        const quoted = strings(line, m.index).filter((s) => s.text.length >= 3 && !SELECTOR.test(s.text) && !isNotTyped(text, s.at, s.text) && !PLACE.test(text.slice(Math.max(0, s.span[0] - 30), s.span[0] - 1)) && !/^["'`]?[ \t]{0,2}:/.test(text.slice(s.span[1] + 1, s.span[1] + 4)) && !/^[\w.]{0,40}password[\w.]{0,40}$/i.test(s.text));
        // in prose the typed string stands right behind the verb; any other quoted word is only mentioned
        const typed = CALLED.test(line) ? quoted : quoted.filter((q) => NEAR.test(line.slice(0, q.span[0] - 1 - m.index)));
        for (const s of typed.filter((q) => !/(?<![\w-])(?!value=)[\w-]{1,30}=\{?$/.test(text.slice(q.at - 32 > 0 ? q.at - 32 : 0, q.at))))
            spans.splice(spans.length, 0, s.span);
        // keyword tables: cells apart by two spaces or a tab; the value stands after the field's cell
        const cells = [...line.matchAll(/(?:(?![ \t]{2}|[\t|])[^\n])+/g)];
        if (quoted.length === 0 && cells.length >= 3 && FILLS.test(cells[0][0].trim()))
            for (const cell of cells.slice(2)) {
                const lead = cell[0].length - cell[0].trimStart().length;
                if (!SELECTOR.test(cell[0].trim()) && !cell[0].trim().startsWith("$"))
                    spans.splice(spans.length, 0, [m.index + cell.index + lead, m.index + cell.index + cell[0].trimEnd().length]);
            }
    }
    return hide(text, spans);
}

function sweepCalls(text) {
    let out = text;
    if (out.includes("("))
        out = findCalls(out);
    for (const pattern of COMMANDS)
        out = sweep(out, pattern, (m) => m.indices[1]);
    out = hide(out, [...out.matchAll(/\[[^[\]]{0,600}\]/g)].flatMap(findArguments));
    out = findPrograms(out);
    return findSteps(out);
}

module.exports = { sweepCalls, hide };
