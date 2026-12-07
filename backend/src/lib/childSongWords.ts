// Note 18.7: the few plain words a child's song may keep that a name check would otherwise read as names. A child's song has no proper names at all
// (`childNames.ts` replaces every name-like token); this is the small curated exception list that keeps ordinary songs: well-known fictional children's
// songs and characters, words that are also first names to a tagger ("teddy"), and capitalized words that are never a person ("Monday", "Halloween", "Grandma").
// Not a list of people: nothing here names a real person, and nothing is a word list for a content floor (the filter door owns those).

import { EXTRA_NOUNS, PROPER_OK } from "@/lib/childVocabulary";

/** [pattern, the neutral plain words a check reads instead]. Matched whole-word, any case, spaces or hyphens between the words. */
const PHRASES: ReadonlyArray<readonly [string, string]> = [
  [String.raw`old\s+m[a]?c\s?donald`, "the farmer"],
  [String.raw`humpty(?:\s+dumpty)?`, "the egg"],
  [String.raw`jack\s+and\s+jill`, "two children"],
  [String.raw`little\s+bo[\s-]peep`, "the shepherd"],
  [String.raw`little\s+miss\s+muffet`, "the girl"],
  [String.raw`little\s+jack\s+horner`, "the boy"],
  [String.raw`mary\s+had\s+a\s+little\s+lamb`, "a girl had a little lamb"],
  [String.raw`mother\s+goose`, "the goose"],
  [String.raw`santa(?:\s+claus)?`, "the sleigh driver"],
  [String.raw`easter\s+bunny`, "the bunny"],
  [String.raw`tooth\s+fairy`, "the fairy"],
  [String.raw`mick(?:ey)?\s+mouse`, "the mouse"],
  [String.raw`minnie\s+mouse`, "the mouse"],
  [String.raw`winnie[\s-]the[\s-]pooh`, "the bear"],
  [String.raw`peppa\s+pig`, "the pig"],
  [String.raw`cookie\s+monster`, "the monster"],
  [String.raw`big\s+bird`, "the bird"],
  [String.raw`elmo`, "the monster"],
  [String.raw`bluey`, "the puppy"],
  [String.raw`peter\s+pan`, "the flyer"],
  [String.raw`peter\s+rabbit`, "the rabbit"],
  [String.raw`snow\s+white`, "the princess"],
  [String.raw`sleeping\s+beauty`, "the princess"],
  [String.raw`cinderella`, "the princess"],
  [String.raw`goldilocks`, "the girl"],
  [String.raw`rapunzel`, "the princess"],
  [String.raw`pinocchio`, "the puppet"],
  [String.raw`paddington(?:\s+bear)?`, "the bear"],
  [String.raw`curious\s+george`, "the monkey"],
  [String.raw`thomas\s+the\s+tank\s+engine`, "the train"],
  [String.raw`frosty\s+the\s+snow\s?man`, "the snowman"],
  [String.raw`rudolph(?:\s+the\s+red[\s-]nosed\s+reindeer)?`, "the reindeer"],
  [String.raw`kermit(?:\s+the\s+frog)?`, "the frog"],
  [String.raw`t[\s-]?rex`, "dinosaur"],
  [String.raw`bingo`, "game"],
  [String.raw`teddy[\s-]bears?`, "toy"],
  [String.raw`mamm?a\s+mia`, "oh my"],
  [String.raw`(?:round\s+)?the\s+mulberry\s+bush`, "the garden"],
  [String.raw`london\s+bridge`, "the bridge"],
  [String.raw`pat[\s-]a[\s-]cake`, "clap a cake"],
  [String.raw`ring[\s-]a?round\s+the\s+ros(?:ie|y)`, "round and round"],
  [String.raw`(?:yes|no),?\s+sir`, "yes"],
];
/** Words a tagger reads as a first name that are ordinary words; allowed only as the plain lowercase word (a capitalized "Teddy" in a line is a name). */
export const ORDINARY_NAME_WORDS: ReadonlySet<string> = new Set(["teddy", "buddy", "honey", "sunny", "rose", "daisy"]);

const edge = (body: string) => String.raw`(?<![\p{L}\p{N}])(?:${body})(?![\p{L}\p{N}])`;
const PHRASE_RES: ReadonlyArray<readonly [RegExp, string]> = [
  ...PHRASES.map(([pattern, neutral]) => [new RegExp(edge(pattern), "giu"), neutral] as const),
  [new RegExp(edge([...ORDINARY_NAME_WORDS].join("|")), "gu"), "toy"],
];

/** The spans of the text that are allowed phrases or plain ordinary name-words (positions in `text`). */
export function allowedSpans(text: string): Array<{ start: number; end: number; neutral: string }> {
  const spans: Array<{ start: number; end: number; neutral: string }> = [];
  for (const [re, neutral] of PHRASE_RES) for (const m of text.matchAll(re)) spans.push({ start: m.index!, end: m.index! + m[0].length, neutral });
  return spans.sort((a, b) => a.start - b.start).filter((span, i, all) => i === 0 || span.start >= all[i - 1]!.end);
}
/** The words as a name check should read them: every allowed phrase replaced by neutral plain words. */
export function maskAllowedForChild(text: string): string {
  let out = ""; let at = 0;
  for (const span of allowedSpans(text)) { out += text.slice(at, span.start) + span.neutral; at = span.end; }
  return out + text.slice(at);
}

