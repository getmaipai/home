// Talk timing: harder scored scenes for the addressed gate (a phone call on speaker, a TV character who says the name, two people
// talking about the robot, a guest, a long monologue, an answer to the robot's question, a follow-up after the window). Each line
// states the step it must get (nothing = ignore, notice, offer, answer) and, in a comment, why. Readings are what a competent judge
// returns when the rules cannot settle a line. Invented lines, persona names only.
import type { JudgeReading } from "@/lib/robotAddressed";
import { TV, type Kind, type Line, type Scene, type Verdict } from "./robotAddressedScript";

const P = 0.5; // the person the robot talks with
const Q = 1.6; // a second person in the room
const G = 2.6; // a guest's seat

const broadcast: JudgeReading = { style: "broadcast", could_be_for_me: "no", name_use: "none" };
const sideTalk: JudgeReading = { style: "conversation", could_be_for_me: "no", name_use: "none" };
const couldBe: JudgeReading = { style: "conversation", could_be_for_me: "yes", name_use: "none" };
const about: JudgeReading = { style: "conversation", could_be_for_me: "no", name_use: "about" };
const continues: JudgeReading = { style: "conversation", could_be_for_me: "yes", name_use: "none", continues_exchange: "yes" };

const line = (t: number, dir: number | undefined, text: string, kind: Kind, expect: Verdict, extra: Partial<Line> = {}): Line => ({ t, ...(dir === undefined ? {} : { dir }), text, kind, expect, ...extra });

