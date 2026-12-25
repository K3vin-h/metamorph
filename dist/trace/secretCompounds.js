"use strict";
// Labels made of parts: a head word (code, key, number ...) and a word for what it opens (door, alarm, card ...),
// in either order, glued or joined by a small word. Under such a label the value is hidden whatever it looks like.

const { isForeign } = require("./secretWords.js");

// [heads, openers, joiners] per language
const LANGUAGES = [
    ["code|key|phrase|word|number|combination|answer|credentials|pin|login",
        "door|gate|alarm|safe|vault|phone|card|sim|wi-?fi|wlan|router|account|admin|unlock|entry|recovery|backup|garage|lock|locker|keypad|voicemail|screen|master|network|server|database|bank|mailbox|intercom",
        "for(?: the| my| our)?|to(?: the| my| our)?|of(?: the| my| our)?"],
    ["code|pin|kennung|kombination|schlüssel|passwort|kennwort|nummer|antwort",
        "tür|tor|alarm|safe|tresor|telefon|handy|karte|sim|wlan|router|konto|admin|entsperr|zugang|eingang|wiederherstellungs|garage|schloss|netzwerk|server|datenbank|bank", "für(?: die| das| den)?|zur|zum|von|der"],
    ["code|clé|cle|mot|numéro|combinaison|réponse|identifiants",
        "porte|portail|alarme|coffre|téléphone|carte|sim|wifi|wi-fi|routeur|compte|admin|déverrouillage|entrée|récupération|secours|garage|réseau|serveur|banque", "de(?: la| l'| mon| ma)?|du|d'|pour(?: la| le)?"],
    ["código|clave|palabra|número|combinación|respuesta|credenciales|contraseña",
        "puerta|portón|alarma|caja fuerte|bóveda|teléfono|tarjeta|sim|wifi|wi-fi|router|cuenta|admin|desbloqueo|entrada|recuperación|respaldo|garaje|cerradura|red|servidor|banco", "de(?: la| mi)?|del|para(?: la| el)?"],
    ["codice|chiave|parola|numero|combinazione|risposta|credenziali|password",
        "porta|cancello|allarme|cassaforte|telefono|carta|scheda|sim|wifi|wi-fi|router|account|admin|sblocco|ingresso|recupero|garage|rete|server|banca", "di|del|della|dell'|per(?: la| il)?"],
    ["código|chave|palavra|número|combinação|resposta|credenciais|senha",
        "porta|portão|alarme|cofre|telefone|cartão|sim|wifi|wi-fi|roteador|conta|admin|desbloqueio|entrada|recuperação|garagem|fechadura|rede|servidor|banco", "de|da|do|para(?: a| o)?"],
    ["code|sleutel|woord|nummer|combinatie|antwoord|wachtwoord",
        "deur|poort|alarm|kluis|telefoon|kaart|sim|wifi|router|account|admin|ontgrendel|toegang|herstel|garage|slot|netwerk|server|bank", "van(?: de| het)?|voor(?: de| het)?"],
    ["kod|klucz|hasło|numer|kombinacja|odpowiedź", "drzwi|bramy|alarmu|sejfu|telefonu|karty|sim|wifi|wi-fi|routera|konta|admina|odblokowania|wejścia|odzyskiwania|garażu|sieci|serwera|banku", "do|dla|od"],
    ["kod|nyckel|kode|nøkkel|nøgle|nummer|lösenord|passord|adgangskode",
        "dörr|port|larm|alarm|kassaskåp|safe|telefon|kort|sim|wifi|router|konto|admin|dør|hjem|garage|nätverk|netværk|nettverk|server|bank", "till|för|til|for"],
    ["код|ключ|пароль|номер|комбинация|ответ|слово", "двери|домофона|ворот|сигнализации|сейфа|телефона|карты|sim|wi-fi|вайфая|роутера|аккаунта|админа|разблокировки|входа|восстановления|гаража|замка|сети|сервера|банка", "от|для|к"],
    ["şifre|kodu|parola|anahtarı", "kapı|alarm|kasa|telefon|kart|sim|wifi|modem|hesap|yönetici|kilit|giriş|kurtarma|garaj|ağ|sunucu|banka", "of"],
    ["码|密码|口令|号", "门|门禁|报警|保险箱|金库|手机|卡|sim|wifi|路由器|账户|管理员|解锁|入口|恢复|备份|车库|网络|服务器|银行", "的"],
    ["コード|番号|キー|パス", "ドア|玄関|門|警報|金庫|電話|カード|sim|wifi|ルーター|アカウント|管理者|解除|入口|復旧|車庫|ネットワーク|サーバー|銀行", "の"],
    ["코드|번호|키|암호", "문|현관|대문|경보|금고|전화|카드|sim|wifi|공유기|계정|관리자|잠금해제|입구|복구|차고|네트워크|서버|은행", "의"],
    ["رمز|كود|مفتاح|رقم", "الباب|البوابة|الإنذار|الخزنة|الهاتف|البطاقة|الواي فاي|الراوتر|الحساب|المسؤول|الدخول|الاسترداد|الشبكة|الخادم|البنك", "ال"],
];
// the whole name of the thing is enough: "Wi-Fi: x", "WLAN is x"
const ALONE = "wi-?fi(?: key)?|wlan(?:-schlüssel)?|wpa2?(?: key)?|psk";

const source = [ALONE].concat(LANGUAGES.map(([heads, openers, joiners]) =>
    `(?:${openers})(?:['’]s)?[ -]?(?:${heads})s?|(?:${heads})s?[ -]?(?:(?:${joiners})[ -]?)?(?:${openers})`)).join("|");
// a text with none of the openers holds no such label
const opener = new RegExp(LANGUAGES.map((l) => l[1]).join("|"), "i");
const head = new RegExp(LANGUAGES.map((l) => l[0]).join("|"), "i");
const itself = /wi-?fi|wlan|wpa|psk/i;
const hint = { test: (text) => itself.test(text) || opener.test(text) && head.test(text) };
// A first look, many times cheaper: one of the words, then letters up to the sign or the "is". In a text of ASCII
// (and the marks of the scrub) only the words in ASCII can match.
const inAscii = new Set([ALONE].concat(...LANGUAGES.map((l) => l.slice(0, 2))).join("|").split("|").filter((word) => /^[\x00-\x7f]+$/.test(word)));
const signed = new RegExp(`(?<![A-Za-z0-9_.$/\\\\-])(?:${[...inAscii].join("|")})[A-Za-z0-9 \\t'-]{0,60}(?:[:=]|is|est?|to|er)`, "i");
const maySay = (text) => isForeign(text) || signed.test(text);
const whole = new RegExp(`(?<![\\p{L}])(?:${source})(?![\\p{Ll}])`, "iu");

module.exports = { COMPOUND: { source: `(?<![\\p{L}\\p{N}_.$/\\\\-])(?:${source})(?![\\p{L}\\p{N}_(])`, hint, maySay, whole } };
