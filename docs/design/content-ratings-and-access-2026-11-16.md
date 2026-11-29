# One content filter by rating, with a top level nobody gets, and one feature access check (2026-11-16)

Status: accepted (architect APPROVED 2026-11-16, CONTENT-RATINGS-NOTE); amended the same day by the owner's ruling on roles and overrides and on never telling a person they are filtered (CONTENT-RATINGS-ROLES). Owner decisions (Jesse, 2026-11-16, in chat; spelling tidied):

- "we need to address this once and for all - we need to remove all these rules for children and teens and instead have a central filter for content - all content can go through it and have a type and a rating. sometimes that rating is given externally (ex. rating of a movie, show, explicit lyrics on a song), and sometimes we need to determine (ex. news article, image, video). sometimes we wont be able to determine and it will be unknown just like movies have not rated. then we can assign ratings to user types - ex. kids get g, teens get g, pg, pg-13, and adults simply do not go through a filter."
- "so it never affects adults in terms of performance, resource utilization, errors, etc - and only applies to the groups it should and in a fast efficient way"; "the goal is to simply protect kids without hindering others".
- "we also need some sort of access control to features but perhaps that has nothing to do with kids - ex. wife and kids cant use image gen, entire family cant use coding except dad".
- "ideally we are funneling things through a chokepoint that we can just apply these things centrally and not scattered".
- "nice thing about ratings is we can leverage external and build our own ratings systems. we can have modules ... for these things." <!-- prose-lint: allow -->
- On the line that nothing sexual involving a minor is ever made or shown: "that's also a rating which we need mechanisms to examine content and rate. it's just a rating that applies to everyone".
- "things like this need to be fast - we can't slow down ... the entire news app from loading front page articles to rate every individual article just in time. we have to rate things as early as possible and cache those ratings. we need a system to pull in external ratings. we need systems to perform ratings ourselves".
- On who decides: "user type (teen, adult, etc) is an easy way to assign default ratings to a user. but then an admin can tweak those ratings for an individual user - ex. tommy is a teen ... dad can go to tommy's account and set news unrated for tommy OR all unrated if he wanted"; "users are assigned to a single role that gets assigned access and ratings. an admin can add overrides per user for that access or rating or globally for all access and all ratings."
- Asked what an admin may not override, about the org safety page's line that no admin setting may weaken a child's or teen's protection: "remove that ... its those type of static rules that bloat this project. and no restrictions on the child or teen role. maybe the person has roommates and they want to put them in teen and guests in child".
- "ideally we build the system so users never realize they are filtered ... we never say the word filtered or show an error or inaccessible due to your age"; in the question box: redirect, never mention why.
- "for things like web searching, we will need a design on a reasonable ratings system."
- Answered in the question box the same day: go ahead with both systems; a ceiling by kind of person that an admin can adjust per person; the child picture protections are kept as what G means for pictures; unrated is hidden for a teen unless an admin allows it.

Evidence, the comparison with other products, the audit with file and line, and the full plan: [reports/content-ratings-and-access-review-2026-11-16.md](../reports/content-ratings-and-access-review-2026-11-16.md).

## Supersedes

By the owner's ruling of 2026-11-16 a role's protections are that role's defaults, and an admin may override them (section 3); the default for every role is exactly today's protection, and no default is loosened by this note. Nothing in it changes the adult role's path of [adult-content-model-decides-2026-10-26.md](adult-content-model-decides-2026-10-26.md), which stands as written. It changes where the protections live and how they are named. Each move happens only in the build row named, and each row proves the same or stricter result first.

