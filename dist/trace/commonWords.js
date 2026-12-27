"use strict";
// Words that stand in every log, six letters or more. As a password one of these is hidden where a pattern sees it
// and nowhere else: anything else would blank ordinary sentences. Names, animals, seasons and the like, which people
// do use as passwords, are left out on purpose.
module.exports = new Set(`
about above absolute accept accepted according account accounts across action actions active activity actual actually
adding addition additional address addresses admins after again against agents allowed allows almost alone already although
always amount analysis another answer answers anything appears append application applications applied applies apply approach
approval approve approved around array arrays asking assert assign assigned assistant attach attached attachment attempt attempts
attribute attributes author automatic automatically available average avoid backend background backup backups basic because become
been before began begin beginning behavior behaviour behind being below better between beyond binary block blocked blocks boolean
border both bottom boundary bounded branch branches break breaks broken browser buffer build builder building builds built bundle
button bytes cached caller called calling calls cancel cannot cards careful carefully carries catch category caused causes center
certain chain change changed changes changing channel character characters check checked checker checking checks checkout child
children choice choose chosen chunk chunks class classes clause clean cleaned cleanup clear clearly client clients clone close closed closes
closing cloud cluster collect collected column columns combined coming command commands comment comments commit commits committed common
compare compared comparison compile complete completed completely complex component components compute concept condition conditions
config configs configuration configure configured confirm confirmed conflict conflicts connect connected connection connections consider
console constant constants constructor consumer contain container containers contains content contents context continue continues
contract control controls convert cookie cookies copied copies correct correctly could count counted counter counting counts course coverage
covered covers crash create created creates creating creation credential credentials current currently cursor custom customer daemon dashboard
database databases dated debug decide decided decision decisions declare declared decode decoded deeper default defaults define defined defines
definition delete deleted deletes deleting deliver demand denied depend dependencies dependency depends deploy deployed deployment
deployments depth describe described describes description design designed desktop despite detail detailed details detect detected
determine develop developer development device devices dialog different difference differences digest digits direct direction
directly directories directory disable disabled discard display displayed distinct docker document documentation documents doing domain done
double download draft drafts driver dropped during dynamic earlier early easier edited editor edits effect effort either element elements
email emails empty enable enabled encode encoded encoding encrypted ending endpoint endpoints engine enough ensure ensures enter
entire entirely entries entry environment environments equal error errors escape escaped escapes especially evaluate event events every
everyone everything evidence exact exactly example examples except exception exceptions excluded exclude execute executed execution exist existing exists
expand expect expected expects expired expires expiry explain explained explicit explicitly export exported exports express expression extend
extension extensions external extra extract extracted factor failed failing fails failure failures false faster feature features fetch fetched
field fields figure filename files filled filter filtered filters final finally finding findings finds finish finished first fixed fixes fixing
fixture fixtures flagged flags focus folder folders follow followed following follows force format formats formatted forward found frames framework
frontend fully function functions further future general generate generated generates generation generic getting github gitlab given gives global going google
granted graph greater group grouped groups guard guards guide handle handled handler handlers handles handling happen happened happens
having header headers heading height hidden higher history holding holds hosted hosting however ideally identical identifier identity ignore ignored
image images immediately implement implementation implemented implements implied import important imported imports improve improved include included includes
including incorrect increase indeed index indexes indicate individual inferred information initial initially inline inner input inputs insert inserted
inside install installed instance instances instead instruction instructions integer integration intended interactive interface internal into invalid
invoke involved inspect issue issued issues itself javascript joined joins keeping keeps kernel known label labels language languages large larger largest
later latest launch layer layers layout leading learn learned least leave leaves leaving length letter letters level levels library libraries license likely
limit limited limits linear lines linked links listed listen listener listing lists literal loaded loader loading loads local locale localhost
located location locked logged logger logging logic login logout longer looking looks lookup lower machine machines makes making manage managed management
manager manual manually mapped mapping marked marker markdown markers match matched matcher matches matching material maximum maybe meaning means
measure measured media member members memory mention mentioned merge merged merging message messages metadata method methods metric metrics middle
migration migrations minimal minimum minor minutes missing mobile model models modern modified modify module modules monitor
mongodb moved moves moving multiple mutable myself named names native nearly necessary needed needs nested network never newest
nodes normal normally notes nothing notice notification notifications notion number numbered numbers object objects observed obvious
obviously occurs offset often older oldest omitted online opened opening opens operation operations operator optional options order ordered ordinary
organization origin original others otherwise outcome outdated output outputs outside overall overflow override overview owned owner
package packages padding parallel parameter parameters parent parsed parser parses parsing partial partially parts party passed passes passing
passphrase password passwords patch patches pattern patterns payload payment pending people percent perform performance performed perhaps period permission
permissions person phase phases picked piece pieces pipeline pixel place placed placeholder places plain planned planner planning platform
please plugin plugins point pointed pointer points policies policy portal position possible possibly postgres postgresql prefer prefix prepare
prepared present preserve pretty prevent preview previous previously primary printed prints prior priority private probably problem problems
proceed process processed processes processing produce produced produces product production products profile profiles program programs progress
project projects promise prompt prompts proper properly properties property proposal proposed protect protected protocol prototype prove proven provide
provided provider providers provides proxy public published publisher purpose python quality queries query question questions queue queued quick quickly
quite quoted quotes rabbitmq raised random range ranges rather reached reaches reader reading reads ready really reason reasons rebuild receive received
receives recent recently recommended record recorded records recover recovery redact redacted redirect reduce reduced refer reference references refresh
refused regex region register registered registry regression regular reject rejected related relative release released releases relevant reload remain
remaining remains remember remote removal remove removed removes removing rename renamed render rendered renderer renders repair repeat repeated replace
replaced replaces reply report reported reports repository request requested requests require required requirement requirements requires reserved
reset resolve resolved resolves resolver resource resources respect response responses responsible restart restore restored restrict restricted result
results resume retain retries retry return returned returning returns reveal reverse review reviewed reviewer reviews rewrite right rollback
rounds route router routes routing rules runner running runtime safely safety sample samples saved saves saying scanned schedule scheduled schema schemas scope
screen script scripts scroll search second seconds secret secrets section sections secure security seconds seems segment select selected
selection selector sending sends sensitive sentence separate separately separator sequence serial series server servers serves service services serving
session sessions setting settings setup several severity shape shared shell shift short shorter should showed showing shown shows
sidebar signal signature signed similar simple simpler simplest simply since single skill skills skipped slash slice slower
small smaller smallest snapshot socket software solution somehow something sometimes somewhere sorted source sources space spaces spawn
special specific specified speed splits split stable stack stage staging stale standard standing starts started starting startup state stated statement
states static statistics stats status staying steps still stopped stops storage store stored stores strategy stream streaming strict string strings strip
structure structured studio style styles subject submit submitted subset success successful successfully suggest suggested suggestion
suggestions suite suites summaries summary support supported supports supposed switch symbol symbols symlink syntax system systems table tables taken takes taking
target targets tasks teams telemetry template templates temporary terminal tested tester testing tests thanks their theme themselves
there therefore these thing things think thinking third those though thread threads three threshold through throughout throw thrown throws ticket
timeline timeout timeouts times timestamp title titles today token tokens toolbar tools topic total touch touched toward trace traced
track tracked tracker tracking traffic transaction transcript transcripts transfer transform treat treated trigger triggered truncated trust
trusted trying turns twice typed types typescript typical unable unchanged under underlying undefined understand unexpected unique units unknown
unless unlike unrelated unsupported until untrusted unused update updated updates updating upload upper upstream usage useful username users using usual
usually utility valid validate validated validates validation validator value values variable variables variant various vendor verified verify
version versions video viewer views virtual visible visit volume waiting waits walks wanted wants warning warnings watch webhook website wheel where whether which while whole whose widget width window windows withheld within without words worked worker workers workflow
working works workspace worktree would wrapped wrapper write writer writes writing written wrong yields yourself zeros
internal primary secondary anonymous masked hashed supabase stripe vercel example
`.split(/\s+/).filter((word) => word.length >= 6));