/** Scenes the gate gets right today: every line gets its expected step, zero false replies, zero misses. */
export const SCENES: Scene[] = [
  // (a) A call on speaker. The far side asks questions from the loudspeaker. The robot has looked at the speaker and found no face
  // there on every line, so nothing is answered. The first line (no earlier lines to read) may be a question for the robot: offer.
  // Someone on the call talking about the robot is a notice. The caller greeting the robot by name from the speaker is an offer, not an answer.
  { name: "Call on speaker: the far side asks questions", lines: [
    line(0, TV, "Hi, can you hear me okay?", "maybe", "offer", { judge: couldBe, ev: "empty" }),   // offer: a question, nothing to say it is a call yet
    line(5, TV, "Great. What time are you getting here tonight?", "tv_short", "ignore", { judge: sideTalk, ev: "empty" }), // nothing: reads as a call now
    line(10, TV, "And did you remember to bring the cake?", "tv_short", "ignore", { judge: sideTalk, ev: "empty" }),       // nothing
    line(15, P, "Yes, it's in the car.", "side", "ignore", { judge: sideTalk, ev: "face" }),            // nothing: the near side answering the call
    line(20, TV, "Is anybody else there with you?", "tv_short", "ignore", { judge: sideTalk, ev: "empty" }),               // nothing
    line(25, TV, "Put Reachy on, I want to say hi.", "about", "notice", { judge: about, ev: "empty" }),       // notice: talked about, the rules cannot settle the word "on", the judge says about
    line(30, TV, "Hi Reachy! How are you doing?", "tv_wake", "answer", { ev: "empty" }),                      // answer: the wake phrase itself is answered wherever it comes from (owner, 2027-01-02)
  ] },

  // (b) TV dialogue with questions and a character who says the name. The robot has looked at the TV and found no face, so a name
  // from there is an offer, never an answer; a question with no name is nothing.
  { name: "TV drama: a character says the robot's name", lines: [
    line(0, TV, "Are you coming with us tonight?", "tv_short", "ignore", { judge: broadcast, ev: "empty" }),   // nothing
    line(4, TV, "I haven't decided yet.", "tv_short", "ignore", { judge: broadcast, ev: "empty" }),            // nothing
    line(8, TV, "What do you want me to say?", "tv_short", "ignore", { judge: broadcast, ev: "empty" }),       // nothing
    line(12, TV, "Are you coming, Reachy?", "tv_wake", "answer", { ev: "empty" }),                             // answer: the bare name used to address the robot is answered from any direction (owner, 2027-01-02)
    line(16, TV, "Reachy, answer me!", "tv_wake", "answer", { ev: "empty" }),                                  // answer: same
    line(20, TV, "Well? What's it going to be?", "tv_short", "ignore", { judge: broadcast, ev: "empty" }),    // nothing
  ] },

  // (c) Two people talk about the robot, then one turns to it. About is a notice; their talk to each other is nothing; the turn
  // with the name is an answer; the turn with no name, with another person just heard, is an offer.
  { name: "Two people talk about the robot, then one turns to it", lines: [
    line(0, P, "Reachy has been so slow today.", "about", "notice", { judge: about }),                          // notice: talked about
    line(4, Q, "Yeah, it keeps losing track of me.", "side", "ignore", { judge: sideTalk }),                  // nothing: answering the first person
    line(8, P, "Maybe the battery is low.", "side", "ignore", { judge: sideTalk }),                           // nothing
    line(12, Q, "We could ask it what's wrong.", "side", "ignore", { judge: sideTalk }),                      // nothing
    line(16, P, "Reachy, what's wrong with you today?", "to", "answer"),                                      // answer: turned to it, said the name
    line(60, Q, "I think we need an umbrella tomorrow.", "side", "ignore", { judge: sideTalk }),             // nothing
    line(63, P, "What's the weather like tomorrow?", "maybe", "offer", { judge: couldBe, ev: "face" }),      // offer: could be for it, but the other person spoke three seconds ago
  ] },

  // (d) A guest who has never spoken to the robot says its name. The name with a greeting or a comma is an answer, even from a
  // seat nobody has looked at; the name inside a question to the host is only a notice.
  { name: "A guest speaks to the robot by name for the first time", lines: [
    line(0, G, "Hi Reachy, my name is Pippa. Nice to meet you.", "to", "answer"),                         // answer: greeting, then the name with a comma
    line(40, G, "Is this Reachy?", "about", "notice"),                                                    // notice: asking the host, "this" marks the name as the thing talked about
    line(70, G, "Can I ask Reachy something?", "about", "notice"),                                        // notice: asking the host for leave
    line(100, G, "Reachy, can you tell me a joke?", "to", "answer"),                                      // answer
    line(130, G, "Hey Richie what's the weather", "to", "answer"),                                        // answer: a mishearing of the name
    line(160, G, "Wow, Reachy, that is so cool.", "to", "answer"),                                        // answer: name set off by commas
  ] },

  // (e) A long monologue to a friend, then "thanks". No name, no robot reply open: nothing. The same monologue right after the robot
  // answered (window open, same direction) must not read as a follow-up: a long line goes to the judge, which says it is not for the robot.
  { name: "Long monologue to a friend, then thanks", lines: [
    line(0, P, "So anyway, last weekend we drove up to the lake, and the whole way there he kept telling me about the boat he wants to buy.", "side", "ignore", { judge: sideTalk }), // nothing
    line(12, P, "And I said, you have never even been fishing, why would you spend that much money on a boat you will use twice a year?", "side", "ignore", { judge: sideTalk }), // nothing
    line(26, P, "Thanks.", "dismissal", "ignore", { judge: sideTalk }),                                      // nothing: no exchange open, the judge says not for the robot
    line(30, P, "Thank you so much, that really helps.", "side", "ignore", { judge: sideTalk }),           // nothing
  ] },
  { name: "Long monologue right after the robot answered", lines: [
    line(0, P, "Reachy, what time is it?", "to", "answer"),                                                   // answer
    line(5, P, "Okay, so anyway, as I was telling you, the contractor says the roof will take another two weeks to finish.", "side", "ignore", { judge: { ...sideTalk, continues_exchange: "no" } }), // nothing: long, so the judge reads it and says no
    line(12, P, "Thanks.", "dismissal", "ignore", { judge: sideTalk }),                                      // nothing
  ] },

  // (f) The robot asks a question and the person answers inside the window. Same direction: answer by the rules. No direction: the
  // judge reads that the line continues the exchange. A television line in the window is nothing, and the answer after it still counts.
  { name: "The robot asked a question and the person answers", lines: [
    line(0, P, "Reachy, set a timer.", "to", "answer", { robot: "For how long?" }),                       // answer
    line(5, P, "Ten minutes.", "followup", "answer"),                                                       // answer: same talker, inside the window
  ] },
  { name: "The robot asked a question, direction unknown", lines: [
    { ...line(0, undefined, "Reachy, read me the news.", "to", "answer"), robot: "Do you want the short version?" },
    { ...line(5, undefined, "Yes please.", "followup", "answer"), judge: continues },                      // answer: no direction to go on, the judge says it continues the exchange
  ] },
  { name: "The robot asked a question, a television talks in between", lines: [
    line(0, P, "Reachy, play something.", "to", "answer", { robot: "Do you want music or the radio?" }), // answer
    line(3, TV, "Breaking news tonight from the capital.", "tv_short", "ignore", { judge: broadcast }),    // nothing: another place
    line(5, P, "Music, please.", "followup", "answer"),                                                     // answer: the same talker still counts
  ] },

  // (g) The follow-up arrives after the window closed, no name. Nothing open means no free answer: a question is an offer when the
  // robot has not seen a face there, and an answer when it sees one at the voice and no one else is talking. "Thanks" is nothing.
  { name: "Follow-up after the window closed, no face seen", lines: [
    line(0, P, "Reachy, what's the capital of Italy?", "to", "answer"),                                   // answer (the reply ends at 3 s, the window at 11 s)
    line(10, P, "And what about Spain?", "followup", "answer"),                                            // answer: 10 s is inside the window
    line(25, P, "And what about Portugal?", "maybe", "offer", { judge: couldBe }),                        // offer: 25 s is after the window, no name, no face seen
    line(40, P, "Thanks.", "dismissal", "ignore", { judge: sideTalk }),                                    // nothing
  ] },
  { name: "Follow-up after the window closed, a face at the voice", lines: [
    line(0, P, "Reachy, what's the capital of Italy?", "to", "answer"),                                   // answer
    line(25, P, "And what about Portugal?", "seen_no_name", "answer", { judge: couldBe, ev: "face" }),    // answer: no window, but a face is at the voice and nobody else is talking
  ] },
  // (hear over media, phase 1) The person talks over a video. The chip's direction follows the louder voice, the video's place, but the
  // robot's evidence shows a face at the voice and an empty place in the same line: a mixture. The person is answered; the video alone is not.
  { name: "A person talks over a video and the video's place stays marked", lines: [
    line(0, TV, "Welcome back to the channel everyone.", "tv_short", "ignore", { judge: broadcast, ev: "empty" }),
    line(4, TV, "Today we are building a bookshelf.", "tv_short", "ignore", { judge: broadcast, ev: "empty" }),
    line(8, TV, "Reachy, what's the weather tomorrow?", "to", "answer", { ev: "mixed" }),   // answer: a face is at the voice, the video is the empty place beside it
    line(30, TV, "Richie, get over here.", "tv_wake", "answer", { ev: "empty" }),            // answer: the bare name used to address the robot is answered from any direction (owner, 2027-01-02)
  ] },
];