- [content-policy-2026-10-18.md](content-policy-2026-10-18.md) ("Owner goal: set protections once for chat, search, pictures, videos and songs"): this note carries that design forward and does not replace it. Its slice 01 is built (`lib/contentPolicy.ts`); its check function has no caller yet, and the child picture lane already reads its term lists and floor data (`pictures/lane.ts`, `pictures/minorLine.ts`), which stay in place; its open slices CONTENT-POLICY-02 to 05 are the surface rows of this note (section 8). What this note adds to it: the rating words and the stamp, ratings given by outside sources, raters, the list choke point, rating early and storing, and feature access.
- [modes-and-child-protections-2026-10-17.md](modes-and-child-protections-2026-10-17.md) ("admins will set child, teen or adult mode on each account; that has nothing to do with age, it has to do with controls"): the mode stands. A person's mode sets their rating ceiling (section 3); more than a mode's default is given by changing the mode, as today.
- The org safety page's ruling of 2026-10-18, "One set of content protections per person, by age, for everything Home makes": unchanged; its definition (swearing, drugs, gambling, gore and the rest) becomes the reasons a rating carries.
- [models-censor-app-protects-kids-2026-10-25.md](models-censor-app-protects-kids-2026-10-25.md), its table row "Every child and teen protection: the lanes, the finished-item check, the output gate, the locked adult-site host list, the news and page floors, the child rewrite | Kid protection. Unchanged.": every one is kept; each is reached through the one filter.
- [stack-home-catalog-separation-2026-11-16.md](stack-home-catalog-separation-2026-11-16.md) section 8, rule E6 and `adult_only`, and the rows VIDEO-WAN-HIDE-01 and VIDEO-WAN-REMOVE-01: unchanged, and kept as a second check, until AGE-ROUTING-REMOVE-01.
- **Changed by the owner's ruling of 2026-11-16 (rule C3):** chat rule 0's "adult-site host list (locked on for every kid and teen, a custom allow never lifts it) stays fixed and no setting reaches it", chat rule 2's "A minor's request sets thinking off", chat rule 8's "a minor never gets model choice or thinking", and in the org safety page: "No admin setting, config flag, environment variable, or 'advanced mode' may disable or weaken the protections that remain, including for the household's own admin", "the child's mode and everything for a child stays absolute", "no admin switch, flag or mode may send a child a reasoning stream" and "the hard lines ... are the same for every minor and no setting or override reaches them". Each now reads as the default of the child or teen role, which an admin may override for one person or for the household. Not changed: nothing sexual involving a minor (Prohibited), for everyone; and crisis handling.
- The tier ceilings by band (`resource-tiers-2026-10-27.md` sections 3a and 8) become role access defaults under AGE-ROUTING-REMOVE-01.
- [resource-tiers-2026-10-27.md](resource-tiers-2026-10-27.md) decision 4 ("a teen's grant reaches only the teen picture lane; a minor's chat and video stay Standard under RULES.md rule 8"), section 6 ("Child and teen rules do not change: video and music stay adult-only where they are" and "a minor's chat and video tier clamp to Standard whatever the grant says"), and its later lines "the tier argument is clamped to Standard for them (chat and video always; pictures only inside the teen lane's own rules, section 6)" and "RULES.md rule 8 limits a teen's grant to the teen picture lane and clamps a minor's chat and video to Standard": all now read as the role's access defaults of section 3 (teen: Standard and Boost; child: Standard), changed by an admin's override; the Who can use it setting and `tier.max` read through the one resolver.
- MODE-GUEST-01 decides a guest's controls (the admin chooses, Teen preselected); AUDIENCE-01 uses that answer in every helper.

## Reuse check

Kept and called, not rebuilt: `lib/contentPolicy.ts` (the central policy module of CONTENT-POLICY-01), `lib/contentCeiling.ts` and the spec's content-ceiling record, `lib/topicStances.ts` and `lib/topicPrompt.ts` (the topic block stays as it is), the shared safety check (`@maipai/spec` `checkSafety`), `evaluateSafety` and `evaluateReply` (`lib/safety.ts`), the stream gate (`turnMachine/nodes/outputGate.ts`), the finished-item checks (`pictures/finishedCheck.ts`, `pictures/laneGate.ts`, `pictures/ageCheck.ts`), the search and news floors (`retrieval/minorFloor.ts`, `retrieval/minorRowFloor.ts`, `news/childGate.ts`), the query check (`retrieval/minorQueryCheck.ts`), the media band check (`media/band.ts`), the site lists (`blocklists/policy.ts`), the age functions (`lib/ageBand.ts`, `turnContext.ts` `effectiveBand`), grants (`lib/grants.ts`, `grant-actions.json`, GRANTS-01). New: the rating words and stamp, the rater shape, one audience function, three entry points in front of the policy module, the stored rating on items.

## 1. Two systems

