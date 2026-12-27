Part 2: household search subject kinds
Layer: home
Implemented typed source routing in federatedLookup.
Kinds: screen, music, book, product, general.
Missing and invalid kinds retain general behavior.
Screen and book reuse their bundled package handlers.
Music uses the shared MusicBrainz client.
Typed live sources require an adult and an enabled source mode.
Children and teens use existing library and web gates.
Screen, music and book continue to web after typed misses.
Product keeps web search with library results as lead.
Typed results pass the shared search floor callback.
Added a typed source privacy disclosure.
Fixture tests and requested neighboring tests passed.
Backend TypeScript check passed.
