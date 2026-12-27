"use strict";
// A value stated beside a password word: "the password for X is now Y" in several languages, "password Y no
// longer works", "type Y when it asks for the password". Every repeat is bounded.
const word = (list) => `(?:${list})(?![\\p{L}\\p{N}_])`;

// verbs of being, and "now" where the language leaves the verb out
const BEING = word("is|was|lautet|heißt|ist|war|est|était|sera|es|era|son|está|è|é|será|jest|to|был|была|теперь|сейчас|это|является|wordt|är|er|olur|adalah");
const ADVERB = word("now|currently|still|jetzt|nun|neu|aktuell|désormais|maintenant|ahora|ya|adesso|ora|agora|teraz|obecnie|теперь|сейчас|nu|nå|nu");
// after the password word: up to four words ("für den Drucker", "de la impresora ahora"), the verb, the value
// what may stand between: nothing, or a phrase that says which one ("for the printer", "du portail", "от сервера")
const WHICH = word("at|behind|under|near|upstairs|downstairs|here|there|bei|beim|auf|an|chez|sur|dans|en|op|bij|på|в|у|на|for|of|on|to|für|von|vom|des|der|du|de|del|da|do|dos|della|di|per|para|pour|à|al|от|к|на|для|van|voor|na|w|dla|till|för|til|im|in|am|zum|zur");
// "la contraseña nueva es X"
const NEWNESS = word("new|current|nueva|actual|nouveau|neue|aktuelle|nuovo|nova|nieuwe|nowe|новый|nya|nytt");
// the words that open such a clause, then up to six words; a comma may stand before and behind it
const CLAUSE = word("that|which|we|i|I|you|they|our|das|die|den|der|welches|welche|wir|ich|que|qu['’]on|qui|nous|on|je|j['’]utilise|usamos|uso|che|usiamo|uso|który|którą|którego|której|używamy|używam|который|которую|мы|я|som|vi|dat|wij|we|ik|jag|jeg");
const RELATIVE = `(?:,?[ \\t]{1,4}${CLAUSE}(?:[ \\t]{1,4}(?!${BEING})[\\p{L}\\p{N}'’-]{1,30}){0,6}?,?)?`;
// the item may end the place before its head word does: "WPA2 key", "WLAN-code"
const HEAD = word("key|code|password|passphrase|passcode|pin|PIN|Passwort|Kennwort");
const STATED = new RegExp(`^(?:[ \\t-]{1,2}${HEAD})?(?:[ \\t]{1,4}${NEWNESS})?(?:[ \\t]{1,4}(?=${WHICH})(?!${BEING}[ \\t]{1,4}[^ \\t]{1,60}$)[\\p{L}]{1,8}(?:[ \\t]{1,4}(?!${BEING})[\\p{L}\\p{N}'’-]{1,30}){0,5}?)?${RELATIVE}[ \\t]{1,4}${BEING}(?:[ \\t]{1,4}${ADVERB}){0,2}[ \\t]{1,4}`
    + "[\"'„“«`*]{0,3}([^\\s\"'„“”«»`*,;:!?()]{3,60}?)(?=[\"'”“»`*]{0,3}(?:[,;!?)]|\\.?[ \\t]{0,8}$|\\.[ \\t]|[ \\t]{1,4}[-—–(]))", "du");
// what a sentence says about a password instead of stating it: words and participles of those languages
const PREDICATE = new RegExp("^(?:"
    + "[a-z]{2,20}(?:ed|ing)|ge\\p{L}{2,20}(?:t|en)|(?:ab|an|aus|ein|zurück|ver|be)\\p{L}{2,20}(?:t|en)|\\p{L}{2,20}(?:é|ée|és|ées|ado|ada|ido|ida|ato|ata|ito|any|ona|ane|ться|ан|ана|ено|ен|ена)|\\p{L}{2,20}(?:lich|ig|bar|isch|able|ible|mente|ment|ly)|"
    + "the|a|an|not|no|in|on|at|of|for|from|to|too|so|very|now|then|also|wrong|right|correct|incorrect|valid|invalid|safe|secure|insecure|weak|strong|long|short|new|old|same|empty|null|none|optional|required|missing|unknown|ready|fine|ok|done|"
    + "nicht|kein|keine|falsch|richtig|leer|neu|alt|sicher|unsicher|zu|sehr|auch|noch|schon|der|die|das|ein|eine|"
    + "pas|incorrecte?|vide|faux|fausse|trop|très|le|la|les|un|une|"
    + "incorrect[ao]|vací[ao]|muy|demasiado|el|los|las|una|segur[ao]|"
    + "errat[ao]|vuot[ao]|troppo|molto|il|lo|uno|vazi[ao]|muito|não|o|os|um|uma|"
    + "nie|zły|złe|błędne|błędny|puste|poprawne|za|bardzo|"
    + "nieprawidłow\\p{L}|не|неверный|неправильный|пустой|слишком|очень|готов|fel|feil|tom|tomt|för|for"
    + ")(?![\\p{L}\\p{N}_-])", "iu");

// "the password X no longer works"
const BROKEN = /^[ \t]{1,4}["'`]{0,2}(?!(?:policy|field|reset|link|form|manager|check|hash|rule|rules|page|prompt|file|login|auth|authentication|sign-in|recovery|rotation|validation|input|box|dialog|screen|flow|feature|endpoint|option|protection|entry|button|reminder|expiry|expiration|you|it|that|which|also|has|have|is|was|no|does|doesn't|still|just|then|now)(?![\w-]))([^\s"'`,;:!?()]{3,60})["'`]{0,2}[ \t]{1,4}(?:no longer works|does(?:n't| not) work|stopped working|has expired|still works|is wrong)/di;
// "type X when it asks for the password"
const ASKED = /(?<![\w-])(?:type|enter|paste|use|say)[ \t]{1,4}["'`]{0,2}(?!(?:the|a|an|it|this|that|them|these|those|one|yes|no|y|n|your|my|our|their|his|her|its|credentials|value|yours|mine|something|anything|nothing|here|there|sudo|ssh|both|whatever|same)(?![\w-]))([^\s"'`,;:!?()]{3,60})["'`]{0,2}[ \t]{1,4}(?:when|if|once|where)[ \t]{1,4}[^.!?\n]{0,50}?(?<![a-z])(?:password|passphrase|passcode|pin)(?![a-z])/dgi;

// rest: the sentence behind the password word; returns the value's place in it
function stated(rest) {
    const broken = BROKEN.exec(rest);
    if (broken)
        return broken.indices[1];
    const found = STATED.exec(rest);
    return found && !PREDICATE.test(found[1]) && !/^[a-z]+(?:_[a-z]+)+$/.test(found[1]) ? found.indices[1] : null;
}

// values named before the password word
const asked = (sentence) => [...sentence.matchAll(ASKED)].map((m) => m.indices[1]);

module.exports = { stated, asked };
