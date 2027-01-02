// One shared media AI service for every kind of saved item. Music, podcasts, movies, shows, news, a file upload and a chat
// card all read through the same three calls, keyed by the item rather than by a platform:
//   cleanItemText(person, {source, id, title, description?}) -> {title, description, original, rewritten}
//     one model call that rewrites the title and strips links from the description; the original always travels with it.
//   mediaInsight({person, source: {title, description?, duration, cues}, kind}) -> validated JSON or null
//     the six reads (worth_it, study_notes, clips, facts, related_topics, filler). worthRows, studyRows and clipsRows wrap
//     it into watch page rows. Any source shape works: pass the transcript cues you have and the item's duration.
//   promotionCheck({person, source: {title, description, duration, cues}, paidDisclosure?, segments?}) -> null or a check
//     lists every promotion signal it finds and names the product; promotionChoice/setPromotionChoice hold each person's
//     choice of how strongly to treat it.
export { safe, generated, parseJson } from "./generate";
export { cleanItemText, cleanDescription, splitCaption, __resetTextCleanupForTests } from "./textCleanup";
export { promotionCheck, promotionChoice, setPromotionChoice, worthWithPromotion, applyPromotionChoice, __resetPromotionForTests } from "./promotion";
export type { PromotionMode, PromotionCheck } from "./promotion";
export { INSIGHT_KINDS, mediaInsight, worthRows, studyRows, clipsRows } from "./mediaInsights";
export type { InsightKind, InsightSource } from "./mediaInsights";
export { fillerSegments, rememberSegments, knownSegments, rememberPaidPromotion, knownPaidPromotion, __resetFillerForTests } from "./filler";
export type { FillerSegment } from "./filler";
export { factCheck, tellMore } from "./factCheck";
export { librarySource, translateCues } from "./library";