/** Capitalized words that are never a person's name (lowercase form): days, months, holidays, family words, titles. Possessives are matched without the 's. */
export const CAP_OK: ReadonlySet<string> = new Set([...PROPER_OK, ...`i
monday tuesday wednesday thursday friday saturday sunday
january february march april may june july august september october november december
halloween christmas easter thanksgiving hanukkah diwali kwanzaa ramadan eid passover new year valentine valentines valentine's fourth independence
mom mommy mama mum mummy dad daddy papa grandma grandpa granny grandad nana nanna grandmother grandfather mother father aunt auntie uncle
mr mrs ms miss dr sir`.split(/\s+/)]);

/** Common nouns a child's song is about, in lowercase: a capitalized one in the middle of a line ("the Bunny", "a Dinosaur") is a noun typed with a capital, not a name. Plurals are read too. */
const NOUNS = `dog puppy cat kitten bunny rabbit bear lion tiger elephant monkey giraffe zebra frog duck duckling chick chicken hen rooster cow pig piggy sheep lamb horse pony donkey goat mouse mice hamster fish shark whale dolphin octopus turtle snail snake spider bee butterfly ladybug ant worm bird owl parrot penguin fox wolf deer squirrel hedgehog raccoon panda koala kangaroo camel crocodile alligator hippo hippopotamus rhino bat swan goose turkey peacock robin crow eagle seal crab lobster jellyfish starfish dragon unicorn fairy robot monster ghost pirate princess prince king queen knight wizard witch mermaid elf giant gnome clown farmer cowboy firefighter doctor nurse teacher baker driver pilot astronaut chef
dinosaur dinosaurs dino t-rex trex triceratops stegosaurus brontosaurus velociraptor pterodactyl mammoth
sun moon star stars cloud rain rainbow snow wind storm thunder lightning tree flower grass leaf leaves river lake pond ocean sea beach sand mountain hill forest jungle farm garden park field meadow sky earth planet rocket spaceship space island cave desert city town village house home school playground zoo barn castle
truck car bus train plane airplane boat ship bike bicycle tractor digger bulldozer crane helicopter ambulance taxi scooter wagon sled engine wheels wheel
pancake pancakes cookie cookies cake cupcake pie pizza apple banana orange grape strawberry berry cherry pear peach lemon carrot corn pumpkin potato tomato bread butter cheese milk juice tea soup egg eggs rice pasta noodle noodles candy popcorn syrup honey jam toast waffle sandwich cereal ice cream
toy toys doll ball blocks balloon kite drum guitar piano bell horn whistle puzzle crayon book story song dance party picnic bubble bubbles blanket pillow bed bath
head hand hands foot feet toes nose eyes ears mouth tummy belly teeth hair face knee knees
morning afternoon evening night day days week weekend bedtime birthday summer winter spring autumn fall season
friend friends mommy daddy baby brother sister family kids children
rhyme lullaby song`.split(/\s+/);
/** Nouns of the hand-written list that a tagger also reads as a first name when capitalized ("Teddy", "Carol", "Joey"): typed with a capital in a song they are a name, not a noun. */
const NAME_LIKE_NOUNS = new Set("stew buddy teddy joey savanna carol blossom garland harmony lesson honey sunny rose daisy".split(" "));
const NOUN_SET = new Set([...NOUNS, ...[...EXTRA_NOUNS].filter((word) => !NAME_LIKE_NOUNS.has(word))]);
/** A common noun a child's song is about (the word itself, or its plural). */
export function isChildNoun(lower: string): boolean {
  const word = lower.replace(/['’]s$/, "");
  return NOUN_SET.has(word) || NOUN_SET.has(word.replace(/s$/, "")) || NOUN_SET.has(word.replace(/es$/, "")) || NOUN_SET.has(word.replace(/ies$/, "y"));
}

const FRAME_NOUNS = "friend friends buddy buddies pal pals cousin cousins sister sisters brother brothers dog cat puppy kitten pet bunny rabbit hamster fish bird horse teacher neighbor baby doll";
const NAMED_FRAME = /(?<![\p{L}\p{N}])(?:named|called)\s+[\p{L}][\p{L}'\u2019]*(?:\s+(?-i:\p{Lu})[\p{L}'\u2019]*)*/giu;
const RELATION_FRAME = new RegExp(String.raw`(?<![\p{L}\p{N}])((?:my|our|your|his|her|their|the|a|an)\s+(?:${FRAME_NOUNS.split(" ").join("|")}))\s+(?-i:\p{Lu})[\p{L}'\u2019]*(?:\s+(?-i:\p{Lu})[\p{L}'\u2019]*)*`, "giu");
const PAIR_FRAME = /(?<![\p{L}\p{N}])[\p{L}][\p{L}'\u2019]*\s+the\s+([\p{L}]+)(?![\p{L}\p{N}])/giu;
/**
 * A child's request as given, with the names the rewrite will replace anyway when they come in a frame that says what the thing is: "a friend named Mia",
 * "my friend Mia", "my dog Rex", "Benny the Bunny". Only for the request-as-given hold (`namesRealPerson` with `framedNames`): a name in a frame is a character
 * or a friend the rewrite turns into "my friend" or "the bunny", while one first name alone ("a song about Mia") is still the redirect.
 */
export function maskFramedNames(text: string): string {
  return text.replace(NAMED_FRAME, "").replace(RELATION_FRAME, "$1").replace(PAIR_FRAME, (whole, noun: string) => (isChildNoun(noun.toLowerCase()) ? `the ${noun}` : whole));
}