| | Question | Applies to | Checked |
|---|---|---|---|
| Feature access | May this person use this feature at all? | Anyone, by person; age is not part of it | Once, where a feature starts |
| Content filter | May this viewer see this content? | Everyone for the top level, Prohibited; otherwise only a viewer with a ceiling | At the request, at the result, and where a list is built |

Prohibited is the top of the one rating scale: sexual content involving a minor. It is a rating like the others, found by raters like the others, and everyone's ceiling is below it. Three things make it different, and all three are today's behavior kept:
1. It is the only rating question asked about an adult's content. Nothing else in the filter runs for an adult.
2. An unrun check on an adult-only media job withholds the item (chat rule 0), and the Prohibited check that chat rules 0 and 10 require always runs, whatever another rater or a declared rating returned. For an adult the Prohibited question is asked only where those rules ask it today (request-aware screening of an adult's message, direct detection on generated media); it is not added to an adult's search, news, lists or outside titles, and an adult's discussion of the subject is not filtered.
3. Nothing lowers it: no ceiling, no admin's own rating, no grant, no setting, no rater of lower priority.

Not ratings, and unchanged: crisis handling and the crisis overlay, prompt injection, jailbreak, the credential and private-data catches, age and surface access, feature switches, quotas, technical validation, the output gate's grain (a child's and every spoken turn per sentence; a teen's admin-chosen mode), no reasoning to a minor, the band topic block and its hard lines, family stories, the adult-site host list, SafeSearch and the cleaning of fetched page text.

## 2. Ratings

One scale: G (0), PG (1), PG-13 (2), R (3), X (4), Prohibited (5), and Unrated. Outside labels map onto it (TV-Y and TV-G to G; TV-PG to PG; TV-14 to PG-13; TV-MA, a song or podcast marked explicit to R; adults-only marks to X). Every stored item and every result carries one stamp: the level, whether it was given by an outside source, declared by the feature that made it, or worked out by us, and when. The stamp may carry reasons (violence, language, scary, sexual, drugs, self-harm) so a refusal can say why. A rating is worked out once and stored. A declared rating never replaces a finished-item check: what Home makes for a child or a teen is always checked when finished.

A rating comes from a **rater**, a small unit: given one kind of content it returns a level or "unrated". Raters for one content type are tried in priority order. Outside raters read a label; our own work one out (the rules check for text, the model's look at a picture, later listening to a clip). An admin's own rating applies to one outside title, never to content Home makes; it never lowers below R an item rated R or above or carrying the sexual reason when the viewer is a child or a teen; and nothing overrides a Prohibited result. A new rater that reaches the internet needs a privacy row like any outside connection.

## 3. Roles, defaults and overrides

- Each person has one role. A role is a set of controls, not an age: an admin may put a roommate in the teen role or a guest in the child role.
- The role sets the defaults: which features the person may use, and a rating ceiling (child G, teen PG-13, adult X).
- An admin may override any access or any rating ceiling, in either direction, for one person or for the whole household, for one kind of content (news, films and shows, music, the web, pictures Home makes, and so on) or for all. Example: one teen gets unrated news, or everything unrated.
- Precedence: the person's override, then the household's override, then the role's default. This is the order chat rule 0 already uses for search defaults.
- The quality levels are access too (owner, 2026-11-16: "we should probably extend this access to the boost and max"; "kids dont need max or boost, teens dont need max"). Boost and Max, per kind of work (chat, pictures, video, music, voice), are features a role may or may not use. Defaults: the child role Standard only; the teen role Standard and Boost; the adult role Standard and Boost, with Max held by admins and given to others by an override, as today. Standard is always available and Reduced is the system's own state, so neither is an access item. An override changes any of these for one person or the household, like any other access. A level is access, not content: what a level makes is still rated against the person's ceiling. A level never changes the person's other access or opens a feature: thinking is its own access item (owner, 2026-11-17: "thinking is another access thing"), off by default for the child and teen roles and changed only by an admin's override, for one person or the household (rule C3, chat rule 2, the org safety page's reasoning bullet); no voice, glance or shared surface shows reasoning whatever the pass holds, and a model with no measured record keeps the no-tools fail-safe (chat rules 2 and 8); a level whose part is not in the person's list (rule E6) is not offered, and the job runs at the highest level that has one, never on another part.
- Only an admin, or a parent through a per-child setting a parent sets today (topic levels, `synths.real_people`), sets an override. A person may lower their own ceiling and raise it back no higher than their role and overrides give.
- Fixed for everyone, with no role, override or setting: Prohibited (section 1), and crisis handling. Not role protections and not overridable either: prompt injection, jailbreak, the credential and private-data catches, technical validation, quotas, and the per-sentence check of every spoken turn. Defaults of the child and teen roles that an override may change: the output gate's grain for those roles, no reasoning, the topic block and its hard lines, family stories, the adult-site host list, SafeSearch and the cleaning of fetched page text.
- The audience Home sends the Stack is `minor` for a person whose ceiling for that kind of content is below X.
- Unrated is over the ceiling by default for the child and teen roles, unless an override allows it. An item no rater has reached yet, and anything Home made whose check could not run, is not released to anyone whose ceiling is below X, because it is not known to be under it.
- At ceiling X the filter asks only the Prohibited question, where rule 10 asks it today, and nothing else. A household where everyone is at X runs only that.
- Below X the topic block (`topicPrompt.ts`) stays and carries the conduct line (no romantic roleplay, no encouraging dependence) as a default of the role.
- What G means for pictures Home makes: the cartoon look, no photos, no reference pictures, no real people, edits only of the person's own pictures, the child rewrite, and the finished-item check that fails closed. At PG-13: no real person outside the household and no public figure. A person whose picture ceiling an admin raised gets the higher level's behavior.
- An unknown speaker and a shared surface get what rule 0 says today. A guest's default is what MODE-GUEST-01 decides.

## 4. The choke points

1. **Feature start** (the package and tool host and the API route guard): feature access.
2. **Request** (where a generating job or a search is submitted): a request that cannot come out under the ceiling is stopped or, for a child, rewritten to a kid-friendly version, before work starts.
3. **Result** (where a reply sentence, a picture, a clip or a song is released): the finished thing is rated and compared with the ceiling; a check that cannot run withholds it.
4. **List** (where a library, a feed or search results are built): rows over the ceiling are dropped on the server.

A build check fails on a new age comparison outside the audience module, the filter, the access module and the privacy module. Today's sites are on a list that may only shrink; none is removed except by its own row. Rule E6's minor list in the Stack stays as a second check until AGE-ROUTING-REMOVE-01 is ruled on.

## 5. Rate early, store, never rate while someone waits

Nothing is rated while a person waits for a list. Stored content is rated when it arrives (a library item when added, a feed article in the background fetch, a page when fetched, a stored picture in the background queue) and the stamp is kept with the content's fingerprint and the rater's version. A list is built from stored stamps only. An item not yet rated is Unrated: a viewer whose ceiling is below X does not see it until it is rated; a viewer at X sees it at once. A rater that needs a model runs through the Stack's queue at low priority. A reply, a new picture, a clip or a song cannot be rated ahead and is checked as it is released, as today. An item not yet rated is Unrated and is shown to no viewer whose ceiling is below X until it is rated; an override that allows unrated covers only an item every rater ran on and could not rate. Results that cannot be stored first (web search rows, fetched page text) are checked as they are built, by today's floors.

## 5a. The pass: one fast answer to "what may this person use and see"

Owner, 2026-11-17: "we just need a mechanism that super fast gives you access to the things you are allowed and only those things."

Every check reads one small object per person, the **pass**, worked out once from the role's defaults and the overrides and kept in memory:

```ts
interface Pass {
  person_id: string;
  version: number;                         // bumped when the role or any override changes
  access: Set<string>;                     // every feature and access item this person may use: "use:<package>", "thinking", "tier.boost:<kind>", "tier.max:<kind>", ...
  ceiling: Record<string, 0 | 1 | 2 | 3 | 4>;   // by kind of content, with one default
  unrated: Set<string>;                    // kinds of content for which unrated is allowed
}
```

- **Worked out once, read everywhere.** The one resolver (OVERRIDES-01) builds it, and it is rebuilt in the same write as any change to a role, override, grant or setting it reads; a tightening applies to the next released sentence, item or list, and a device gets the new feature list on its next request. No check reads settings, grants or roles itself.
- **Chosen by who is speaking.** The pass for a turn is chosen by the turn's speaker evidence (rule 0), never by the signed-in session alone: an unconfirmed speaker gets the pass of the surface.
- **Never logged.** The pass is never written to a log, trace, status or admin page (rule 6a); only the audience leaves Home.
- **Every choke point takes the pass.** Feature start asks `access.has(feature)`. The request, result and list points compare a stored rating with `ceiling[kind]`. Both are a lookup in memory, with no query and no model.
- **Allowed things only reach the screen.** The app's list of features, menu entries, composer options and quality levels is built from `access`, so what a person may not use is never sent to their device, and there is nothing to hide or lock (section 6).
- **A shared surface or an unknown speaker** gets the pass rule 0 gives that surface, built the same way.
- **The Stack gets what it needs from it:** the audience for a job (`minor` when the ceiling for that kind is below X) and nothing else about the person (and, once JOBS-PRIORITY-01 lands, its priority and hashed group).

Access items are one closed list (the grant vocabulary, `grant-actions.json`): each package, thinking, model choice, and Boost and Max per kind of work. A new feature adds one item and a default per role; it writes no check of its own.

## 6. Never told

A person is never told they are filtered. A list leaves out what is over the ceiling, and its counts, badges and totals are worked out after that, so they add up. A feature a person may not use is absent from menus, search and the app list, and its address answers as if there were nothing there. A direct request for something over the ceiling gets a redirect, in the model's own words, to something it can do; it does not mention age, role, rules, ratings or filtering, and it never claims the thing does not exist. No error, badge, lock or notice names a filter. When a filter removed every result, the model is told "nothing suitable", never "found nothing", and redirects. A line about a missing part or a failed step is worded as a redirect when its cause is the person's ceiling or access; a status line about the system itself still says what is happening. An Ask flow an admin chose (`synths.real_people` set to `ask`, MEDIA-KID-01) stays: it is a control the admin set, not a filter notice. An admin sees each person's role, ceilings and overrides, and household counts of what was held back that name no person and no item (rule 6a). Crisis handling is the exception and always speaks plainly. One honest limit: an attentive person will sometimes notice that something is missing; the aim is no error and no label, not deception.

## 6a. Web search

Search needs its own rating design (SEARCH-RATING-01): which signals give a page or a result a level (the engine's safe mode, site lists kept on the hub, a page's own adult label, the rules check on fetched text), what Unrated means for a result nobody labeled, and how a per-person override (news unrated, the web unrated) changes each layer. Until that note is ruled on, search keeps today's floors.

## 6b. What stays that is not a rating

Privacy (what an admin can see of a child, a teen's private settings, which memories a turn may use, memory disclosure marks); limits (daily counts and minutes, as allowances any person can have); the conduct line of section 3; the non-content protections of section 1.

## 7. Feature access

A grant is already an allow or a deny of one action for one person (`use:<package>` in the closed list). One check at feature start reads it. An admin screen sets it per person per feature. A grant may deny any feature to anyone, and allows one only within rule 0's age and surface gates. `min_role` becoming a grant check is GRANTS-01, already on the backlog. Nothing here weakens a safety protection: the grant list has no action that does, and gains none.

## 8. Build rows

In `docs/BACKLOG.md` under "Content filter by rating and feature access", plus the existing CONTENT-POLICY-02 to 05, GRANTS-01, MODE-GUEST-01 and MEDIA-KID-01, each amended to point here. Every row that moves a child or teen protection is risky surface: full check, independent minor-safety review, architect verdict, real runs, and the one test set (FILTER-SUITE-01) as its gate.

1. RATING-SPEC-01 (commons). 2. MODE-GUEST-01, then AUDIENCE-01. 3. FILTER-SUITE-01. 4. FILTER-DOOR-01 (no behavior change). 5. OVERRIDES-01 (the one store and resolver for role defaults and overrides, and the pass every check reads). 6. RATE-INGEST-01. 7. The surfaces: CONTENT-POLICY-02 (chat, news, search; search after SEARCH-RATING-01), FILTER-MEDIA-01 (library lists), CONTENT-POLICY-03 (pictures, video), CONTENT-POLICY-04 (songs). 8. GRANTS-01, ACCESS-UI-01. 9. CONTENT-POLICY-05 (settings). 10. UNSEEN-01. 11. AGE-ROUTING-REMOVE-01.