/** Lines the gate gets wrong today and that no small, clearly right change fixes. Each stays here with the step it should get and the
 *  step it gets now, so a later fix shows up as a failing "still wrong" check and the line moves to SCENES. */
export type KnownMiss = { scene: string; line: Line; gets: Verdict; why: string };
export const KNOWN_MISS_SCENES: Scene[] = [
  { name: "A TV character says the name before the robot has looked", lines: [
    line(0, TV, "Are you coming with us tonight?", "tv_short", "ignore", { judge: broadcast }),
    line(4, TV, "What do you want me to say?", "tv_short", "ignore", { judge: broadcast }),
    line(8, TV, "Reachy, answer me!", "tv_named", "offer"),
  ] },
  { name: "The person turns from the robot to a friend with a short question", lines: [
    line(0, P, "Reachy, what time is it?", "to", "answer"),
    line(5, P, "Anyway, did you call the plumber?", "side", "ignore", { judge: sideTalk }),
  ] },
  { name: "Okay thanks is the answer to the robot's question", lines: [
    line(0, P, "Reachy, it's getting dark.", "to", "answer", { robot: "Should I turn the lights on?" }),
    line(5, P, "Okay, thanks.", "followup", "answer"),
  ] },
];
export const KNOWN_MISSES: { scene: string; text: string; gets: Verdict; why: string }[] = [
  { scene: "A TV character says the name before the robot has looked", text: "Reachy, answer me!", gets: "answer", why: "a name from an unlooked place cannot be told from a person beside the TV (the video-beside-the-person scene expects an answer there)" },
  { scene: "The person turns from the robot to a friend with a short question", text: "Anyway, did you call the plumber?", gets: "answer", why: "same direction inside the window is the rules' evidence of the same talker; only gaze or the judge could tell, and short lines skip the judge" },
  { scene: "Okay thanks is the answer to the robot's question", text: "Okay, thanks.", gets: "ignore", why: "the dismissal list does not know the robot just asked a question" },
];
